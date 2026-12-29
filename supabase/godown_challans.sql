-- Godown challans + pending dispatch
-- Run this ONCE in the Supabase SQL editor (Project > SQL Editor > New query), after taking a backup.
-- It runs as a single transaction: if anything fails, nothing is changed.
-- To undo it, run supabase/godown_challans_rollback.sql.
--
-- What it adds
--   1. a role on each login: 'office' (everyone today) or 'godown'
--   2. database rules that stop a 'godown' login from reading or changing anything except
--      products (read only) and its own challan entries
--   3. a table of challan entries waiting to be dispatched (pending dispatch)
--   4. stock_summary now also subtracts pending dispatch from "available" and shows it in
--      a new column packets_pending_dispatch (nothing else about the view changes)
--   5. functions: godown_open_holds, godown_submit_challan (godown),
--      dispatch_challans, cancel_challan_entry (office)

begin;

-- ============================================================
-- 1. Role on each login
-- ============================================================
alter table public.profiles add column if not exists role text not null default 'office';
alter table public.profiles drop constraint if exists profiles_role_check;
alter table public.profiles add constraint profiles_role_check check (role in ('office', 'godown'));

create or replace function public.is_godown()
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select coalesce((select role = 'godown' from public.profiles where id = auth.uid()), false)
$$;

revoke all on function public.is_godown() from public, anon;
grant execute on function public.is_godown() to authenticated;

-- ============================================================
-- 2. Pending challan entries (created before the rules below so they can see it)
-- ============================================================
create table if not exists public.challan_entries (
  entry_id bigint generated always as identity primary key,
  challan_no text not null,
  date date not null default current_date,
  vehicle text,
  product_id text not null references public.products (product_id),
  packets numeric not null check (packets > 0),
  from_hold_by text,                                  -- the trader whose hold this line came from
  from_hold_id bigint references public.holds (hold_id),
  hold_packets numeric,                               -- how many of the packets came from that hold
  flag text,                                          -- set when it was more than available at entry
  status text not null default 'pending' check (status in ('pending', 'dispatched', 'cancelled')),
  dispatch_id bigint references public.dispatches (dispatch_id),
  bill_number text,
  entered_by uuid references public.profiles (id) default auth.uid(),
  edited_by uuid references public.profiles (id) default auth.uid(),
  created_at timestamptz not null default now()
);
create index if not exists challan_entries_status_idx on public.challan_entries (status);
create index if not exists challan_entries_challan_idx on public.challan_entries (lower(btrim(challan_no)));

alter table public.challan_entries enable row level security;
drop policy if exists "challan_entries: office" on public.challan_entries;
create policy "challan_entries: office" on public.challan_entries
  for all to authenticated
  using (not public.is_godown()) with check (not public.is_godown());
drop policy if exists "challan_entries: godown reads own" on public.challan_entries;
create policy "challan_entries: godown reads own" on public.challan_entries
  for select to authenticated
  using (public.is_godown() and entered_by = auth.uid());

revoke all on public.challan_entries from anon;
grant select, insert, update, delete on public.challan_entries to authenticated;

-- ============================================================
-- 3. Keep a godown login out of everything else
--    A restrictive policy must pass IN ADDITION to the existing ones.
-- ============================================================
do $$
declare t record;
begin
  for t in
    select c.relname
    from pg_class c
    join pg_namespace n on n.oid = c.relnamespace
    where n.nspname = 'public' and c.relkind = 'r' and c.relrowsecurity
      and c.relname not in ('products', 'profiles', 'challan_entries')
  loop
    execute format('drop policy if exists "godown: blocked" on public.%I', t.relname);
    execute format(
      'create policy "godown: blocked" on public.%I as restrictive to authenticated using (not public.is_godown()) with check (not public.is_godown())',
      t.relname);
  end loop;
end $$;

-- products and profiles: a godown login may read them (products to pick from, its own name), not change them
drop policy if exists "godown: no insert" on public.products;
drop policy if exists "godown: no update" on public.products;
drop policy if exists "godown: no delete" on public.products;
create policy "godown: no insert" on public.products as restrictive for insert to authenticated with check (not public.is_godown());
create policy "godown: no update" on public.products as restrictive for update to authenticated using (not public.is_godown()) with check (not public.is_godown());
create policy "godown: no delete" on public.products as restrictive for delete to authenticated using (not public.is_godown());

