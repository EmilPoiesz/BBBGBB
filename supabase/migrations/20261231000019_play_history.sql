-- A recorded game's edit history: who changed it, when, and what it was before.
--
-- Every save is in the change log already (public.changes). That's only for whoever made the change and the group's
-- admins, since it names people and holds everything a save touched. play_history gives the part about one recorded
-- game, to those who can see that game:
--
--   [{ at, person, ops: [{ table, op, person, tournament, was, now }] }]     oldest first
--
--   person       who made the change (null: nobody you know), and in ops whose result it's about.
--   was, now     only the columns that changed. Notes say whether there were any, not what they said: someone may have
--                taken something out on purpose.
--
-- The site asks for it when someone opens "Played" on a game; without it, it says when the game last changed.
-- See docs/ARCHITECTURE.md ("Saving"). Run once per project, after the earlier migrations.

begin;

-- Finding a game's changes without reading the whole log.
create index if not exists changes_ops_idx on public.changes using gin (ops jsonb_path_ops);

-- The part of a row (`was` or `now`) that's told: these columns, and of the notes only whether there are any.
create or replace function app_private.told(vals jsonb, cols jsonb) returns jsonb
language sql immutable set search_path = '' as $$
  select coalesce(jsonb_object_agg(k, case when k = 'notes' then to_jsonb(coalesce(vals ->> k, '') <> '') else vals -> k end), '{}'::jsonb)
  from jsonb_object_keys(case when jsonb_typeof(cols) = 'object' then cols else '{}'::jsonb end) k
  where k = any (array['date', 'game_id', 'notes', 'setup', 'expansions', 'winner_only', 'nobody_won', 'won_by', 'coop_won', 'coop_score',
                       'scenarios', 'scenario_group_id', 'rank', 'score', 'team', 'role', 'turn'])
$$;
revoke execute on function app_private.told(jsonb, jsonb) from public, anon, authenticated;

create or replace function public.play_history(play text) returns jsonb
language sql stable security definer set search_path = '' as $$
  select coalesce(jsonb_agg(jsonb_build_object('at', h.at, 'person', h.person, 'ops', h.ops) order by h.id), '[]'::jsonb)
  from (
    select c.id, c.at,
      (select p.id from public.people p where p.account_id = c.account_id and p.id in (select app_private.visible_people())) as person,
      (select jsonb_agg(jsonb_build_object(
                'table', o ->> 'table', 'op', o ->> 'op',
                'person', o -> 'key' ->> 'person_id', 'tournament', o -> 'key' ->> 'tournament_id',
                'was', app_private.told(o -> 'before', case when o ->> 'op' = 'delete' then o -> 'before' else o -> 'after' end),
                'now', app_private.told(o -> 'after', o -> 'after')) order by i)
       from jsonb_array_elements(c.ops) with ordinality u (o, i)
       where o ->> 'op' in ('insert', 'update', 'delete')
         and case o ->> 'table'
               when 'plays' then o -> 'key' ->> 'id' = play_history.play
               when 'results' then o -> 'key' ->> 'play_id' = play_history.play
               when 'play_tournaments' then o -> 'key' ->> 'play_id' = play_history.play
                 and o -> 'key' ->> 'tournament_id' in (select app_private.visible_tournaments())
               else false end) as ops
    from public.changes c
    where play_history.play in (select app_private.visible_plays())
      and (c.ops @> jsonb_build_array(jsonb_build_object('table', 'plays', 'key', jsonb_build_object('id', play_history.play)))
           or c.ops @> jsonb_build_array(jsonb_build_object('key', jsonb_build_object('play_id', play_history.play))))
  ) h
  where h.ops is not null
$$;
revoke execute on function public.play_history(text) from public, anon;
grant execute on function public.play_history(text) to authenticated;

commit;
