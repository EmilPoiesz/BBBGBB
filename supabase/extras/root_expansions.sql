-- Root with everything there is for it: the four main expansions, the two decks, the hirelings and the extras (not the bots),
-- each with what it adds (factions, maps, decks, hirelings, landmarks, characters and captains) and its type; the two ways to win
-- other than on points: dominance and the Vagabond's coalition; and the restrictions: the Knaves and the Vagabond are never in the
-- same game, nor a hireling and the faction it's from; dominance is from 3 players and excludes points and the Vagabond, and a coalition
-- is from 4 and requires them; and the frogs' dominance requires the Lilypad Diaspora. (As of December 2026, from Leder Games' own pages, the Law of Root, Homeland's rulebook,
-- the Root Database, the Root wiki and Wikipedia.)
--
-- Only fills in: expansions, factions, maps and so on that Root already has keep their names, pictures and order, and what's
-- missing comes after them. Which ones are in someone's box, and recorded games, stay as they are. Except for:
--   * the bots (Clockwork), which it used to fill in: they go when nobody has them in their box and no recorded game used them;
--   * the hirelings: the box for them, which came first, is first; it used to be called Marauder Hirelings here, and gets its whole
--     name, also in people's boxes and recorded games; and a hireling listed on another expansion goes to the one it comes with;
--   * that Squires & Disciples lets someone keep their points for dominance: the site doesn't ask that any more, so it's taken off;
--   * who can go for dominance and a coalition, from how many players, that dominance takes your points, and that the frogs' dominance
--     requires the Lilypad Diaspora: restrictions like the others now, instead of a part of those ways to win.
-- It also says that Root scores points. Running it again changes nothing. Run it after 20261231000029_ways_to_win.sql; at the end it
-- lists what Root has then.

begin;

-- The name on the list that means this one ("Maurauder" for "Marauder"), or null.
create or replace function pg_temp.known(names text[], pattern text) returns text language sql immutable as $$
  select n from unnest(names) with ordinality x(n, i) where n ~* pattern order by i limit 1
$$;
-- An expansion without these: they come with another one.
create or replace function pg_temp.without(box jsonb, label text, names text[]) returns jsonb language sql immutable as $$
  select case when not coalesce(box -> 'setup' -> label ?| names, false) then box
              when not box -> 'setup' -> label <@ to_jsonb(names) then jsonb_set(box, array['setup', label], (box -> 'setup' -> label) - names)
              when (box -> 'setup') - label = '{}' then box - 'setup'
              else box #- array['setup', label] end
$$;

