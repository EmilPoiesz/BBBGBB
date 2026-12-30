-- Does a game score points? Said once, on the game: then there's a box for everyone's points whenever it's recorded.
--
-- * games.scores_points: true, or null when nobody said so. (Never false: that way saying so fills in what's missing, and
--   only taking it off again takes a vote, like the game's other details.)
-- * Games that had points noted before, or where the lowest win, score points.
--
-- See docs/ARCHITECTURE.md. Run once per project, after the earlier migrations, and before publishing the site that goes
-- with it (that one saves the new column). The site before it works on the new database.

begin;

alter table public.games add column if not exists scores_points boolean check (scores_points);

-- As before, knowing the new one.
create or replace function app_private.game_facts(kind text) returns text[]
language sql immutable set search_path = '' as $$
  select array['name', 'family', 'min_players', 'max_players', 'play_time', 'decks', 'jokers', 'coop', 'team_size', 'winner_only',
               'sides', 'can_lose', 'scores_points', 'low_wins',
               'scenario_label', 'scenario_count', 'role_label', 'roles', 'setup', 'image', 'image_credit']
         || case when kind = 'cards' then array['notes'] else array['boxes', 'pictures'] end
$$;

update public.games g set scores_points = true
where g.scores_points is null
  and (g.low_wins or exists (
    select 1 from public.plays p
    where p.game_id = g.id
      and (p.won_by is not null or p.coop_score is not null or exists (select 1 from public.results r where r.play_id = p.id and r.score is not null))));

-- Someone's own version of a card game, where the lowest win.
update public.copies c set house_rules = c.house_rules || '{"scores_points": true}'
from public.games g
where g.id = c.game_id and g.scores_points is null and c.house_rules -> 'low_wins' = 'true';

commit;
