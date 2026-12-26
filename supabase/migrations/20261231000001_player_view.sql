-- Player view: a group's admin can look at the site the way a player sees it (the switch on their page, under
-- their name). load_all_as_player() loads what they'd see if they weren't an admin, using the same rules as for
-- everyone else ("Who sees what" in docs/ARCHITECTURE.md). Only that one load changes: what they may do stays the
-- same, and every other call still knows they're an admin. Run once per project, after the earlier migrations.

-- Admin, unless this request is a load as a player (a setting that lasts only for that one request).
create or replace function app_private.is_admin(g text) returns boolean
language sql stable security definer set search_path = '' as $$
  select coalesce(current_setting('bbbgbb.as_player', true), '') <> 'on'
     and exists (
       select 1 from public.memberships m join public.people p on p.id = m.person_id
       where m.group_id = g and m.role = 'admin' and p.account_id = auth.uid()
     )
$$;

create function public.load_all_as_player() returns jsonb
language plpgsql volatile security invoker set search_path = '' as $$
begin
  perform set_config('bbbgbb.as_player', 'on', true);   -- this request only
  return public.load_all();
end $$;
revoke execute on function public.load_all_as_player() from public, anon;
grant execute on function public.load_all_as_player() to authenticated;
