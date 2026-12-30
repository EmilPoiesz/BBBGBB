-- What a player picked with their role: the Vagabond's character in Root, the three captains of the Knaves.
--
-- * results.picks: the names, as they are in the game: '{Ronin}', '{Thief,Ronin,Cheat}'. null: nothing noted.
-- * What there is to pick is one of the game's setup choices, with who picks it and how many:
--   games.setup: { "label": "Character", "options": ["Thief", …], "for": "Vagabond", "pick": 1 }. That needs no change here,
--   and expansions add to it like to any other choice (games.boxes: "setup": { "Character": ["Ronin"] }).
--
-- See docs/ARCHITECTURE.md ("Expansions"). Run once per project, after the earlier migrations, and before publishing the
-- site that goes with it (that one saves the new column). The site before it works on the new database.

begin;

alter table public.results add column if not exists picks text[];

-- A recorded game's edit history tells it too. (The rest as before: 20261231000019_play_history.sql.)
create or replace function app_private.told(vals jsonb, cols jsonb) returns jsonb
language sql immutable set search_path = '' as $$
  select coalesce(jsonb_object_agg(k, case when k = 'notes' then to_jsonb(coalesce(vals ->> k, '') <> '') else vals -> k end), '{}'::jsonb)
  from jsonb_object_keys(case when jsonb_typeof(cols) = 'object' then cols else '{}'::jsonb end) k
  where k = any (array['date', 'game_id', 'notes', 'setup', 'expansions', 'winner_only', 'nobody_won', 'won_by', 'coop_won', 'coop_score',
                       'scenarios', 'scenario_group_id', 'rank', 'score', 'team', 'role', 'picks', 'turn'])
$$;
revoke execute on function app_private.told(jsonb, jsonb) from public, anon, authenticated;

commit;