drop policy if exists "godown: no insert" on public.profiles;
drop policy if exists "godown: no update" on public.profiles;
drop policy if exists "godown: no delete" on public.profiles;
create policy "godown: no insert" on public.profiles as restrictive for insert to authenticated with check (not public.is_godown());
create policy "godown: no update" on public.profiles as restrictive for update to authenticated using (not public.is_godown()) with check (not public.is_godown());
create policy "godown: no delete" on public.profiles as restrictive for delete to authenticated using (not public.is_godown());

-- ============================================================
-- 4. stock_summary: available now also subtracts pending dispatch
--    (same columns as before, in the same order; one new column at the end)
-- ============================================================
create or replace view public.stock_summary
with (security_invoker = true) as
select
  p.product_id,
  p.variety,
  p.gsm,
  p.size_cm,
  p.size_in,
  p.packet_weight,
  p.active,
  coalesce(r.total_received, 0) as packets_received,
  coalesce(d.total_dispatched, 0) as packets_dispatched,
  coalesce(r.total_received, 0) - coalesce(d.total_dispatched, 0) as packets_in_stock,
  coalesce(h.total_held, 0) as packets_on_hold,
  (coalesce(r.total_received, 0) - coalesce(d.total_dispatched, 0)) - coalesce(h.total_held, 0) - coalesce(pd.total_pending, 0) as packets_available,
  (coalesce(r.total_received, 0) - coalesce(d.total_dispatched, 0)) * p.packet_weight as quantity_kg,
  ((coalesce(r.total_received, 0) - coalesce(d.total_dispatched, 0)) - coalesce(h.total_held, 0) - coalesce(pd.total_pending, 0)) * p.packet_weight as quantity_after_hold_kg,
  coalesce(i.total_incoming, 0) as packets_incoming,
  coalesce(i.total_incoming, 0) * p.packet_weight as quantity_incoming_kg,
  coalesce(pd.total_pending, 0) as packets_pending_dispatch
from public.products p
left join (
  select product_id, sum(packets) as total_received
  from public.receipts
  group by product_id
) r on r.product_id = p.product_id
left join (
  select product_id, sum(packets) as total_dispatched
  from public.dispatches
  group by product_id
) d on d.product_id = p.product_id
left join (
  select product_id, sum(packets) as total_held
  from public.holds
  where released = false
  group by product_id
) h on h.product_id = p.product_id
left join (
  select product_id, sum(packets) as total_incoming
  from public.incoming_stock
  where received = false
  group by product_id
) i on i.product_id = p.product_id
left join (
  select product_id, sum(packets) as total_pending
  from public.challan_entries
  where status = 'pending'
  group by product_id
) pd on pd.product_id = p.product_id;

-- ============================================================
-- 5. Functions
-- ============================================================

-- godown: which open holds exist for these products (to ask "is this for them?")
create or replace function public.godown_open_holds(p_product_ids text[])
returns table (hold_id bigint, product_id text, packets numeric, held_by text, held_date date, note text)
language sql
stable
security definer
set search_path = public
as $$
  select h.hold_id, h.product_id, h.packets, h.held_by, h.held_date, h.note
  from public.holds h
  where auth.uid() is not null
    and not h.released
    and h.product_id = any (p_product_ids)
  order by h.held_date, h.hold_id
$$;

-- godown: save a sheet. Every line may name the hold (hold_id) it is taken from.
-- All or nothing: a failure anywhere leaves holds and entries untouched.
create or replace function public.godown_submit_challan(p_date date, p_lines jsonb)
returns integer
language plpgsql
security definer
set search_path = public
as $$
declare
  l jsonb;
  v_no text;
  v_prod text;
  v_pk numeric;
  v_vehicle text;
  v_hold_id bigint;
  v_hold public.holds%rowtype;
  v_take numeric;
  v_from_by text;
  v_entry bigint;
  v_avail numeric;
  v_left numeric;
  v_label text;
  v_used bigint[] := '{}';
  n integer := 0;
