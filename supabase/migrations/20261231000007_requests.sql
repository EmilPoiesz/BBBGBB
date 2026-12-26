-- Requests about someone else's games. Your library is yours to change, so instead of changing theirs you ask:
-- * share: "can I share your copy?" On a yes, you join their copy, and a copy of the same game that's only yours goes
--   (it's the same box).
-- * change: "this should change: …" (free text). They edit the game themselves and mark it done.
-- They show on the owner's page (load_all lists yours, both ways, with names); answering or taking one back goes through
-- the functions below. See docs/ARCHITECTURE.md ("Requests"). Run once per project, after the earlier migrations.

create table public.requests (
  id          bigint generated always as identity primary key,
  kind        text not null check (kind in ('share', 'change')),
  game_id     text not null references public.games (id) on delete cascade,
  requester   text not null references public.people (id) on delete cascade,
  owner       text not null references public.people (id) on delete cascade,
  note        text check (note is null or length(note) <= 500),
  created_at  timestamptz not null default now(),
  check (requester <> owner)
);
create unique index requests_one_share on public.requests (game_id, requester, owner) where kind = 'share';
create index on public.requests (owner);
-- No rules on purpose: yours come through load_all; changes only through the functions.
alter table public.requests enable row level security;
revoke all on public.requests from anon, authenticated;
grant select on public.requests to service_role; -- the nightly backup reads everything

-- Your requests, both ways, for load_all: the game and the other person by name, so they show before anything else.
create function app_private.my_requests() returns jsonb
language sql stable security definer set search_path = '' as $$
  select coalesce(jsonb_agg(jsonb_build_object(
           'id', r.id, 'kind', r.kind, 'game', r.game_id, 'game_name', g.name, 'note', r.note,
           'direction', case when r.owner = me.id then 'in' else 'out' end,
           'person', other.id, 'name', other.name, 'color', other.color) order by r.created_at), '[]'::jsonb)
  from public.requests r
  join public.people me on me.account_id = auth.uid() and me.id in (r.owner, r.requester)
  join public.people other on other.id = case when r.owner = me.id then r.requester else r.owner end
  join public.games g on g.id = r.game_id
$$;
grant execute on function app_private.my_requests() to anon, authenticated;

create function app_private.log_request(summary text, game text) returns void
language sql volatile security definer set search_path = '' as $$
  insert into public.changes (group_id, summary, ops)
  values ((select m.group_id from public.memberships m where m.person_id = app_private.me() order by m.created_at limit 1),
          summary,
          jsonb_build_array(jsonb_build_object('table', 'requests', 'op', 'request', 'key', jsonb_build_object('game', game))))
$$;
revoke execute on function app_private.log_request(text, text) from public, anon, authenticated;

-- Ask to share someone's copy of a game (someone who has joined, whom you see, and who owns a copy you're not on).
create function public.ask_share(game text, owner text, note text default null) returns text
language plpgsql volatile security definer set search_path = '' as $$
#variable_conflict use_column
declare
  me   text := app_private.me();
  them public.people;
  g    public.games;
begin
  if me is null then
    raise exception 'BBBGBB_DENIED' using detail = 'Start as a player first.';
  end if;
  select * into them from public.people where id = ask_share.owner;
  select * into g from public.games where id = ask_share.game;
  if them.id is null or them.account_id is null or them.id = me or not (them.id in (select app_private.visible_people())) then
    raise exception 'BBBGBB_DENIED' using detail = 'You can only ask someone you play with who has joined.';
  end if;
  if g.id is null or not exists (select 1 from public.copies c join public.copy_owners o on o.copy_id = c.id
                                 where c.game_id = g.id and o.person_id = them.id) then
    raise exception 'BBBGBB_DENIED' using detail = format('%s doesn’t have that game.', them.name);
  end if;
  if exists (select 1 from public.copies c join public.copy_owners o on o.copy_id = c.id join public.copy_owners mine on mine.copy_id = c.id
             where c.game_id = g.id and o.person_id = them.id and mine.person_id = me) then
    raise exception 'BBBGBB_DENIED' using detail = format('You already share %s’s copy.', them.name);
  end if;
  insert into public.requests (kind, game_id, requester, owner, note)
  values ('share', g.id, me, them.id, nullif(btrim(coalesce(ask_share.note, '')), ''))
  on conflict (game_id, requester, owner) where kind = 'share' do update set note = excluded.note;
  perform app_private.log_request(format('%s asked %s to share %s', (select name from public.people where id = me), them.name, g.name), g.id);
  return 'asked';
end $$;

