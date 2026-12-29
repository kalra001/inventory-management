-- Undo godown_challans.sql
-- Run in the Supabase SQL editor. Single transaction: if anything fails, nothing changes.
--
-- WARNING: this deletes the challan_entries table. Pending challans that were not dispatched
-- yet are lost (dispatches already created from them stay). Check Pending Dispatches first.
-- Holds that were moved to pending dispatch are NOT put back; return them (or cancel the
-- lines with "put back on hold") before running this if you need them back.

begin;

-- stock_summary back to the original definition (available no longer subtracts pending dispatch)
drop view if exists public.stock_summary;
create view public.stock_summary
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
  (coalesce(r.total_received, 0) - coalesce(d.total_dispatched, 0)) - coalesce(h.total_held, 0) as packets_available,
  (coalesce(r.total_received, 0) - coalesce(d.total_dispatched, 0)) * p.packet_weight as quantity_kg,
  ((coalesce(r.total_received, 0) - coalesce(d.total_dispatched, 0)) - coalesce(h.total_held, 0)) * p.packet_weight as quantity_after_hold_kg,
  coalesce(i.total_incoming, 0) as packets_incoming,
  coalesce(i.total_incoming, 0) * p.packet_weight as quantity_incoming_kg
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
) i on i.product_id = p.product_id;
grant select on public.stock_summary to authenticated;

drop function if exists public.godown_open_holds(text[]);
drop function if exists public.godown_available_products();
drop function if exists public.godown_submit_challan(date, jsonb);
drop function if exists public.dispatch_challans(bigint[], text, date);
drop function if exists public.cancel_challan_entry(bigint, boolean);

drop trigger if exists challan_entries_follow_dispatch on public.dispatches;
drop function if exists public.challan_entries_follow_dispatch();
drop trigger if exists challan_entries_unlink_dispatch on public.dispatches;
drop function if exists public.challan_entries_unlink_dispatch();
drop table if exists public.challan_entries;

do $$
declare t record;
begin
  for t in
    select c.relname
    from pg_class c
    join pg_namespace n on n.oid = c.relnamespace
    where n.nspname = 'public' and c.relkind = 'r'
  loop
    execute format('drop policy if exists "godown: blocked" on public.%I', t.relname);
  end loop;
end $$;

drop policy if exists "godown: no insert" on public.products;
drop policy if exists "godown: no update" on public.products;
drop policy if exists "godown: no delete" on public.products;
drop policy if exists "godown: no insert" on public.profiles;
drop policy if exists "godown: no update" on public.profiles;
drop policy if exists "godown: no delete" on public.profiles;

drop function if exists public.is_godown();
alter table public.profiles drop constraint if exists profiles_role_check;
alter table public.profiles drop column if exists role;

commit;