begin
  if auth.uid() is null then raise exception 'Not signed in'; end if;
  if p_lines is null or jsonb_typeof(p_lines) <> 'array' or jsonb_array_length(p_lines) = 0 then
    raise exception 'There are no lines to save';
  end if;
  if p_date is null then p_date := current_date; end if;

  -- every challan number must be present and never entered before
  for v_no in select distinct btrim(e ->> 'challan_no') from jsonb_array_elements(p_lines) e loop
    if v_no is null or v_no = '' then raise exception 'Every line needs a challan number'; end if;
    if exists (select 1 from public.challan_entries ce where lower(btrim(ce.challan_no)) = lower(v_no) and ce.status <> 'cancelled')
       or exists (select 1 from public.dispatches d where lower(btrim(d.challan_no)) = lower(v_no)) then
      raise exception 'Challan % was already entered. Ask the office if it needs a change.', v_no;
    end if;
  end loop;

  for l in select * from jsonb_array_elements(p_lines) loop
    v_no := btrim(l ->> 'challan_no');
    v_prod := l ->> 'product_id';
    v_pk := (l ->> 'packets')::numeric;
    v_vehicle := nullif(btrim(l ->> 'vehicle'), '');
    v_hold_id := nullif(l ->> 'hold_id', '')::bigint;

    if v_pk is null or v_pk <= 0 then raise exception 'Packets must be above 0 (challan %)', v_no; end if;
    if not exists (select 1 from public.products where product_id = v_prod) then
      raise exception 'Unknown product %', v_prod;
    end if;
    -- nothing left in the godown for this product (in stock minus what other pending challans already took)
    select s.packets_in_stock - s.packets_pending_dispatch into v_left from public.stock_summary s where s.product_id = v_prod;
    if coalesce(v_left, 0) <= 0 then
      select concat_ws(' ', pr.variety, pr.gsm::text || ' gsm', pr.size_cm || ' cm') into v_label from public.products pr where pr.product_id = v_prod;
      raise exception 'No stock is left of % (challan %). Check with the office before entering it.', v_label, v_no;
    end if;

    v_take := null;
    v_from_by := null;
    if v_hold_id is not null then
      select * into v_hold from public.holds where hold_id = v_hold_id for update;
      if found and v_hold.released and v_hold_id = any (v_used) then
        v_hold_id := null;  -- an earlier line of this same sheet already used the whole hold
      elsif not found or v_hold.released or v_hold.product_id <> v_prod then
        raise exception 'That hold is no longer open. Please check the sheet again.';
      end if;
    end if;
    if v_hold_id is not null then
      v_used := v_used || v_hold_id;
      v_take := least(v_hold.packets, v_pk);
      v_from_by := v_hold.held_by;
      if v_take >= v_hold.packets then
        update public.holds
          set released = true, released_date = current_date, released_by = auth.uid(), edited_by = auth.uid(),
              note = concat_ws(' · ', nullif(note, ''), 'Moved to pending dispatch (challan ' || v_no || ')')
          where hold_id = v_hold_id;
      else
        update public.holds
          set packets = packets - v_take, edited_by = auth.uid(),
              note = concat_ws(' · ', nullif(note, ''), v_take::text || ' packets moved to pending dispatch (challan ' || v_no || ')')
          where hold_id = v_hold_id;
      end if;
    end if;

    insert into public.challan_entries (challan_no, date, vehicle, product_id, packets, from_hold_by, from_hold_id, hold_packets, entered_by, edited_by)
      values (v_no, p_date, v_vehicle, v_prod, v_pk, v_from_by, v_hold_id, v_take, auth.uid(), auth.uid())
      returning entry_id into v_entry;

    -- the truck is already loaded, so never refuse: just flag it for the office
    select s.packets_available into v_avail from public.stock_summary s where s.product_id = v_prod;
    if v_avail < 0 then
      update public.challan_entries set flag = 'More than was available after holds and pending dispatch' where entry_id = v_entry;
    end if;
    n := n + 1;
  end loop;

  return n;
end;
$$;

-- godown: which products still have stock to send (ids only, no figures). A product with nothing
-- left, or whose stock other pending challans have already taken, is not offered on the Challans page.
create or replace function public.godown_available_products()
returns text[]
language sql
stable
security definer
set search_path = public
as $$
  select coalesce(array_agg(product_id), '{}')
  from public.stock_summary
  where active and packets_in_stock - packets_pending_dispatch > 0
$$;
revoke all on function public.godown_available_products() from public, anon;
grant execute on function public.godown_available_products() to authenticated;

