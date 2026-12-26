-- Merging players: the same person added twice, say by two people who each played with them before they joined.
-- One player is kept; the other's recorded games, tournaments, groups, library, favorites and scenario progress move
-- to it, and the other is removed. Two ways in:
--   merge_players(keep, gone): when you look after both (two players without a login, or one into yourself).
--   merge_invite(token): someone who has joined opens an invite for a player who is them too.
-- Refused when the two played in the same game (then they're two people) or when both have a login.
-- See docs/ARCHITECTURE.md ("Merging players"). Run once per project, after the earlier migrations.

-- The merge itself, for the two functions below, which check who may. Logs everything about the removed player
-- in the change log, so a mistake can be put back by hand.
create function app_private.merge_into(keep text, gone text, summary text) returns void
language plpgsql volatile security definer set search_path = '' as $$
declare
  k            public.people;
  g            public.people;
  clash        text;
  gone_plays   text[];
  gone_copies  text[];
  before       jsonb;
begin
  select * into k from public.people where id = keep for update;
  select * into g from public.people where id = gone for update;
  if k.id is null or g.id is null then
    raise exception 'BBBGBB_MERGE' using detail = 'That player doesn’t exist any more.';
  end if;
  if keep = gone then
    raise exception 'BBBGBB_MERGE' using detail = 'Pick two different players.';
  end if;
  if g.account_id is not null then
    raise exception 'BBBGBB_MERGE' using detail = format('%s has a login, so they can’t be merged into someone else.', g.name);
  end if;
  select gm.name into clash
  from public.results a
  join public.results b on b.play_id = a.play_id and b.person_id = gone
  join public.plays p on p.id = a.play_id
  join public.games gm on gm.id = p.game_id
  where a.person_id = keep
  order by p.date
  limit 1;
  if clash is not null then
    raise exception 'BBBGBB_MERGE' using detail = format('%s and %s played %s together, so they’re two different people.', k.name, g.name, clash);
  end if;

  select coalesce(array_agg(play_id), '{}') into gone_plays from public.results where person_id = gone;
  select coalesce(array_agg(copy_id), '{}') into gone_copies from public.copy_owners where person_id = gone;
  before := jsonb_build_object(
    'person', to_jsonb(g),
    'results', (select coalesce(jsonb_agg(to_jsonb(x)), '[]'::jsonb) from public.results x where x.person_id = gone),
    'roster', (select coalesce(jsonb_agg(to_jsonb(x)), '[]'::jsonb) from public.roster x where x.person_id = gone),
    'memberships', (select coalesce(jsonb_agg(to_jsonb(x)), '[]'::jsonb) from public.memberships x where x.person_id = gone),
    'copy_owners', (select coalesce(jsonb_agg(to_jsonb(x)), '[]'::jsonb) from public.copy_owners x where x.person_id = gone),
    'favorites', (select coalesce(jsonb_agg(to_jsonb(x)), '[]'::jsonb) from public.favorites x where x.person_id = gone),
    'scenario_groups', (select coalesce(jsonb_agg(to_jsonb(x)), '[]'::jsonb) from public.scenario_groups x where gone = any (x.players)));

  -- Recorded games: theirs now. Each one's version goes up, so a page with the old players can't save over it.
  update public.results set person_id = keep where person_id = gone;
  update public.plays set updated_at = now() where id = any (gone_plays);

  -- Tournaments and groups: in each, once (in the place the removed one had). Never an admin by merging.
  insert into public.roster (tournament_id, person_id, created_at)
    select tournament_id, keep, created_at from public.roster where person_id = gone
    on conflict do nothing;
  delete from public.roster where person_id = gone;
  insert into public.memberships (group_id, person_id, role, created_at)
    select group_id, keep, 'member', created_at from public.memberships where person_id = gone
    on conflict do nothing;
  delete from public.memberships where person_id = gone;

  -- Their library. The same box recorded for each of the two (same game, same owners after the merge) is one copy.
  insert into public.copy_owners (copy_id, person_id, created_at)
    select copy_id, keep, created_at from public.copy_owners where person_id = gone
    on conflict do nothing;
  delete from public.copy_owners where person_id = gone;
  delete from public.copies later
  where exists (select 1 from public.copy_owners o where o.copy_id = later.id and o.person_id = keep)
    and exists (
      select 1 from public.copies earlier
      where earlier.game_id = later.game_id
        and (earlier.created_at, earlier.id) < (later.created_at, later.id)
        and (earlier.id = any (gone_copies) or later.id = any (gone_copies))
        and array(select person_id from public.copy_owners where copy_id = earlier.id order by person_id)
          = array(select person_id from public.copy_owners where copy_id = later.id order by person_id));

  insert into public.favorites (person_id, game_id, created_at)
    select keep, game_id, created_at from public.favorites where person_id = gone
    on conflict do nothing;
  delete from public.favorites where person_id = gone;

  -- Scenario progress: the kept player in the removed one's place (once, in the first place either had).
  update public.scenario_groups s
  set players = array(
    select p from unnest(array_replace(s.players, gone, keep)) with ordinality as u(p, i)
    group by p order by min(i))
  where gone = any (s.players);

  delete from public.people where id = gone;   -- and their unused invites with them

  insert into public.changes (group_id, summary, ops)
  values ((select m.group_id from public.memberships m where m.person_id = keep order by m.created_at limit 1),
          summary,
          jsonb_build_array(jsonb_build_object('table', 'people', 'op', 'merge', 'key', jsonb_build_object('id', gone),
                                               'into', keep, 'before', before)));
end $$;

-- Merge two players you look after: two without a login, or one without a login into yourself. The one with a login
-- (if any) is kept. name: the name to keep, when it's not the kept player's. Returns { person, name }.
create function public.merge_players(keep text, gone text, name text default null) returns jsonb
language plpgsql volatile security definer set search_path = '' as $$
declare
  k public.people;
  g public.people;
  swap public.people;
begin
  if auth.uid() is null then
    raise exception 'BBBGBB_DENIED' using detail = 'Sign in first.';
  end if;
  select * into k from public.people where id = keep;
  select * into g from public.people where id = gone;
  if k.id is null or g.id is null then
    raise exception 'BBBGBB_MERGE' using detail = 'That player doesn’t exist any more.';
  end if;
  if g.account_id is not null and k.account_id is null then
    swap := k; k := g; g := swap;   -- the one with a login stays
  end if;
  if g.account_id is not null then
    raise exception 'BBBGBB_MERGE' using detail = format('%s and %s both have a login. Unlink one of them first.', k.name, g.name);
  end if;
  if k.account_id is not null and k.account_id <> auth.uid() then
    raise exception 'BBBGBB_MERGE'
      using detail = format('%s has joined, so only they can add %s to theirs: send them an invite for %s.', k.name, g.name, g.name);
  end if;
  if not (app_private.can_manage_person(k.id) and app_private.can_manage_person(g.id)) then
    raise exception 'BBBGBB_DENIED' using detail = format('Only people who look after %s and %s can merge them.', k.name, g.name);
  end if;
  perform app_private.merge_into(k.id, g.id, format('Merge %s into %s', g.name, k.name));
  if btrim(coalesce(merge_players.name, '')) not in ('', k.name) then
    update public.people set name = btrim(merge_players.name) where id = k.id;
  end if;
  return jsonb_build_object('person', k.id, 'name', (select x.name from public.people x where x.id = k.id));
end $$;

-- Open an invite while already playing as someone: the invite's player is you too. Their recorded games, library and
-- the rest join yours, and they're removed. The link is the inviter's say-so; opening it is yours.
create function public.merge_invite(token text) returns jsonb
language plpgsql volatile security definer set search_path = '' as $$
declare
  i    public.invites;
  p    public.people;
  mine public.people;
begin
  if auth.uid() is null then
    raise exception 'BBBGBB_DENIED' using detail = 'Sign in first.';
  end if;
  select * into mine from public.people where account_id = auth.uid();
  if mine.id is null then
    raise exception 'BBBGBB_INVITE' using detail = 'This login isn’t a player yet: take over the player instead.';
  end if;
  select * into i from public.invites where token_hash = app_private.token_hash(token) for update;
  if i.token_hash is null then
    raise exception 'BBBGBB_INVITE' using detail = 'This invite link isn’t valid. Check that the whole link was copied.';
  end if;
  select * into p from public.people where id = i.person_id for update;
  if i.used_at is not null or p.account_id is not null then
    raise exception 'BBBGBB_INVITE' using detail = format('This invite has already been used: %s has a login.', p.name);
  end if;
  if i.expires_at < now() then
    raise exception 'BBBGBB_INVITE' using detail = 'This invite has expired. Ask for a new one.';
  end if;
  perform app_private.merge_into(mine.id, p.id, format('%s added %s to theirs (an invite)', mine.name, p.name));
  return jsonb_build_object('person', mine.id, 'name', mine.name, 'merged', p.name);
end $$;

revoke execute on function app_private.merge_into(text, text, text) from public, anon, authenticated;
revoke execute on function public.merge_players(text, text, text) from public, anon;
revoke execute on function public.merge_invite(text) from public, anon;
grant execute on function public.merge_players(text, text, text) to authenticated;
grant execute on function public.merge_invite(text) to authenticated;
