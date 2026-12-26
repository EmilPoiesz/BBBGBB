-- Finding friends. Someone who signs in without an invite starts their own player (start_player). Players find
-- players who have joined by name (search_players: at least 2 letters, at most 10, joined players only, nobody
-- without a login) and ask to be friends; once the other accepts, each sees the other like someone they play with
-- (and their library), and can put them in games. See docs/ARCHITECTURE.md ("Finding friends").
-- Run once per project, after the earlier migrations.

create table public.friendships (
  requester    text not null references public.people (id) on delete cascade,
  addressee    text not null references public.people (id) on delete cascade,
  created_at   timestamptz not null default now(),
  accepted_at  timestamptz,
  primary key (requester, addressee),
  check (requester <> addressee)
);
create index on public.friendships (addressee);
-- No rules on purpose: your own come through load_all (with the other's name), changes only through the functions.
alter table public.friendships enable row level security;
revoke all on public.friendships from anon, authenticated;
grant select on public.friendships to service_role; -- the nightly backup reads everything

-- The signed-in person's player, if any.
create function app_private.me() returns text
language sql stable security definer set search_path = '' as $$
  select id from public.people where account_id = auth.uid() limit 1
$$;

-- Your friends: accepted, whoever asked.
create function app_private.my_friends() returns setof text
language sql stable security definer set search_path = '' as $$
  select case when f.requester = app_private.me() then f.addressee else f.requester end
  from public.friendships f
  where f.accepted_at is not null and app_private.me() in (f.requester, f.addressee)
$$;

-- People you see: as before, plus your friends.
create or replace function app_private.visible_people() returns setof text
language sql stable security definer set search_path = '' as $$
  select x.id from public.people x
  where auth.uid() is not null and (
    x.account_id = auth.uid()
    or x.created_by = auth.uid()
    or x.id in (select m.person_id from public.memberships m where app_private.is_admin(m.group_id))
    or x.id in (select r.person_id from public.roster r where r.tournament_id in (select app_private.visible_tournaments()))
    or x.id in (select r.person_id from public.results r where r.play_id in (select app_private.visible_plays()))
    or x.id in (select theirs.person_id from public.copy_owners theirs
                join public.copy_owners mine on mine.copy_id = theirs.copy_id
                join public.people me on me.id = mine.person_id
                where me.account_id = auth.uid())
    or x.id in (select app_private.my_friends())
  )
$$;

-- Your friendships and requests, for load_all: the other person (name and colour, even before they accept),
-- which way it went, and whether it's accepted.
create function app_private.my_friendships() returns jsonb
language sql stable security definer set search_path = '' as $$
  select coalesce(jsonb_agg(jsonb_build_object(
           'person', other.id, 'name', other.name, 'color', other.color,
           'direction', case when f.requester = me.id then 'out' else 'in' end,
           'accepted', f.accepted_at is not null) order by f.created_at), '[]'::jsonb)
  from public.friendships f
  join public.people me on me.account_id = auth.uid() and me.id in (f.requester, f.addressee)
  join public.people other on other.id = case when f.requester = me.id then f.addressee else f.requester end
$$;

grant execute on function app_private.me(), app_private.my_friends(), app_private.my_friendships() to anon, authenticated;

-- ============================================================================================
-- Starting as a player, without an invite
-- ============================================================================================

-- A signed-in login with no player becomes a new player, with this name, in the group (the first one).
create function public.start_player(name text) returns jsonb
language plpgsql volatile security definer set search_path = '' as $$
declare
  mine  public.people;
  g     text;
  pid   text;
  clean text := btrim(coalesce(start_player.name, ''));
begin
  if auth.uid() is null then
    raise exception 'BBBGBB_DENIED' using detail = 'Sign in first.';
  end if;
  select * into mine from public.people where account_id = auth.uid();
  if mine.id is not null then
    raise exception 'BBBGBB_DENIED' using detail = format('This login already plays as %s.', mine.name);
  end if;
  if clean = '' or length(clean) > 60 then
    raise exception 'BBBGBB_DENIED' using detail = 'Type your name (up to 60 letters).';
  end if;
  select id into g from public.groups order by created_at, id limit 1;
  if g is null then
    raise exception 'BBBGBB_DENIED' using detail = 'There’s no group to join yet.';
  end if;
  pid := 'p-' || substr(replace(gen_random_uuid()::text, '-', ''), 1, 8);
  insert into public.people (id, name, account_id, created_by) values (pid, clean, auth.uid(), auth.uid());
  insert into public.memberships (group_id, person_id, role) values (g, pid, 'member');
  insert into public.changes (group_id, summary, ops)
  values (g, format('%s started playing', clean),
          jsonb_build_array(jsonb_build_object('table', 'people', 'op', 'start', 'key', jsonb_build_object('id', pid))));
  return jsonb_build_object('person', pid, 'name', clean);
end $$;

-- ============================================================================================
-- Search and friend requests
-- ============================================================================================

-- Players who have joined, whose name contains what was typed (2 letters or more): at most 10, by name, with how
-- you stand: friends, requested (you asked), asks-you (they asked), or none. Never yourself, never players without
-- a login. For players only.
create function public.search_players(q text) returns jsonb
language sql stable security definer set search_path = '' as $$
  select coalesce(jsonb_agg(jsonb_build_object(
           'id', p.id, 'name', p.name, 'color', p.color,
           'status', case
             when exists (select 1 from public.friendships f where f.accepted_at is not null
                            and ((f.requester = me.id and f.addressee = p.id) or (f.requester = p.id and f.addressee = me.id))) then 'friends'
             when exists (select 1 from public.friendships f where f.requester = me.id and f.addressee = p.id) then 'requested'
             when exists (select 1 from public.friendships f where f.requester = p.id and f.addressee = me.id) then 'asks-you'
             else 'none' end) order by p.name, p.id), '[]'::jsonb)
  from public.people me,
       lateral (select x.* from public.people x
                where x.account_id is not null and x.id <> me.id
                  and position(lower(btrim(q)) in lower(x.name)) > 0
                order by x.name, x.id limit 10) p
  where me.account_id = auth.uid() and length(btrim(coalesce(q, ''))) >= 2
$$;

create function app_private.log_friends(summary text, other text) returns void
language sql volatile security definer set search_path = '' as $$
  insert into public.changes (group_id, summary, ops)
  values ((select m.group_id from public.memberships m where m.person_id = app_private.me() order by m.created_at limit 1),
          summary,
          jsonb_build_array(jsonb_build_object('table', 'friendships', 'op', 'friends', 'key',
                                               jsonb_build_object('a', app_private.me(), 'b', other))))
$$;

-- Ask a player who has joined to be friends. If they've already asked you, you're friends. Returns the new status.
create function public.request_friend(person text) returns text
language plpgsql volatile security definer set search_path = '' as $$
declare
  me   text := app_private.me();
  myname text := (select name from public.people where id = app_private.me());
  them public.people;
begin
  if me is null then
    raise exception 'BBBGBB_DENIED' using detail = 'Start as a player first.';
  end if;
  select * into them from public.people where id = person;
  if them.id is null or them.account_id is null then
    raise exception 'BBBGBB_DENIED' using detail = 'You can only ask players who have joined.';
  end if;
  if them.id = me then
    raise exception 'BBBGBB_DENIED' using detail = 'That’s you.';
  end if;
  if exists (select 1 from public.friendships f where f.accepted_at is not null
               and ((f.requester = me and f.addressee = them.id) or (f.requester = them.id and f.addressee = me))) then
    return 'friends';
  end if;
  update public.friendships set accepted_at = now() where requester = them.id and addressee = me and accepted_at is null;
  if found then
    perform app_private.log_friends(format('%s and %s are friends', myname, them.name), them.id);
    return 'friends';
  end if;
  insert into public.friendships (requester, addressee) values (me, them.id) on conflict do nothing;
  perform app_private.log_friends(format('%s asked %s to be friends', myname, them.name), them.id);
  return 'requested';
end $$;

-- Answer someone who asked you: accept, or say no thanks (the request goes).
create function public.answer_friend(person text, accept boolean) returns text
language plpgsql volatile security definer set search_path = '' as $$
declare
  me text := app_private.me();
  myname text := (select name from public.people where id = app_private.me());
begin
  if me is null then
    raise exception 'BBBGBB_DENIED' using detail = 'Start as a player first.';
  end if;
  if accept then
    update public.friendships set accepted_at = now() where requester = person and addressee = me and accepted_at is null;
    if not found then
      raise exception 'BBBGBB_DENIED' using detail = 'That request isn’t there any more.';
    end if;
    perform app_private.log_friends(format('%s and %s are friends', myname, (select name from public.people where id = person)), person);
    return 'friends';
  end if;
  delete from public.friendships where requester = person and addressee = me and accepted_at is null;
  return 'none';
end $$;

-- Take back a request you made, or stop being friends.
create function public.unfriend(person text) returns text
language plpgsql volatile security definer set search_path = '' as $$
declare
  me text := app_private.me();
begin
  if me is null then
    raise exception 'BBBGBB_DENIED' using detail = 'Start as a player first.';
  end if;
  delete from public.friendships where (requester = me and addressee = person) or (requester = person and addressee = me);
  return 'none';
end $$;

revoke execute on function public.start_player(text) from public, anon;
revoke execute on function public.search_players(text) from public, anon;
revoke execute on function public.request_friend(text) from public, anon;
revoke execute on function public.answer_friend(text, boolean) from public, anon;
revoke execute on function public.unfriend(text) from public, anon;
revoke execute on function app_private.log_friends(text, text) from public, anon, authenticated;
grant execute on function public.start_player(text) to authenticated;
grant execute on function public.search_players(text) to authenticated;
grant execute on function public.request_friend(text) to authenticated;
grant execute on function public.answer_friend(text, boolean) to authenticated;
grant execute on function public.unfriend(text) to authenticated;

-- ============================================================================================
-- load_all: as before, plus your friendships and requests.
-- ============================================================================================

create or replace function public.load_all() returns jsonb
language sql stable security invoker set search_path = '' as $$
  select jsonb_build_object(
    'people', (select coalesce(jsonb_agg(jsonb_build_object(
        'id', x.id, 'name', x.name, 'color', x.color, 'created_at', x.created_at, 'claimed', x.account_id is not null,
        'added_by_me', x.created_by is not distinct from auth.uid() and auth.uid() is not null)), '[]'::jsonb)
      from public.people x),
    'groups', (select coalesce(jsonb_agg(to_jsonb(x) - 'created_by'), '[]'::jsonb) from public.groups x),
    'memberships', (select coalesce(jsonb_agg(to_jsonb(x)), '[]'::jsonb) from public.memberships x),
    'tournaments', (select coalesce(jsonb_agg(to_jsonb(x) - 'created_by'), '[]'::jsonb) from public.tournaments x),
    'roster', (select coalesce(jsonb_agg(to_jsonb(x)), '[]'::jsonb) from public.roster x),
    'games', (select coalesce(jsonb_agg(to_jsonb(x) - 'created_by'), '[]'::jsonb) from public.games x),
    'copies', (select coalesce(jsonb_agg(to_jsonb(x) - 'created_by'), '[]'::jsonb) from public.copies x),
    'copy_owners', (select coalesce(jsonb_agg(to_jsonb(x)), '[]'::jsonb) from public.copy_owners x),
    'scenario_groups', (select coalesce(jsonb_agg(to_jsonb(x)), '[]'::jsonb) from public.scenario_groups x),
    'plays', (select coalesce(jsonb_agg((to_jsonb(x) - 'recorded_by') || jsonb_build_object(
        'recorded_by_person', (select p.id from public.people p where p.account_id = x.recorded_by limit 1))), '[]'::jsonb)
      from public.plays x),
    'play_tournaments', (select coalesce(jsonb_agg(to_jsonb(x)), '[]'::jsonb) from public.play_tournaments x),
    'results', (select coalesce(jsonb_agg(to_jsonb(x)), '[]'::jsonb) from public.results x),
    'favorites', (select coalesce(jsonb_agg(jsonb_build_object('person_id', x.person_id, 'game_id', x.game_id) order by x.created_at), '[]'::jsonb)
      from public.favorites x),
    'friendships', app_private.my_friendships(),
    'me', jsonb_build_object(
      'signed_in', auth.uid() is not null,
      'person', (select p.id from public.people p where p.account_id = auth.uid() limit 1))
  )
$$;
grant execute on function public.load_all() to anon, authenticated;
