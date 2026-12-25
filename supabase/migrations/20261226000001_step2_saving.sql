-- BBBGBB database, step 2: load everything in one request, and save a set of changes in one go,
-- with a change log. See docs/ARCHITECTURE.md. Run once per project, after step 1.

-- ============================================================================================
-- Rows saved together (one recorded game and its results, say) get creation times microseconds apart,
-- so lists come back in the order they were saved.
-- ============================================================================================

alter table public.people alter column created_at set default clock_timestamp();
alter table public.groups alter column created_at set default clock_timestamp();
alter table public.memberships alter column created_at set default clock_timestamp();
alter table public.tournaments alter column created_at set default clock_timestamp();
alter table public.roster alter column created_at set default clock_timestamp();
alter table public.games alter column created_at set default clock_timestamp();
alter table public.copies alter column created_at set default clock_timestamp();
alter table public.copy_owners alter column created_at set default clock_timestamp();
alter table public.scenario_groups alter column created_at set default clock_timestamp();
alter table public.plays alter column created_at set default clock_timestamp();
alter table public.play_tournaments alter column created_at set default clock_timestamp();
alter table public.results alter column created_at set default clock_timestamp();

-- ============================================================================================
-- The change log: who changed what, when, with the rows before and after (for "edited by …" and undo).
-- ============================================================================================

create table public.changes (
  id          bigint generated always as identity primary key,
  at          timestamptz not null default now(),
  account_id  uuid default auth.uid(),
  group_id    text references public.groups (id) on delete set null,
  summary     text not null,                -- e.g. "Record Azul on 2026-12-26 for Jul 2026: Ida wins"
  ops         jsonb not null                -- each change: table, key, and the row before and/or after
);
create index on public.changes (group_id, at);

alter table public.changes enable row level security;
create policy "changes: read" on public.changes for select to authenticated using (app_private.is_member(group_id));
create policy "changes: add" on public.changes for insert to authenticated with check (account_id = auth.uid());
revoke all on public.changes from anon, authenticated;
grant select, insert on public.changes to authenticated;

-- ============================================================================================
-- Loading: everything the caller may see, in one request. Runs as the caller, so the rules apply.
-- Login ids stay in the database: people only say whether they're claimed, and recorded games say
-- which player recorded them.
-- ============================================================================================

create function public.load_all() returns jsonb
language sql stable security invoker set search_path = '' as $$
  select jsonb_build_object(
    'people', (select coalesce(jsonb_agg(jsonb_build_object(
        'id', x.id, 'name', x.name, 'color', x.color, 'created_at', x.created_at, 'claimed', x.account_id is not null)), '[]'::jsonb)
      from public.people x),
    'groups', (select coalesce(jsonb_agg(to_jsonb(x) - 'created_by'), '[]'::jsonb) from public.groups x),
    'memberships', (select coalesce(jsonb_agg(to_jsonb(x)), '[]'::jsonb) from public.memberships x),
    'tournaments', (select coalesce(jsonb_agg(to_jsonb(x)), '[]'::jsonb) from public.tournaments x),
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
    'me', jsonb_build_object(
      'signed_in', auth.uid() is not null,
      'person', (select p.id from public.people p where p.account_id = auth.uid() limit 1))
  )
$$;
grant execute on function public.load_all() to anon, authenticated;

-- ============================================================================================
-- Saving: apply a list of changes all together, or none of them. Runs as the caller, so every
-- rule applies to every row. Each change is
--   { "table": "plays", "op": "insert" | "update" | "delete", "key": {…}, "row": {…}, "version": 3 }
-- "version" (games and recorded games) means: only if nobody has changed it since. If someone has,
-- nothing is saved and the error says BBBGBB_CONFLICT; a change the rules don't allow says BBBGBB_DENIED.
-- { "op": "check" } only checks a version: sent for a recorded game when just its results or tournaments
-- change. Any change to those also counts as a change to the recorded game, so its version goes up.
-- ============================================================================================

create function public.apply_changes(p_ops jsonb, p_summary text, p_group text default null) returns void
language plpgsql volatile security invoker set search_path = '' as $$
declare
  op      jsonb;
  tbl     text;
  kind    text;
  keys    jsonb;
  vals    jsonb;
  cols    text;
  cond    text;
  before  jsonb;
  n       int;
  logged  jsonb := '[]'::jsonb;
  touched text[] := '{}';   -- recorded games whose results or tournaments changed
  counted text[] := '{}';   -- recorded games added or changed directly by this save (their version is already new)
