-- Other ways to win than on points: dominance and the Vagabond's coalition in Root, four mermaids in Sea Salt & Paper.
--
-- * results.aim: what someone played for instead of points, whether or not it worked:
--   { "way": "Dominance", "picks": ["Fox"] }, or with someone else { "way": "Coalition", "with": "p-ben" }. null: points, as usual.
-- * Which ways a game has is with its setup choices, marked with "win", so it needs no change here:
--   games.setup: { "label": "Dominance", "options": ["Mouse", …], "win": { "not": "Vagabond", "players": 3, "noPoints": true } }.
--
-- See docs/ARCHITECTURE.md ("Other ways to win"). Run once per project, after the earlier migrations, and before publishing the
-- site that goes with it (that one saves the new column). The site before it works on the new database.

begin;

alter table public.results add column if not exists aim jsonb
  check (aim is null or (jsonb_typeof(aim) = 'object' and jsonb_typeof(aim -> 'way') is not distinct from 'string'));

-- When a player is merged into another one, whoever was in a coalition with them is in it with the other now.
create or replace function app_private.partner_follows() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  update public.results r set aim = jsonb_set(r.aim, '{with}', to_jsonb(new.person_id))
  where r.play_id = new.play_id and r.aim ->> 'with' = old.person_id;
  return null;
end $$;
revoke execute on function app_private.partner_follows() from public, anon, authenticated;
drop trigger if exists results_partner_follows on public.results;
create trigger results_partner_follows after update of person_id on public.results for each row
  when (old.person_id is distinct from new.person_id) execute function app_private.partner_follows();

-- A recorded game's edit history tells it too. (The rest as before: 20261231000024_role_picks.sql.)
create or replace function app_private.told(vals jsonb, cols jsonb) returns jsonb
language sql immutable set search_path = '' as $$
  select coalesce(jsonb_object_agg(k, case when k = 'notes' then to_jsonb(coalesce(vals ->> k, '') <> '') else vals -> k end), '{}'::jsonb)
  from jsonb_object_keys(case when jsonb_typeof(cols) = 'object' then cols else '{}'::jsonb end) k
  where k = any (array['date', 'game_id', 'notes', 'setup', 'expansions', 'winner_only', 'nobody_won', 'won_by', 'coop_won', 'coop_score',
                       'scenarios', 'scenario_group_id', 'rank', 'score', 'team', 'role', 'picks', 'turn', 'aim'])
$$;
revoke execute on function app_private.told(jsonb, jsonb) from public, anon, authenticated;

commit;
