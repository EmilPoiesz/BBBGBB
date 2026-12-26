-- The games recorded before the site moved to the database were recorded by nobody there, so only an admin could change
-- them, and not in Player view. They count as recorded by their group's admin (the scorekeeper who kept the data file),
-- like the imported players and tournaments: theirs to edit in either view. Who recorded a game never changes
-- otherwise; the trigger that keeps it so is paused for this one update (and versions stay as they are).
-- See docs/ARCHITECTURE.md ("Who may do what"). Run once per project, after the earlier migrations.

alter table public.plays disable trigger plays_touch;
update public.plays p
set recorded_by = (
  select a.account_id
  from public.memberships m
  join public.people a on a.id = m.person_id
  where m.group_id = p.group_id and m.role = 'admin' and a.account_id is not null
  order by m.created_at
  limit 1)
where p.recorded_by is null;
alter table public.plays enable trigger plays_touch;
