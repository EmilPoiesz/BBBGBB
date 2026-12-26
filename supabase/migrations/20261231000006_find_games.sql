-- Adding a game someone has already added: search every board game on the site by name (search_games) and add a copy
-- of that same game to your library (own_game), instead of typing it all in again and making a second one. The search
-- tells what a game is (its name, picture, players, time, family), never who owns it or its notes.
-- See docs/ARCHITECTURE.md ("Finding games"). Run once per project, after the earlier migrations.

-- Board games whose name contains what was typed (2 letters or more): at most 8, by name, the most owned first among
-- games with the same name. For players only.
create function public.search_games(q text) returns jsonb
language sql stable security definer set search_path = '' as $$
  select coalesce(jsonb_agg(jsonb_build_object(
           'id', g.id, 'name', g.name, 'family', g.family, 'min_players', g.min_players, 'max_players', g.max_players,
           'play_time', g.play_time, 'coop', g.coop, 'image', g.image, 'image_credit', g.image_credit, 'owners', g.owners)
         order by lower(g.name), g.owners desc, g.id), '[]'::jsonb)
  from (select x.*, (select count(distinct o.person_id) from public.copies c join public.copy_owners o on o.copy_id = c.id
                     where c.game_id = x.id) as owners
        from public.games x
        where x.kind = 'board'
          and app_private.me() is not null
          and length(btrim(coalesce(q, ''))) >= 2
          and position(lower(btrim(q)) in lower(x.name)) > 0
        order by lower(x.name), x.id
        limit 8) g
$$;

-- Add a copy of this game to someone's library: yours (the default), or that of someone you look after.
create function public.own_game(game text, person text default null) returns jsonb
language plpgsql volatile security definer set search_path = '' as $$
declare
  who  text := coalesce(own_game.person, app_private.me());
  g    public.games;
  cid  text;
  whose text;
begin
  if app_private.me() is null then
    raise exception 'BBBGBB_DENIED' using detail = 'Start as a player first.';
  end if;
  select * into g from public.games where id = own_game.game;
  if g.id is null then
    raise exception 'BBBGBB_DENIED' using detail = 'That game isn’t there any more.';
  end if;
  if g.kind <> 'board' then
    raise exception 'BBBGBB_DENIED' using detail = 'Card games aren’t anyone’s: they’re there for everyone already.';
  end if;
  if not app_private.can_manage_person(who) then
    raise exception 'BBBGBB_DENIED' using detail = 'Only they can add games to their library.';
  end if;
  select p.name into whose from public.people p where p.id = who;
  if exists (select 1 from public.copies c join public.copy_owners o on o.copy_id = c.id where c.game_id = g.id and o.person_id = who) then
    return jsonb_build_object('already', true, 'name', g.name);
  end if;
  cid := 'cp-' || substr(replace(gen_random_uuid()::text, '-', ''), 1, 10);
  insert into public.copies (id, game_id, created_by) values (cid, g.id, auth.uid());
  insert into public.copy_owners (copy_id, person_id) values (cid, who);
  insert into public.changes (group_id, summary, ops)
  values ((select m.group_id from public.memberships m where m.person_id = app_private.me() order by m.created_at limit 1),
          format('Add %s to %s’s library', g.name, whose),
          jsonb_build_array(jsonb_build_object('table', 'copies', 'op', 'insert', 'key', jsonb_build_object('id', cid),
                                               'after', jsonb_build_object('game_id', g.id, 'owner', who))));
  return jsonb_build_object('copy', cid, 'name', g.name);
end $$;

revoke execute on function public.search_games(text) from public, anon;
revoke execute on function public.own_game(text, text) from public, anon;
grant execute on function public.search_games(text) to authenticated;
grant execute on function public.own_game(text, text) to authenticated;
