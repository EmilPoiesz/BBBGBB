-- While testing: the admin changes games without a vote.
--
-- The admin of the first group (the one everybody joins) may change what's there on any board game they can see, just
-- like that, also when others have it. Everyone else still needs a vote, and so does the admin in Player view. Deleting a
-- game, and card games (everyone has their own version of those), stay as they were.
--
-- To go back to votes for the admin too, run this in the SQL Editor:
--
--   create or replace function app_private.admin_decides() returns boolean
--   language sql immutable set search_path = '' as $$ select false $$;
--
-- See docs/ARCHITECTURE.md ("Changing a game several people have"). Run once per project, after the earlier migrations.
-- The site needs no change for it.

begin;

create or replace function app_private.admin_decides() returns boolean
language sql immutable set search_path = '' as $$ select true $$;

-- Does nobody else have a say in this game? (Before: may_change_game.)
create or replace function app_private.only_mine(g text) returns boolean
language sql stable security definer set search_path = '' as $$
  select app_private.me() is not null
     and not exists (select 1 from app_private.voters(g) v where v.person_id <> app_private.me())
$$;

-- May the signed-in player change what's already there, just like that? When nobody else has a say in it, or as the
-- admin, for now.
create or replace function app_private.may_change_game(g text) returns boolean
language sql stable security definer set search_path = '' as $$
  select app_private.only_mine(g)
      or (app_private.admin_decides() and app_private.me() is not null and app_private.is_steward()
          and exists (select 1 from public.games x where x.id = g and x.kind <> 'cards')
          and g in (select app_private.visible_games()))
$$;

-- The games where changing what's there takes a vote, for load_all: the same.
create or replace function app_private.games_with_others() returns setof text
language sql stable security definer set search_path = '' as $$
  with free as (select app_private.admin_decides() and app_private.is_steward() as yes)
  select distinct v.game_id
  from app_private.voters(null) v join public.games x on x.id = v.game_id
  where v.person_id is distinct from (select app_private.me())
    and not ((select yes from free) and x.kind <> 'cards')
$$;

-- Deleting one, as before: only when nobody else has it, or a say in it.
create or replace function app_private.can_delete_game(g text) returns boolean
language sql stable security definer set search_path = '' as $$
  select app_private.only_mine(g) and not app_private.others_have(g)
$$;

revoke execute on function app_private.admin_decides(), app_private.only_mine(text) from public, anon, authenticated;

commit;
