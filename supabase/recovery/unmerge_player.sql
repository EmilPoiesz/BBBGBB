-- Put back a player who was merged into someone else by mistake, from the change log. Run it in the SQL Editor of
-- the project where it happened, with the removed player's name on the line marked ←. It undoes the latest merge of a
-- player with that name: they come back with their id, groups, tournaments, library, favorites, scenario progress and
-- recorded games, and the player they were merged into loses what the merge gave them. Their recorded games keep the
-- version the merge gave them. Running it twice is safe: the second time it stops, because the player is back.
-- See docs/ARCHITECTURE.md ("Merging players").
do $$
declare
  merged_name constant text := 'Inger';   -- ← the name of the player to put back
  merge    public.changes;
  op       jsonb;
  b        jsonb;
  keep     text;
  gone     text;
  n        int;
begin
  select * into merge from public.changes x
  where x.ops -> 0 ->> 'op' = 'merge' and x.ops -> 0 -> 'before' -> 'person' ->> 'name' = merged_name
  order by x.id desc limit 1;
  if merge.id is null then
    raise exception 'There’s no merge of a player called % in the change log.', merged_name;
  end if;
  op := merge.ops -> 0;
  b := op -> 'before';
  keep := op ->> 'into';
  gone := op -> 'key' ->> 'id';
  if exists (select 1 from public.people where id = gone) then
    raise exception '% (%) is already back.', merged_name, gone;
  end if;
  if not exists (select 1 from public.people where id = keep) then
    raise exception 'The player % was merged into (%) isn’t there any more.', merged_name, keep;
  end if;

  insert into public.people select * from jsonb_populate_record(null::public.people, b -> 'person');

  -- Groups and tournaments: theirs back; the kept player leaves the ones only the merge put them in (those rows
  -- carry the removed player's time).
  delete from public.memberships m using jsonb_populate_recordset(null::public.memberships, b -> 'memberships') x
    where m.person_id = keep and m.group_id = x.group_id and m.created_at = x.created_at;
  insert into public.memberships select * from jsonb_populate_recordset(null::public.memberships, b -> 'memberships')
    on conflict do nothing;
  delete from public.roster r using jsonb_populate_recordset(null::public.roster, b -> 'roster') x
    where r.person_id = keep and r.tournament_id = x.tournament_id and r.created_at = x.created_at;
  insert into public.roster select * from jsonb_populate_recordset(null::public.roster, b -> 'roster')
    on conflict do nothing;

  -- Recorded games.
  update public.results r set person_id = gone
    from jsonb_populate_recordset(null::public.results, b -> 'results') x
    where r.play_id = x.play_id and r.person_id = keep;
  get diagnostics n = row_count;
  update public.plays set updated_at = now()
    where id in (select x.play_id from jsonb_populate_recordset(null::public.results, b -> 'results') x);

  -- Library. Copies the merge folded into one come back with the owners they had then; with an older change log
  -- (no folded copies kept), a copy of theirs that's missing comes back from its id ("cp-<game id>-<n>").
  insert into public.copies select * from jsonb_populate_recordset(null::public.copies, coalesce(op -> 'folded_copies', '[]'::jsonb))
    on conflict do nothing;
  insert into public.copy_owners
    select o.* from jsonb_array_elements(coalesce(op -> 'folded_copies', '[]'::jsonb)) f,
                    jsonb_populate_recordset(null::public.copy_owners, f -> 'owners') o
    on conflict do nothing;
  insert into public.copies (id, game_id, created_at)
    select distinct on (x.copy_id) x.copy_id, regexp_replace(x.copy_id, '^cp-(.+)-[0-9]+$', '\1'), x.created_at
    from jsonb_populate_recordset(null::public.copy_owners, b -> 'copy_owners') x
    where not exists (select 1 from public.copies c where c.id = x.copy_id)
      and exists (select 1 from public.games g where g.id = regexp_replace(x.copy_id, '^cp-(.+)-[0-9]+$', '\1'));
  delete from public.copy_owners o using jsonb_populate_recordset(null::public.copy_owners, b -> 'copy_owners') x
    where o.person_id = keep and o.copy_id = x.copy_id and o.created_at = x.created_at;
  insert into public.copy_owners
    select x.* from jsonb_populate_recordset(null::public.copy_owners, b -> 'copy_owners') x
    where exists (select 1 from public.copies c where c.id = x.copy_id)
    on conflict do nothing;

  -- Favorites and scenario progress.
  delete from public.favorites f using jsonb_populate_recordset(null::public.favorites, b -> 'favorites') x
    where f.person_id = keep and f.game_id = x.game_id and f.created_at = x.created_at;
  insert into public.favorites select * from jsonb_populate_recordset(null::public.favorites, b -> 'favorites')
    on conflict do nothing;
  update public.scenario_groups s set players = x.players
    from jsonb_populate_recordset(null::public.scenario_groups, b -> 'scenario_groups') x
    where s.id = x.id;

  insert into public.changes (group_id, summary, ops)
  values (merge.group_id, format('Undo: %s is back (merged into someone else by mistake)', merged_name),
          jsonb_build_array(jsonb_build_object('table', 'people', 'op', 'unmerge', 'key', jsonb_build_object('id', gone),
                                               'from', keep, 'undoes', merge.id)));
  raise notice '% (%) is back: % recorded games returned.', merged_name, gone, n;
end $$;
