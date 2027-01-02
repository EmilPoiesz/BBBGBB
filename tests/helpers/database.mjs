// A real Postgres (PGlite, running inside Node) with every migration in supabase/migrations, a stand-in for what
// Supabase provides (the anon / authenticated / service_role roles, auth.users and auth.uid()), and test data
// imported with tools/import-sql.mjs. Queries can run as a visitor, as a signed-in login, or as the service role,
// so the row-level security rules are tested for real.
import { PGlite } from '@electric-sql/pglite';
import { mkdtempSync, readFileSync, readdirSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { kept } from './cache.mjs';

export const REPO = fileURLToPath(new URL('../..', import.meta.url));
export const FIXTURE = join(REPO, 'tests/fixtures/sample.json');
export const MIGRATIONS = readdirSync(join(REPO, 'supabase/migrations')).filter((f) => f.endsWith('.sql')).sort();
export const TABLE_NAMES = ['people', 'groups', 'memberships', 'tournaments', 'roster', 'games', 'copies', 'copy_owners',
  'scenario_groups', 'plays', 'play_tournaments', 'results'];

const SUPABASE = `
  create role anon nologin;
  create role authenticated nologin;
  create role service_role nologin bypassrls;
  create schema auth;
  create table auth.users (id uuid primary key, email text);
  create function auth.uid() returns uuid language sql stable as $$
    select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid $$;
  grant usage on schema auth to anon, authenticated, service_role;
  create publication supabase_realtime;
`;

/** The SQL tools/import-sql.mjs makes for a data file. */
export function importSql(dataFile = FIXTURE, { group = 'BBBGBB', admins = ['Ada'] } = {}) {
  const out = join(mkdtempSync(join(tmpdir(), 'bbbgbb-')), 'import.sql');
  execFileSync(process.execPath, [join(REPO, 'tools/import-sql.mjs'), dataFile, out, '--group', group, ...admins.flatMap((a) => ['--admin', a])]);
  return readFileSync(out, 'utf8');
}

/**
 * A database with the schema and (unless data is null) the test data. The first one of each kind is built from the
 * migrations and the import, then kept as a snapshot: every later one is a copy of it (several times quicker), also in
 * the other files and the next runs, until the SQL, the data or the import changes (see cache.mjs).
 */
const snapshots = new Map();
const IMPORT = ['tools/import-sql.mjs', 'js/dbshape.js', 'js/store.js'];
const read = (path) => readFileSync(path, 'utf8');
export async function createDatabase({ data = FIXTURE, group = 'BBBGBB', admins = ['Ada'], migrations = MIGRATIONS } = {}) {
  const key = JSON.stringify([data, group, admins, migrations]);
  if (!snapshots.has(key)) {
    snapshots.set(
      key,
      (async () => {
        const scripts = migrations.map((file) => read(join(REPO, 'supabase/migrations', file)));
        const from = [SUPABASE, scripts, data && [read(data), group, admins, IMPORT.map((file) => read(join(REPO, file)))], read(join(REPO, 'tests/package.json'))];
        const snapshot = await kept(key, from, async () => {
          const pg = new PGlite();
          await pg.exec(SUPABASE);
          for (const sql of scripts) await pg.exec(sql);
          if (data) await pg.exec(importSql(data, { group, admins }));
          const dump = await pg.dumpDataDir('none');
          await pg.close();
          return dump.arrayBuffer();
        });
        return new Blob([snapshot]);
      })()
    );
  }
  const pg = new PGlite({ loadDataDir: await snapshots.get(key) });
  await pg.waitReady;
  return new Database(pg);
}

class Database {
  constructor(pg) {
    this.pg = pg;
    this.queue = Promise.resolve();
  }
  /** One query at a time (PGlite has one connection); a failure doesn't block the next. */
  serial(fn) {
    const run = this.queue.then(fn);
    this.queue = run.catch(() => {});
    return run;
  }
  /** As the database owner (like the Supabase SQL Editor): the rules don't apply. */
  query(sql, params) {
    return this.serial(async () => {
      await this.pg.query(`select set_config('request.jwt.claim.sub', '', false)`); // no login, like the SQL Editor
      return this.pg.query(sql, params);
    });
  }
  exec(sql) {
    return this.serial(async () => {
      await this.pg.query(`select set_config('request.jwt.claim.sub', '', false)`);
      try {
        return await this.pg.exec(sql);
      } catch (err) {
        await this.pg.exec('rollback').catch(() => {}); // a failed script leaves its transaction open; the SQL Editor wouldn't
        throw err;
      }
    });
  }
  /** As someone: null = a visitor, 'service' = the backup's secret key, otherwise a login's id. Throws if refused. */
  as(who, sql, params = []) {
    return this.serial(async () => {
      await this.pg.exec('reset role');
      await this.pg.query(`select set_config('request.jwt.claim.sub', $1, false)`, [who && who !== 'service' ? who : '']);
      await this.pg.exec(`set role ${who === 'service' ? 'service_role' : who ? 'authenticated' : 'anon'}`);
      try {
        return await this.pg.query(sql, params);
      } catch (err) {
        if (err.detail) err.message = `${err.message} — ${err.detail}`; // the reason a rule or function gives
        throw err;
      } finally {
        await this.pg.exec('reset role');
      }
    });
  }
  /** The first column of the first row, as someone. */
  async value(who, sql, params) {
    const r = await this.as(who, sql, params);
    return r.rows[0] ? Object.values(r.rows[0])[0] : undefined;
  }
  /** A new login (auth.users row); returns its id. */
  async login(email = `${randomUUID().slice(0, 8)}@example.test`) {
    const id = randomUUID();
    await this.query('insert into auth.users (id, email) values ($1, $2)', [id, email]);
    return id;
  }
  /** Link a login to a player, the way an admin would in the SQL Editor. */
  async link(login, playerName) {
    await this.query('update public.people set account_id = $1 where name = $2', [login, playerName]);
  }
  /** Player name → id. */
  async ids() {
    return Object.fromEntries((await this.query('select name, id from public.people')).rows.map((r) => [r.name, r.id]));
  }
  /** The expansions someone has for a game are these (names, each a copy of their own). One that isn't on the game's list goes on it. */
  async giveBoxes(person, game, names) {
    await this.query(`delete from public.copies c using public.copy_owners o where o.copy_id = c.id and o.person_id = $1 and c.game_id = $2 and c.box is not null`, [person, game]);
    for (const name of names) {
      const find = async () => (await this.query(`select b ->> 'id' as id from public.games g, jsonb_array_elements(g.boxes) b where g.id = $1 and b ->> 'name' = $2`, [game, name])).rows[0]?.id;
      if (!(await find())) await this.query(`update public.games set boxes = boxes || jsonb_build_array(jsonb_build_object('id', 'x' || substr(md5($2), 1, 8), 'name', $2::text)) where id = $1`, [game, name]);
      const id = `cp-${randomUUID().slice(0, 8)}`;
      await this.query('insert into public.copies (id, game_id, box) values ($1, $2, $3)', [id, game, await find()]);
      await this.query('insert into public.copy_owners (copy_id, person_id) values ($1, $2)', [id, person]);
    }
  }
  /** The expansions someone has for a game, by name, as they're listed on it. */
  async boxesOf(person, game) {
    const { rows } = await this.query(
      `select b.v ->> 'name' as name from public.games g, jsonb_array_elements(g.boxes) with ordinality b(v, i)
       where g.id = $2 and exists (select 1 from public.copies c join public.copy_owners o on o.copy_id = c.id where c.game_id = g.id and c.box = b.v ->> 'id' and o.person_id = $1) order by b.i`,
      [person, game]
    );
    return rows.map((r) => r.name);
  }
  /** What load_all returns for someone. */
  async loadAll(who) {
    return this.value(who, 'select public.load_all()');
  }
  /** Save a list of changes as someone, like the site does. */
  applyChanges(who, ops, summary = 'test', group = 'grp-bbbgbb') {
    return this.as(who, 'select public.apply_changes($1::jsonb, $2, $3)', [JSON.stringify(ops), summary, group]);
  }
  /** Every table's rows as JSON, the way Supabase's API returns them. */
  async rows(tables = TABLE_NAMES) {
    const out = {};
    for (const t of tables) out[t] = (await this.query(`select coalesce(json_agg(x), '[]'::json) as j from public.${t} x`)).rows[0].j;
    return out;
  }
}

/** Object keys sorted, to compare documents regardless of key order. */
export const sortKeys = (v) =>
  Array.isArray(v) ? v.map(sortKeys) : v && typeof v === 'object' ? Object.fromEntries(Object.keys(v).sort().map((k) => [k, sortKeys(v[k])])) : v;
