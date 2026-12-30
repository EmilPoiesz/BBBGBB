-- Expansions: what type each one is.
--
-- An expansion in games.boxes may say its "type": "Decks", "Hirelings", whatever a game's players call it (up to 30
-- letters). Without one it's a main expansion. The site shows them under those headings. Giving one a type fills in
-- what's missing; changing it takes a vote, like the rest (app_private.only_adds, as it was).
--
-- See docs/ARCHITECTURE.md ("Expansions"). Run once per project, after the earlier migrations, and before the site that
-- goes with it. Nothing that's there changes.

begin;

-- As before (20261231000021_expansion_boxes.sql), knowing "type".
create or replace function app_private.boxes_ok(v jsonb) returns boolean
language plpgsql immutable set search_path = '' as $$
declare
  b     jsonb;
  ids   text[] := '{}';
  names text[] := '{}';
begin
  if v is null or jsonb_typeof(v) <> 'array' or jsonb_array_length(v) > 60 then
    return false;
  end if;
  for b in select x from jsonb_array_elements(v) x loop
    if jsonb_typeof(b) <> 'object' or b - array['id', 'name', 'type', 'image', 'credit', 'roles', 'setup', 'players'] <> '{}'::jsonb
       or jsonb_typeof(b -> 'id') is distinct from 'string' or (b ->> 'id') !~ '^[A-Za-z0-9-]{1,40}$'
       or jsonb_typeof(b -> 'name') is distinct from 'string' or length(btrim(b ->> 'name')) not between 1 and 60
       or (b ->> 'id') = any (ids) or lower(btrim(b ->> 'name')) = any (names) then
      return false;
    end if;
    ids := ids || (b ->> 'id');
    names := names || lower(btrim(b ->> 'name'));
    if (b ? 'type' and (jsonb_typeof(b -> 'type') <> 'string' or length(btrim(b ->> 'type')) not between 1 and 30))
       or (b ? 'image' and (jsonb_typeof(b -> 'image') <> 'string' or (b ->> 'image') !~ '^(data:image/|https?://)'))
       or (b ? 'credit' and jsonb_typeof(b -> 'credit') <> 'string')
       or (b ? 'players' and (jsonb_typeof(b -> 'players') <> 'number' or (b ->> 'players')::numeric not between 1 and 30))
       or (b ? 'roles' and not app_private.names_ok(b -> 'roles')) then
      return false;
    end if;
    if b ? 'setup' then
      if jsonb_typeof(b -> 'setup') <> 'object' then
        return false;
      end if;
      if exists (select 1 from jsonb_each(b -> 'setup') s where not app_private.names_ok(s.value)) then
        return false;
      end if;
    end if;
  end loop;
  return true;
end $$;

commit;
