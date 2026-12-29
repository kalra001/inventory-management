-- Godown: no entering stock that is not there.
--
-- 1. godown_available_products(): the Challans page asks this for the list of products that still
--    have something to send, and offers only those. It returns product ids only, no figures.
-- 2. godown_submit_challan(): refuses a line whose product has nothing left (in stock minus what other
--    pending challans already took), even if someone sends it past the page.
--
-- Products on hold still count as having stock, so the "is this for <trader>?" question works as before.
-- Entering more packets than are left is still allowed and flagged for the office (stock records can lag).
-- Safe to run more than once. Run in the Supabase SQL editor.

begin;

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

commit;
