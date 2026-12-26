-- Merging, safer. A check on the test project showed that a joined player could merge someone who hasn't joined
-- (and whom they didn't add) into themselves, and so remove them. Now:
-- * You can only merge away a player you could remove: one you added, or anyone in a group you run. With two players
--   without a login, the one you may remove is the one merged away (the other is kept, with the name you pick).
-- * An invite you made yourself can't merge into you: it's for sending to the person.
-- * The change log also keeps the copies a merge folds into one, with all their owners, so a merge can be undone
--   completely (supabase/recovery/unmerge_player.sql).
-- * load_all says which players you added (added_by_me), so the site offers only merges that will work.
-- See docs/ARCHITECTURE.md ("Merging players"). Run once per project, after 20261230000001_merge_players.sql.

-- May the signed-in person remove this player? The same as removing one: no login, and you added them or you run a
-- group they're in.
create function app_private.can_remove_person(person text) returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (
    select 1 from public.people p
    where p.id = person and p.account_id is null and auth.uid() is not null
      and (p.created_by = auth.uid()
           or exists (select 1 from public.memberships m where m.person_id = person and app_private.is_admin(m.group_id)))
  )
$$;
grant execute on function app_private.can_remove_person(text) to authenticated;

create or replace function app_private.merge_into(keep text, gone text, summary text) returns void
language plpgsql volatile security definer set search_path = '' as $$
declare
  k            public.people;
  g            public.people;
  clash        text;
  gone_plays   text[];
  gone_copies  text[];
  folded       text[];
  folded_rows  jsonb;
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

  update public.results set person_id = keep where person_id = gone;
  update public.plays set updated_at = now() where id = any (gone_plays);

  insert into public.roster (tournament_id, person_id, created_at)
    select tournament_id, keep, created_at from public.roster where person_id = gone
    on conflict do nothing;
  delete from public.roster where person_id = gone;
  insert into public.memberships (group_id, person_id, role, created_at)
    select group_id, keep, 'member', created_at from public.memberships where person_id = gone
    on conflict do nothing;
  delete from public.memberships where person_id = gone;

  insert into public.copy_owners (copy_id, person_id, created_at)
    select copy_id, keep, created_at from public.copy_owners where person_id = gone
    on conflict do nothing;
  delete from public.copy_owners where person_id = gone;
  -- The same box recorded for each of the two is one copy. The ones folded away are logged with their owners.
  select coalesce(array_agg(later.id), '{}') into folded
  from public.copies later
  where exists (select 1 from public.copy_owners o where o.copy_id = later.id and o.person_id = keep)
    and exists (
      select 1 from public.copies earlier
      where earlier.game_id = later.game_id
        and (earlier.created_at, earlier.id) < (later.created_at, later.id)
        and (earlier.id = any (gone_copies) or later.id = any (gone_copies))
        and array(select person_id from public.copy_owners where copy_id = earlier.id order by person_id)
          = array(select person_id from public.copy_owners where copy_id = later.id order by person_id));
  select coalesce(jsonb_agg(to_jsonb(c) || jsonb_build_object(
           'owners', (select coalesce(jsonb_agg(to_jsonb(o)), '[]'::jsonb) from public.copy_owners o where o.copy_id = c.id))), '[]'::jsonb)
    into folded_rows
  from public.copies c where c.id = any (folded);
  delete from public.copies where id = any (folded);

  insert into public.favorites (person_id, game_id, created_at)
    select keep, game_id, created_at from public.favorites where person_id = gone
    on conflict do nothing;
  delete from public.favorites where person_id = gone;

  update public.scenario_groups s
  set players = array(
    select p from unnest(array_replace(s.players, gone, keep)) with ordinality as u(p, i)
    group by p order by min(i))
  where gone = any (s.players);

  delete from public.people where id = gone;

  insert into public.changes (group_id, summary, ops)
  values ((select m.group_id from public.memberships m where m.person_id = keep order by m.created_at limit 1),
          summary,
          jsonb_build_array(jsonb_build_object('table', 'people', 'op', 'merge', 'key', jsonb_build_object('id', gone),
                                               'into', keep, 'before', before, 'folded_copies', folded_rows)));
end $$;
revoke execute on function app_private.merge_into(text, text, text) from public, anon, authenticated;

create or replace function public.merge_players(keep text, gone text, name text default null) returns jsonb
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
  -- Two without a login: the one you may remove is merged away.
  if k.account_id is null and not app_private.can_remove_person(g.id) and app_private.can_remove_person(k.id) then
    swap := k; k := g; g := swap;
  end if;
  if not app_private.can_remove_person(g.id) then
    raise exception 'BBBGBB_DENIED'
      using detail = format('Only whoever added %s, or an admin, can merge them into someone. If %s is you, ask them for an invite for %s.',
                            g.name, g.name, g.name);
  end if;
  if not app_private.can_manage_person(k.id) then
    raise exception 'BBBGBB_DENIED' using detail = format('Only people who look after %s can merge someone into them.', k.name);
  end if;
  perform app_private.merge_into(k.id, g.id, format('Merge %s into %s', g.name, k.name));
  if btrim(coalesce(merge_players.name, '')) not in ('', k.name) then
    update public.people set name = btrim(merge_players.name) where id = k.id;
  end if;
  return jsonb_build_object('person', k.id, 'name', (select x.name from public.people x where x.id = k.id));
end $$;

create or replace function public.merge_invite(token text) returns jsonb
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
  if i.created_by = auth.uid() then
    raise exception 'BBBGBB_INVITE' using detail = format('You made this invite: send it to %s instead.', p.name);
  end if;
  perform app_private.merge_into(mine.id, p.id, format('%s added %s to theirs (an invite)', mine.name, p.name));
  return jsonb_build_object('person', mine.id, 'name', mine.name, 'merged', p.name);
end $$;

grant execute on function public.merge_players(text, text, text) to authenticated;
grant execute on function public.merge_invite(text) to authenticated;

-- load_all: as before, plus which players you added.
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
    'me', jsonb_build_object(
      'signed_in', auth.uid() is not null,
      'person', (select p.id from public.people p where p.account_id = auth.uid() limit 1))
  )
$$;
grant execute on function public.load_all() to anon, authenticated;