-- office: turn pending entries into real dispatches (one bill number for the lot)
create or replace function public.dispatch_challans(p_entry_ids bigint[], p_bill text, p_date date default null)
returns integer
language plpgsql
set search_path = public
as $$
declare
  e public.challan_entries%rowtype;
  need record;
  v_stock numeric;
  v_id bigint;
  v_pending integer;
  n integer := 0;
begin
  if public.is_godown() then raise exception 'Not allowed'; end if;
  if p_entry_ids is null or coalesce(array_length(p_entry_ids, 1), 0) = 0 then raise exception 'Nothing selected'; end if;

  select count(*) into v_pending from public.challan_entries where entry_id = any (p_entry_ids) and status = 'pending';
  if v_pending <> array_length(p_entry_ids, 1) then
    raise exception 'Some of the selected lines are no longer pending. Refresh the page and try again.';
  end if;

  -- physical stock can never go negative (same rule as the Dispatches page)
  for need in
    select ce.product_id, sum(ce.packets) as total
    from public.challan_entries ce
    where ce.entry_id = any (p_entry_ids)
    group by ce.product_id
  loop
    select s.packets_in_stock into v_stock from public.stock_summary s where s.product_id = need.product_id;
    if need.total > coalesce(v_stock, 0) then
      raise exception 'Only % packets of % in stock, but % are being dispatched.', coalesce(v_stock, 0), need.product_id, need.total;
    end if;
  end loop;

  for e in select * from public.challan_entries where entry_id = any (p_entry_ids) order by entry_id for update loop
    insert into public.dispatches (date, product_id, packets, vehicle, challan_no, remarks, edited_by)
      values (coalesce(p_date, e.date), e.product_id, e.packets, e.vehicle, e.challan_no, nullif(btrim(p_bill), ''), auth.uid())
      returning dispatch_id into v_id;
    update public.challan_entries
      set status = 'dispatched', dispatch_id = v_id, bill_number = nullif(btrim(p_bill), ''), edited_by = auth.uid()
      where entry_id = e.entry_id;
    n := n + 1;
  end loop;
  return n;
end;
$$;

-- office: cancel a pending line; optionally put its held packets back on hold for that trader
create or replace function public.cancel_challan_entry(p_entry_id bigint, p_return_to_hold boolean default false)
returns void
language plpgsql
set search_path = public
as $$
declare
  e public.challan_entries%rowtype;
begin
  if public.is_godown() then raise exception 'Not allowed'; end if;
  select * into e from public.challan_entries where entry_id = p_entry_id for update;
  if not found or e.status <> 'pending' then raise exception 'This line is not pending any more.'; end if;

  update public.challan_entries set status = 'cancelled', edited_by = auth.uid() where entry_id = p_entry_id;

  if p_return_to_hold and coalesce(e.hold_packets, 0) > 0 then
    if e.from_hold_id is not null and exists (select 1 from public.holds where hold_id = e.from_hold_id and not released) then
      update public.holds
        set packets = packets + e.hold_packets, edited_by = auth.uid(),
            note = concat_ws(' · ', nullif(note, ''), 'Returned from cancelled challan ' || e.challan_no)
        where hold_id = e.from_hold_id;
    else
      insert into public.holds (product_id, packets, held_by, note, edited_by)
        values (e.product_id, e.hold_packets, e.from_hold_by, 'Returned from cancelled challan ' || e.challan_no, auth.uid());
    end if;
  end if;
end;
$$;

revoke all on function public.godown_open_holds(text[]) from public, anon;
revoke all on function public.godown_submit_challan(date, jsonb) from public, anon;
revoke all on function public.dispatch_challans(bigint[], text, date) from public, anon;
revoke all on function public.cancel_challan_entry(bigint, boolean) from public, anon;
grant execute on function public.godown_open_holds(text[]) to authenticated;
grant execute on function public.godown_submit_challan(date, jsonb) to authenticated;
grant execute on function public.dispatch_challans(bigint[], text, date) to authenticated;
grant execute on function public.cancel_challan_entry(bigint, boolean) to authenticated;

commit;

-- ============================================================
-- After running this: create the godown login(s) under Authentication > Users > Add user
-- (tick "Auto confirm user"), then mark each one as godown:
--
--   update public.profiles set role = 'godown', name = 'Godown - <person>'
--   where id = (select id from auth.users where email = 'godown1@example.com');
--
-- Office logins need nothing: their role is already 'office'.
-- ============================================================
