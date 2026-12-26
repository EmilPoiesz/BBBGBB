-- The players imported from the old data file were added by nobody. They count as added by their group's admin
-- (the scorekeeper who kept that file), so they're in the admin's lists like the players they add themselves:
-- a player's lists hold the players they added, and joined players they play with ("Who sees what" in
-- docs/ARCHITECTURE.md). Only players nobody added change. Run once per project, after the earlier migrations.

update public.people p
set created_by = (
  select a.account_id
  from public.memberships m
  join public.people a on a.id = m.person_id
  where m.role = 'admin'
    and a.account_id is not null
    and m.group_id in (select x.group_id from public.memberships x where x.person_id = p.id)
  order by m.created_at
  limit 1)
where p.created_by is null;
