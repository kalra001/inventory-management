-- Fix: deleting a dispatch that was made from Pending Dispatches.
--
-- Before this fix the database refused to delete such a dispatch, because the
-- challan entry still pointed at it. Now, when a dispatch is deleted, every
-- challan entry linked to it goes back to "pending" (no dispatch, no bill
-- number), so the challan shows again on the Pending Dispatches page.
-- Stock figures follow: in-stock goes back up and pending goes back up by the
-- same amount, so "Available after Hold & Pending Dispatch" does not change.
--
-- A hold that was used by the challan stays released. To put it back on hold,
-- cancel the line on Pending Dispatches and answer "put back on hold".
--
-- Safe to run more than once. Run in the Supabase SQL editor.

begin;

create or replace function public.challan_entries_unlink_dispatch()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  update public.challan_entries
     set status = 'pending',
         dispatch_id = null,
         bill_number = null
   where dispatch_id = old.dispatch_id;
  return old;
end;
$$;

revoke all on function public.challan_entries_unlink_dispatch() from public, anon;

drop trigger if exists challan_entries_unlink_dispatch on public.dispatches;
create trigger challan_entries_unlink_dispatch
  before delete on public.dispatches
  for each row execute function public.challan_entries_unlink_dispatch();

commit;
