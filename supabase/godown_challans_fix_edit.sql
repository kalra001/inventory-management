-- Keep a challan entry in step when its dispatch is edited.
--
-- A dispatch made from Pending Dispatches is linked to one challan entry. If you
-- later edit that dispatch (bill number in Remarks, packets, product, vehicle),
-- this copies the new values onto that one entry only. Then, if you delete the
-- dispatch afterwards, the challan returns to pending with what was really
-- dispatched, and the "recently dispatched" list on Pending Dispatches shows the
-- current bill number.
--
-- Direct dispatches have no linked entry, so nothing happens for them.
-- Stock figures are not touched: stock always follows the dispatch row itself.
-- The challan number and the challan date entered by the godown are left alone.
--
-- Safe to run more than once. Run in the Supabase SQL editor.

begin;

create or replace function public.challan_entries_follow_dispatch()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  update public.challan_entries
     set bill_number = nullif(btrim(new.remarks), ''),
         packets     = new.packets,
         product_id  = new.product_id,
         vehicle     = new.vehicle,
         edited_by   = coalesce(new.edited_by, edited_by)
   where dispatch_id = new.dispatch_id
     and status = 'dispatched';
  return new;
end;
$$;

revoke all on function public.challan_entries_follow_dispatch() from public, anon;

drop trigger if exists challan_entries_follow_dispatch on public.dispatches;
create trigger challan_entries_follow_dispatch
  after update of remarks, packets, product_id, vehicle on public.dispatches
  for each row execute function public.challan_entries_follow_dispatch();

commit;