-- Suggest a change to a game: to each owner who has joined (that you don't look after), with what should change.
create function public.suggest_change(game text, note text) returns integer
language plpgsql volatile security definer set search_path = '' as $$
declare
  me    text := app_private.me();
  g     public.games;
  clean text := btrim(coalesce(suggest_change.note, ''));
  n     integer;
begin
  if me is null then
    raise exception 'BBBGBB_DENIED' using detail = 'Start as a player first.';
  end if;
  if clean = '' or length(clean) > 500 then
    raise exception 'BBBGBB_DENIED' using detail = 'Say what should change (up to 500 letters).';
  end if;
  select * into g from public.games where id = suggest_change.game;
  if g.id is null or not (g.id in (select app_private.visible_games())) then
    raise exception 'BBBGBB_DENIED' using detail = 'That game isn’t there any more.';
  end if;
  insert into public.requests (kind, game_id, requester, owner, note)
  select distinct 'change', g.id, me, o.person_id, clean
  from public.copies c
  join public.copy_owners o on o.copy_id = c.id
  join public.people p on p.id = o.person_id
  where c.game_id = g.id and p.account_id is not null and o.person_id <> me and not app_private.can_manage_person(o.person_id);
  get diagnostics n = row_count;
  if n = 0 then
    raise exception 'BBBGBB_DENIED' using detail = 'Nobody who has joined owns it: you can change it yourself.';
  end if;
  perform app_private.log_request(format('%s suggested a change to %s', (select name from public.people where id = me), g.name), g.id);
  return n;
end $$;

-- Answer a request to you. A share: yes joins them to your copy (their own copy of the same game goes: it's the same
-- box). A change: yes means done. No: the request goes.
create function public.answer_request(request bigint, accept boolean) returns text
language plpgsql volatile security definer set search_path = '' as $$
declare
  me  text := app_private.me();
  r   public.requests;
  cid text;
  gname text;
begin
  select * into r from public.requests where id = answer_request.request for update;
  if me is null or r.id is null or r.owner <> me then
    raise exception 'BBBGBB_DENIED' using detail = 'That request isn’t there any more.';
  end if;
  if accept and r.kind = 'share' then
    select c.id into cid from public.copies c join public.copy_owners o on o.copy_id = c.id
    where c.game_id = r.game_id and o.person_id = me order by c.created_at, c.id limit 1;
    if cid is null then
      delete from public.requests where id = r.id;
      raise exception 'BBBGBB_DENIED' using detail = 'You don’t have that game any more.';
    end if;
    insert into public.copy_owners (copy_id, person_id) values (cid, r.requester) on conflict do nothing;
    delete from public.copies c
    where c.game_id = r.game_id and c.id <> cid
      and exists (select 1 from public.copy_owners o where o.copy_id = c.id and o.person_id = r.requester)
      and not exists (select 1 from public.copy_owners o where o.copy_id = c.id and o.person_id <> r.requester);
    select name into gname from public.games where id = r.game_id;
    perform app_private.log_request(format('%s and %s share %s', (select name from public.people where id = me),
                                           (select name from public.people where id = r.requester), gname), r.game_id);
  end if;
  delete from public.requests where id = r.id;
  return case when accept and r.kind = 'share' then 'shared' when accept then 'done' else 'declined' end;
end $$;

-- Take back a request you made.
create function public.cancel_request(request bigint) returns text
language plpgsql volatile security definer set search_path = '' as $$
begin
  delete from public.requests where id = cancel_request.request and requester = app_private.me();
  if not found then
    raise exception 'BBBGBB_DENIED' using detail = 'That request isn’t there any more.';
  end if;
  return 'cancelled';
end $$;

revoke execute on function public.ask_share(text, text, text) from public, anon;
revoke execute on function public.suggest_change(text, text) from public, anon;
revoke execute on function public.answer_request(bigint, boolean) from public, anon;
revoke execute on function public.cancel_request(bigint) from public, anon;
grant execute on function public.ask_share(text, text, text) to authenticated;
grant execute on function public.suggest_change(text, text) to authenticated;
grant execute on function public.answer_request(bigint, boolean) to authenticated;
grant execute on function public.cancel_request(bigint) to authenticated;

-- load_all: as before, plus your requests.
create or replace function public.load_all() returns jsonb
language sql stable security invoker set search_path = '' as $$
  select jsonb_build_object(
    'people', (select coalesce(jsonb_agg(jsonb_build_object(
        'id', x.id, 'name', x.name, 'color', x.color, 'created_at', x.created_at, 'claimed', x.account_id is not null,
        'added_by_me', x.created_by is not distinct from auth.uid() and auth.uid() is not null)), '[]'::jsonb)
      from public.people x),
    'groups', (select coalesce(jsonb_agg(to_jsonb(x) - 'created_by'), '[]'::jsonb) from public.groups x),
    'memberships', (select coalesce(jsonb_agg(to_jsonb(x)), '[]'::jsonb) from public.memberships x),
    'tournaments', (select coalesce(jsonb_agg((to_jsonb(x) - 'created_by') || jsonb_build_object(
        'started_by_me', x.created_by is not distinct from auth.uid() and auth.uid() is not null)), '[]'::jsonb)
      from public.tournaments x),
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
    'requests', app_private.my_requests(),
    'me', jsonb_build_object(
      'signed_in', auth.uid() is not null,
      'person', (select p.id from public.people p where p.account_id = auth.uid() limit 1))
  )
$$;
grant execute on function public.load_all() to anon, authenticated;