do $$
declare
  -- What there is: each with how it may be written already ("is", and beside every name), its type, for up to how many
  -- players it makes the game, and what it adds. After a hireling: the factions it can't be in a game with, its own (Law of Root
  -- A.6.5; the Exile goes for the Vagabond and the Knaves). The ones with none are from no faction.
  all_of constant jsonb := '[
    {"base": true, "roles": [["Marquise de Cat", "marquise"], ["Eyrie Dynasties", "eyrie"], ["Woodland Alliance", "alliance"], ["Vagabond", "^(the )?vagabond$"]],
     "setup": {"Map": [["Autumn", "autumn|^fall"], ["Winter", "winter"]], "Deck": [["Standard", "standard|base|original"]],
       "Character": [["Thief", "thief"], ["Tinker", "tinker"], ["Ranger", "ranger"]]}},
    {"name": "Riverfolk", "is": "^(the )?riverfolk( expansion)?$", "players": 6, "roles": [["Riverfolk Company", "riverfolk"], ["Lizard Cult", "lizard"]],
     "setup": {"Character": [["Arbiter", "arbiter"], ["Scoundrel", "scoundrel"], ["Vagrant", "vagrant"]]}},
    {"name": "Underworld", "is": "^(the )?underworld( expansion)?$", "players": 6, "roles": [["Underground Duchy", "duchy"], ["Corvid Conspiracy", "corvid"]],
     "setup": {"Map": [["Lake", "lake"], ["Mountain", "mountain"]], "Landmarks": [["Ferry", "ferry"], ["Tower", "tower"]]}},
    {"name": "Marauder", "is": "^(the )?m[aur]+ders?( expansion)?$", "roles": [["Lord of the Hundreds", "hundreds"], ["Keepers in Iron", "keepers"]],
     "setup": {"Hirelings": [["Forest Patrol", "forest patrol", "marquise"], ["Last Dynasty", "last dynasty", "eyrie"], ["Spring Uprising", "spring uprising", "alliance"],
                             ["The Exile", "exile", "^(the )?vagabond$", "knaves"]]}},
    {"name": "Homeland", "is": "^(the )?homelands?( expansion)?$", "roles": [["Lilypad Diaspora", "diaspora"], ["Twilight Council", "twilight"], ["Knaves of the Deepwood", "knaves"]],
     "setup": {"Map": [["Marsh", "marsh"], ["Gorge", "gorge"]], "Landmarks": [["Foxburrow", "fox ?burrow"], ["Mousehold", "mouse ?hold"], ["Rabbittown", "rabbit.?town"]],
       "Character": [["Jailor", "jail[oe]r"], ["Gladiator", "gladiator"], ["Cheat", "cheat"]],
       "Captains": [["Jailor", "jail[oe]r"], ["Gladiator", "gladiator"], ["Cheat", "cheat"], ["Thief", "thief"], ["Tinker", "tinker"], ["Ranger", "ranger"],
                    ["Arbiter", "arbiter"], ["Scoundrel", "scoundrel"], ["Vagrant", "vagrant"], ["Ronin", "ronin"], ["Adventurer", "adventurer"], ["Harrier", "harrier"]]}},
    {"name": "Exiles & Partisans", "is": "exiles", "type": "Decks", "setup": {"Deck": [["Exiles & Partisans", "exiles"]]}},
    {"name": "Squires & Disciples", "is": "squires", "type": "Decks", "setup": {"Deck": [["Squires & Disciples", "squires"]]}},
    {"name": "Marauder Hirelings & Hireling Box", "was": "Marauder Hirelings", "is": "m[aur]+ders? hireling|hirelings? box", "type": "Hirelings", "first": true,
     "setup": {"Hirelings": [["Flame Bearers", "flame", "hundreds"], ["Vault Keepers", "vault", "keepers"], ["Popular Band", "popular band"]]}},
    {"name": "Riverfolk Hirelings", "is": "riverfolk hireling", "type": "Hirelings",
     "setup": {"Hirelings": [["Riverfolk Flotilla", "flotilla", "riverfolk"], ["Warm Sun Prophets", "prophets", "lizard"], ["Highway Bandits", "bandits"]]}},
    {"name": "Underworld Hirelings", "is": "underworld hireling", "type": "Hirelings",
     "setup": {"Hirelings": [["Sunward Expedition", "sunward", "duchy"], ["Corvid Spies", "spies", "corvid"], ["Furious Protector", "protector"]]}},
    {"name": "Homeland Hirelings", "is": "homelands? hireling", "type": "Hirelings",
     "setup": {"Hirelings": [["River Roamers", "roamers", "diaspora"], ["Sunny Advocates", "advocates", "twilight"], ["Prosperous Farmers", "farmers"]]}},
    {"name": "Vagabond Pack", "is": "vagabond pack", "type": "Extras",
     "setup": {"Character": [["Ronin", "ronin"], ["Adventurer", "adventurer"], ["Harrier", "harrier"]]}},
    {"name": "Landmarks", "is": "landmark", "type": "Extras",
     "setup": {"Landmarks": [["Black Market", "black market"], ["Lost City", "lost city"], ["Legendary Forge", "forge"], ["Elder Treetop", "treetop"]]}}
  ]';
  types constant text[] := '{"",decks,hirelings,extras}';
  several constant text := '^(hireling|landmark)s?$';   -- more than one of them per game
  -- The ones that go with a faction, not with the whole game: the Vagabond's character, and the Knaves' three captains
  -- (all twelve cards are in the Homeland box; for a pawn you don't have, take another).
  one_picks constant jsonb := '{"character": ["^(the )?vagabond$", 1], "captain": ["knaves", 3]}';
  -- Winning without 30 points (Law of Root 3.3, 9.2.8 and 16.2.2). Not with two players: the dominance cards are out then. The one
  -- for frogs comes with Homeland.
  vagabond constant text := '^(the )?vagabond$';
  -- Two that can't be in the same game, the Vagabond and the Knaves (Law of Root 18.2.1) and the hirelings' above: saving a game asks
  -- when both are. And the frogs' card requires the Diaspora: it asks when that's without them. (Who can go for a way to win itself is
  -- said the same way: it excludes the Vagabond, or requires them.)
  restrictions jsonb; -- the ones it has, and these
  first  text;        -- the id of the expansion that's first of its type
  was    text;        -- what that was called here before
  ways   jsonb;
  way    jsonb;
  g      public.games;
  many   integer;
  roles  text[];
  wins   jsonb := '{}';   -- { label: { "shares": true } }, for the other ways to win: that one is along with another player
  setup  jsonb;       -- { label: [options] }, with
  labels text[];      -- the labels in order
  boxes  jsonb;
  e      jsonb;       -- one of all_of
  box    jsonb;
  taken  text[];      -- what comes with another expansion already
  mine   text[];
  x      jsonb;
  k      text;
  label  text;
  name   text;
begin
  select count(*) into many from public.games t where t.kind = 'board' and btrim(t.name) ~* '^root$';
  if many <> 1 then
    raise exception 'There are % board games called Root here, not one: nothing was changed.', many;
  end if;
  select * into g from public.games t where t.kind = 'board' and btrim(t.name) ~* '^root$' for update;
  roles := coalesce(g.roles, '{}');
  boxes := (select coalesce(jsonb_agg(b order by i), '[]') from jsonb_array_elements(g.boxes) with ordinality s(b, i)
            where b ->> 'name' !~* '^(the )?clockwork'
               or exists (select 1 from public.copies c where c.game_id = g.id and b ->> 'name' = any (c.expansions))
               or exists (select 1 from public.plays p where p.game_id = g.id and b ->> 'name' = any (p.expansions)));
  select coalesce(array_agg(c ->> 'label' order by i), '{}'), coalesce(jsonb_object_agg(c ->> 'label', c -> 'options'), '{}')
    into labels, setup from jsonb_array_elements(coalesce(g.setup, '[]')) with ordinality s(c, i) where not c ?| '{apart,needs,from}';
  restrictions := (select coalesce(jsonb_agg(c order by i), '[]') from jsonb_array_elements(coalesce(g.setup, '[]')) with ordinality s(c, i) where c ?| '{apart,needs,from}');

  for e in select value from jsonb_array_elements(all_of) loop
    box := null;
    if not e ? 'base' then
      select b into box from jsonb_array_elements(boxes) b where b ->> 'name' ~* (e ->> 'is') limit 1;
      box := coalesce(box, jsonb_build_object('id', 'xroot' || substr(md5(e ->> 'name'), 1, 8), 'name', e ->> 'name'));
      if e ? 'type' and not box ? 'type' then box := box || jsonb_build_object('type', e -> 'type'); end if;
      if e ? 'players' and not box ? 'players' then box := box || jsonb_build_object('players', e -> 'players'); end if;
      if e ? 'first' then first := box ->> 'id'; end if;
      if box ->> 'name' = e ->> 'was' then
        was := e ->> 'was';
        box := box || jsonb_build_object('name', e -> 'name');
      end if;
    end if;

    -- Its factions: on Root's list, and in its box unless they come with another one already.
    select coalesce(array_agg(r), '{}') into taken
    from jsonb_array_elements(boxes) b, jsonb_array_elements_text(coalesce(b -> 'roles', '[]')) r where b ->> 'id' is distinct from box ->> 'id';
    mine := array(select jsonb_array_elements_text(coalesce(box -> 'roles', '[]')));
    for x in select value from jsonb_array_elements(coalesce(e -> 'roles', '[]')) loop
      name := pg_temp.known(roles, x ->> 1);
      if name is null then
        name := x ->> 0;
        roles := roles || name;
      end if;
      if not name = any (taken || mine) then mine := mine || name; end if;
    end loop;
    if box is not null and cardinality(mine) > 0 then box := box || jsonb_build_object('roles', mine); end if;

    -- Its maps, deck, landmarks, hirelings, characters and captains: the same.
    for k in select jsonb_object_keys(coalesce(e -> 'setup', '{}')) order by 1 desc loop
      label := pg_temp.known(labels, '^' || rtrim(k, 's') || 's?$');
      if label is null then
        label := k;
        labels := labels || label;
        setup := setup || jsonb_build_object(label, '[]'::jsonb);
      end if;
      if k = 'Hirelings' then   -- not on another one
        mine := array(select o from jsonb_array_elements_text(setup -> label) o, jsonb_array_elements(e -> 'setup' -> k) h where o ~* (h ->> 1));
        boxes := (select coalesce(jsonb_agg(case when b ->> 'id' = box ->> 'id' then b else pg_temp.without(b, label, mine) end order by i), '[]')
                  from jsonb_array_elements(boxes) with ordinality s(b, i));
      end if;
      select coalesce(array_agg(o), '{}') into taken
      from jsonb_array_elements(boxes) b, jsonb_array_elements_text(coalesce(b -> 'setup' -> label, '[]')) o where b ->> 'id' is distinct from box ->> 'id';
      mine := array(select jsonb_array_elements_text(coalesce(box -> 'setup' -> label, '[]')));
      for x in select value from jsonb_array_elements(e -> 'setup' -> k) loop
        name := pg_temp.known(array(select jsonb_array_elements_text(setup -> label)), x ->> 1);
        if name is null then
          name := x ->> 0;
          setup := jsonb_set(setup, array[label], (setup -> label) || to_jsonb(name));
        end if;
        if not name = any (taken || mine) then mine := mine || name; end if;
      end loop;
      if box is not null and cardinality(mine) > 0 then
        box := box || jsonb_build_object('setup', coalesce(box -> 'setup', '{}') || jsonb_build_object(label, mine));
      end if;
    end loop;

    if box is not null then
      if exists (select 1 from jsonb_array_elements(boxes) b where b ->> 'id' = box ->> 'id') then
        boxes := (select jsonb_agg(case when b ->> 'id' = box ->> 'id' then box else b end order by i) from jsonb_array_elements(boxes) with ordinality s(b, i));
      else
        boxes := boxes || box;
      end if;
    end if;
  end loop;

  -- The other ways to win, by the names things have here. One that's there keeps what it has. (from: how many players; who: how it goes
  -- with the Vagabond. With dominance you have no points; in a coalition your place is the other player's.)
  ways := '[{"label": "Dominance", "options": ["Mouse", "Rabbit", "Fox", "Bird", "Frog"], "win": {}, "from": 3, "who": "apart"},
            {"label": "Coalition", "options": [], "win": {"shares": true}, "from": 4, "who": "needs"}]';
  for way in select value from jsonb_array_elements(ways) loop
    label := pg_temp.known(labels, way ->> 'label');
    if label is null then
      label := way ->> 'label';
      labels := labels || label;
      setup := setup || jsonb_build_object(label, '[]'::jsonb);
    end if;
    setup := jsonb_set(setup, array[label], (setup -> label) || (select coalesce(jsonb_agg(o order by i), '[]')
      from jsonb_array_elements_text(way -> 'options') with ordinality x(o, i)
      where pg_temp.known(array(select jsonb_array_elements_text(setup -> label)), o) is null));
    wins := wins || jsonb_build_object(label, way -> 'win');
    -- The frogs' card: in Homeland's box, unless it comes with another one already.
    name := case when way ->> 'label' = 'Dominance' then pg_temp.known(array(select jsonb_array_elements_text(setup -> label)), '^frogs?$') end;
    if name is not null and not exists (select 1 from jsonb_array_elements(boxes) b where b -> 'setup' -> label ? name) then
      boxes := (select jsonb_agg(case when b ->> 'name' ~* '^(the )?homelands?( expansion)?$'
                                      then b || jsonb_build_object('setup', coalesce(b -> 'setup', '{}') || jsonb_build_object(label, coalesce(b -> 'setup' -> label, '[]') || to_jsonb(name)))
                                      else b end order by i)
                from jsonb_array_elements(boxes) with ordinality s(b, i));
    end if;
    -- From how many players (what it said itself before counts), and dominance takes your points.
    if not exists (select 1 from jsonb_array_elements(restrictions) c where c ? 'from' and c -> 'options' = jsonb_build_array(label)) then
      restrictions := restrictions || jsonb_build_object('label', 'From', 'options', jsonb_build_array(label), 'of', jsonb_build_array(label), 'from',
        coalesce((select c -> 'win' -> 'players' from jsonb_array_elements(coalesce(g.setup, '[]')) c where c ->> 'label' = label limit 1), way -> 'from'));
    end if;
    mine := array[label, 'Most points'];
    if not way -> 'win' ? 'shares' and not exists (select 1 from jsonb_array_elements(restrictions) c where c ? 'apart' and c -> 'options' @> to_jsonb(mine)) then
      restrictions := restrictions || jsonb_build_object('label', 'Not together', 'options', mine, 'apart', true, 'of', mine);
    end if;
    -- Who can go for it: everyone but the Vagabond, or just them.
    k := way ->> 'who';
    mine := array[label, pg_temp.known(roles, vagabond)];
    if not exists (select 1 from jsonb_array_elements(restrictions) c where c ? k and c -> 'options' @> to_jsonb(mine)) then
      restrictions := restrictions || jsonb_build_object('label', case k when 'apart' then 'Not together' else 'Requires' end, 'options', mine, k, true, 'of', jsonb_build_array(label, ''));
    end if;
    -- And the frogs' card requires the frogs.
    mine := array[name, pg_temp.known(roles, 'diaspora')];
    if name is not null and not exists (select 1 from jsonb_array_elements(restrictions) c where c ? 'needs' and c -> 'options' = to_jsonb(mine)) then
      restrictions := restrictions || jsonb_build_object('label', 'Requires', 'options', mine, 'needs', true, 'of', jsonb_build_array(label, ''));
    end if;
  end loop;

  -- What can't be in the same game: two factions, and a hireling ("of": which choice it's from) and its own.
  mine := array[pg_temp.known(roles, vagabond), pg_temp.known(roles, 'knaves')];
  if not exists (select 1 from jsonb_array_elements(restrictions) c where c ? 'apart' and c -> 'options' @> to_jsonb(mine)) then
    restrictions := restrictions || jsonb_build_object('label', 'Not together', 'options', mine, 'apart', true);
  end if;
  label := pg_temp.known(labels, '^hirelings?$');
  for x in select h from jsonb_array_elements(all_of) with ordinality a(e, i), jsonb_array_elements(a.e -> 'setup' -> 'Hirelings') with ordinality b(h, j) order by i, j loop
    for k in select value from jsonb_array_elements_text(x) with ordinality o(value, i) where i > 2 order by i loop
      mine := array[pg_temp.known(array(select jsonb_array_elements_text(setup -> label)), x ->> 1), pg_temp.known(roles, k)];
      if not exists (select 1 from jsonb_array_elements(restrictions) c where c ? 'apart' and c -> 'options' @> to_jsonb(mine)) then
        restrictions := restrictions || jsonb_build_object('label', 'Not together', 'options', mine, 'apart', true, 'of', jsonb_build_array(label, ''));
      end if;
    end loop;
  end loop;

  -- Each type together: the main ones first, then as listed above, then any other; the box for the hirelings before the other ones.
  boxes := (select jsonb_agg(b order by coalesce(array_position(types, lower(coalesce(b ->> 'type', ''))), 99), lower(b ->> 'type'), b ->> 'id' <> first, i)
            from jsonb_array_elements(boxes) with ordinality s(b, i));
  update public.games t
  set boxes = root.boxes, roles = root.roles, setup = root.setup, role_label = coalesce(t.role_label, 'Faction'), scores_points = true
  from (select boxes, roles,
               (select jsonb_agg(coalesce((select jsonb_build_object('for', pg_temp.known(roles, p ->> 0), 'pick', p -> 1)
                                           from (select one_picks -> rtrim(lower(l), 's') as p) who where p is not null), '{}')
                                 || coalesce((select c from jsonb_array_elements(g.setup) c where c ->> 'label' = l limit 1), '{}')
                                 || jsonb_build_object('label', l, 'options', setup -> l)
                                 || case when l ~* several then '{"several": true}' else '{}' end::jsonb
                                 || case when wins ? l then jsonb_build_object('win', (wins -> l) || coalesce(
                                      (select (c -> 'win') - '{keeps,only,for,not,players,noPoints}'::text[] from jsonb_array_elements(g.setup) c where c ->> 'label' = l limit 1), '{}')) else '{}' end
                                 order by i) from unnest(labels) with ordinality s(l, i)) || restrictions as setup) root
  where t.id = g.id and (t.boxes, t.roles, t.setup, t.scores_points) is distinct from (root.boxes, root.roles, root.setup, true);
  if was is not null then   -- in the recorded games too (people's boxes follow by themselves)
    update public.plays p
    set expansions = array_replace(p.expansions, was, (select b ->> 'name' from jsonb_array_elements(boxes) b where b ->> 'id' = first))
    where p.game_id = g.id and was = any (p.expansions);
  end if;
end $$;

commit;

select coalesce(b ->> 'type', 'Main') as type, b ->> 'name' as expansion,
       concat_ws(', ', (select string_agg(r, ', ') from jsonb_array_elements_text(b -> 'roles') r),
                 (select string_agg(s.key || ': ' || o, ', ') from jsonb_each(b -> 'setup') s, jsonb_array_elements_text(s.value) o),
                 'up to ' || (b ->> 'players') || ' players') as adds
from public.games g, jsonb_array_elements(g.boxes) with ordinality x(b, i)
where g.kind = 'board' and btrim(g.name) ~* '^root$'
order by i;