begin
  if auth.uid() is null then
    raise exception 'BBBGBB_DENIED' using detail = 'Sign in to make changes.';
  end if;
  for op in select value from jsonb_array_elements(p_ops) loop
    tbl := op ->> 'table';
    kind := op ->> 'op';
    keys := op -> 'key';
    vals := coalesce(op -> 'row', '{}'::jsonb);
    if tbl is null or tbl not in ('people', 'groups', 'memberships', 'tournaments', 'roster', 'games', 'copies',
                                  'copy_owners', 'scenario_groups', 'plays', 'play_tournaments', 'results') then
      raise exception 'Unknown table %', tbl;
    end if;
    if keys is null or keys = '{}'::jsonb then
      raise exception 'A change to % needs its key', tbl;
    end if;
    -- "t.id = r.id", or "t.play_id = r.play_id and t.person_id = r.person_id"
    select string_agg(format('t.%1$I = r.%1$I', k), ' and ') into cond from jsonb_object_keys(keys) k;
    execute format('select to_jsonb(t) from public.%1$I t, jsonb_populate_record(null::public.%1$I, $1) r where %2$s', tbl, cond)
      into before using keys;

    if tbl in ('results', 'play_tournaments') then
      touched := touched || (keys ->> 'play_id');
    end if;

    if kind = 'check' then
      if before is null then
        raise exception 'BBBGBB_DENIED' using detail = format('%s %s is gone', tbl, keys);
      end if;
      if (before ->> 'version')::int <> (op ->> 'version')::int then
        raise exception 'BBBGBB_CONFLICT' using detail = format('%s %s was changed by someone else', tbl, keys);
      end if;

    elsif kind = 'insert' then
      if tbl = 'plays' then
        counted := counted || (keys ->> 'id');
      end if;
      vals := keys || vals;
      select string_agg(format('%I', k), ', ') into cols from jsonb_object_keys(vals) k;
      execute format('insert into public.%1$I (%2$s) select %2$s from jsonb_populate_record(null::public.%1$I, $1)', tbl, cols)
        using vals;
      logged := logged || jsonb_build_array(jsonb_build_object('table', tbl, 'op', kind, 'key', keys, 'after', vals));

    elsif kind = 'update' then
      if vals = '{}'::jsonb then continue; end if;
      if tbl = 'plays' then
        counted := counted || (keys ->> 'id');
      end if;
      select string_agg(format('%1$I = r.%1$I', k), ', ') into cols from jsonb_object_keys(vals) k;
      execute format('update public.%1$I t set %2$s from jsonb_populate_record(null::public.%1$I, $1) r where %3$s%4$s',
        tbl, cols, cond, case when op ? 'version' then format(' and t.version = %s', (op ->> 'version')::int) else '' end)
        using keys || vals;
      get diagnostics n = row_count;
      if n = 0 then
        if before is not null and op ? 'version' and (before ->> 'version')::int <> (op ->> 'version')::int then
          raise exception 'BBBGBB_CONFLICT' using detail = format('%s %s was changed by someone else', tbl, keys);
        end if;
        raise exception 'BBBGBB_DENIED' using detail = format('%s %s', tbl, keys);
      end if;
      logged := logged || jsonb_build_array(jsonb_build_object('table', tbl, 'op', kind, 'key', keys, 'before', before, 'after', vals));

    elsif kind = 'delete' then
      execute format('delete from public.%1$I t using jsonb_populate_record(null::public.%1$I, $1) r where %2$s', tbl, cond)
        using keys;
      get diagnostics n = row_count;
      -- Already gone (deleted along with its parent, or by someone else) is fine; still there means not allowed.
      if n = 0 and before is not null then
        raise exception 'BBBGBB_DENIED' using detail = format('%s %s', tbl, keys);
      end if;
      if before is not null then
        logged := logged || jsonb_build_array(jsonb_build_object('table', tbl, 'op', kind, 'key', keys, 'before', before));
      end if;

    else
      raise exception 'Unknown change %', kind;
    end if;
  end loop;

  -- Results or tournaments changed: the recorded game itself counts as changed (its version goes up).
  update public.plays set updated_at = now() where id = any (touched) and not (id = any (counted));

  if jsonb_array_length(logged) > 0 then
    insert into public.changes (group_id, summary, ops) values (p_group, coalesce(p_summary, ''), logged);
  end if;
end $$;
-- Functions start out callable by everyone; saving is only for signed-in users.
revoke execute on function public.apply_changes(jsonb, text, text) from public, anon;
grant execute on function public.apply_changes(jsonb, text, text) to authenticated;
