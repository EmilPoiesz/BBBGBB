#!/usr/bin/env node
// Turns a full backup (decrypted with: BACKUP_PASSPHRASE=… node tools/backup.mjs --decrypt <file> backup.json) into SQL
// that puts every table back as it was, to paste into the Supabase SQL Editor. See docs/ARCHITECTURE.md.
//
//   node tools/restore-sql.mjs backup.json restore.sql [--no-logins]
//
// It replaces everything in the database. --no-logins unlinks players from logins, for restoring into another
// project (whose logins are different), e.g. a copy of the real data in the test project.
import { readFileSync, writeFileSync } from 'node:fs';
import { ALL_TABLES } from './backup.mjs';

/** SQL that empties every table and fills it from the backup's rows. */
export function restoreSql(rows, { noLogins = false } = {}) {
  const tag = `bbbgbb_${Math.random().toString(36).slice(2, 10)}`; // dollar quotes that can't appear in the data
  const people = noLogins ? rows.people.map((p) => ({ ...p, account_id: null })) : rows.people;
  const data = { ...rows, people };
  const fill = (table) => {
    const list = data[table] ?? [];
    if (!list.length) return `-- ${table}: none`;
    const identity = table === 'changes' || table === 'requests' ? ' overriding system value' : ''; // ids the database hands out
    return `insert into public.${table}${identity} select * from jsonb_populate_recordset(null::public.${table}, $${tag}$${JSON.stringify(list)}$${tag}$::jsonb);`;
  };
  return `-- BBBGBB: restore a full backup. Replaces everything in the database.${noLogins ? '\n-- Players are unlinked from logins (--no-logins).' : ''}
begin;
${[...ALL_TABLES].reverse().map((t) => `delete from public.${t};`).join('\n')}

-- Parents before children; inserting doesn't touch versions or times, so every row goes back exactly as it was.
${ALL_TABLES.map(fill).join('\n')}

select setval(pg_get_serial_sequence('public.changes', 'id'), coalesce((select max(id) from public.changes), 0) + 1, false);
select setval(pg_get_serial_sequence('public.requests', 'id'), coalesce((select max(id) from public.requests), 0) + 1, false);
commit;

select (select count(*) from public.people) as players, (select count(*) from public.plays) as recorded_games,
       (select count(*) from public.copies) as copies, (select count(*) from public.changes) as changes;
`;
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const args = process.argv.slice(2);
  const noLogins = args.includes('--no-logins');
  const [input, output] = args.filter((a) => !a.startsWith('--'));
  if (!input || !output) {
    console.error('Usage: node tools/restore-sql.mjs backup.json restore.sql [--no-logins]');
    process.exit(1);
  }
  const backup = JSON.parse(readFileSync(input, 'utf8'));
  writeFileSync(output, restoreSql(backup.rows, { noLogins }));
  console.log(`Wrote ${output} from the backup made ${backup.made}.`);
}
