#!/usr/bin/env node
// Turns a data file (data/bbbgbb.json) into SQL that loads it into the Supabase database, to paste into the
// SQL Editor. Run the schema (supabase/migrations) first. See docs/ARCHITECTURE.md.
//
//   node tools/import-sql.mjs <data.json> <out.sql> --group "BBBGBB" --admin "Emil"
//
// Everything goes into one group; the --admin players become its admins. The SQL replaces what's in the
// database, but refuses to run once the new site is in use (a game recorded there, or a player claimed),
// so it can never overwrite real data entered on the new site.
import { readFileSync, writeFileSync } from 'node:fs';
import { normalize } from '../js/store.js';
import { TABLES, personalToCopies, rowsFromDocument, sqlLiteral } from '../js/dbshape.js';

const args = process.argv.slice(2);
const flag = (name, fallback) => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 ? args.splice(i, 2)[1] : fallback;
};
const groupName = flag('group', 'BBBGBB');
const adminNames = [];
for (let name; (name = flag('admin')); ) adminNames.push(name);
const [input, output] = args;
if (!input || !output) {
  console.error('Usage: node tools/import-sql.mjs <data.json> <out.sql> [--group "BBBGBB"] [--admin "Emil"]…');
  process.exit(1);
}

const doc = personalToCopies(normalize(JSON.parse(readFileSync(input, 'utf8')))); // notes, expansions, colours: each copy's own
const adminIds = adminNames.map((name) => {
  const p = doc.players.find((x) => x.name.toLowerCase() === name.toLowerCase());
  if (!p) {
    console.error(`No player called ${name} in ${input}.`);
    process.exit(1);
  }
  return p.id;
});
const groupId = `grp-${groupName.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'group'}`;
const { rows, warnings } = rowsFromDocument(doc, { groupId, groupName, adminIds });

const tables = Object.keys(TABLES);
const insert = (table) => {
  const list = rows[table];
  if (!list.length) return `-- ${table}: none`;
  const columns = Object.keys(TABLES[table]);
  const values = list.map((row) => `  (${columns.map((c) => sqlLiteral(row[c], TABLES[table][c])).join(', ')})`);
  return `insert into public.${table} (${columns.join(', ')}) values\n${values.join(',\n')};`;
};

const sql = `-- BBBGBB: load ${input} into the database (${new Date().toISOString().slice(0, 10)}).
-- Made by tools/import-sql.mjs. Paste into the Supabase SQL Editor and run, after the schema.
-- Group "${groupName}", admins: ${adminNames.join(', ') || 'none'}.
-- ${doc.players.length} players, ${doc.tournaments.length} tournaments, ${doc.library.length} games in the library, ${doc.games.length} recorded games.

begin;

-- Stop if the new site is already in use, so its data is never overwritten.
do $$
begin
  if exists (select 1 from public.plays where recorded_by is not null)
     or exists (select 1 from public.people where account_id is not null) then
    raise exception 'This database already has data from the new site (a game recorded there, or a claimed player). The import would overwrite it, so it stopped. Nothing was changed.';
  end if;
end $$;

-- Replace whatever an earlier import left.
${[...tables].reverse().map((t) => `delete from public.${t};`).join('\n')}

${tables.map(insert).join('\n\n')}

commit;

-- Check: these counts should match the numbers at the top.
select (select count(*) from public.people) as players,
       (select count(*) from public.tournaments) as tournaments,
       (select count(*) from public.games) as games,
       (select count(*) from public.plays) as recorded_games;
`;

writeFileSync(output, sql);
console.log(`Wrote ${output}: ${tables.map((t) => `${rows[t].length} ${t}`).join(', ')}.`);
for (const w of warnings) console.log(`  note: ${w}`);
