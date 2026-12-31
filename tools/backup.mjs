#!/usr/bin/env node
// Backs up the shared database into the repo. Run every night by .github/workflows/backup.yml. See docs/ARCHITECTURE.md.
//
//   node tools/backup.mjs                          back up (live project)
//   node tools/backup.mjs --decrypt <file> <out>   decrypt a full backup (asks BACKUP_PASSPHRASE from the environment)
//
// Two things, each only when it can:
// 1. data/bbbgbb.json: what visitors see, readable. Uses the public key. Since visitors see nothing (only signed-in
//    players see anything, and only who they play with), it's an empty document; loading it still keeps a free
//    project from pausing. Only once the site runs on the database (SITE_DATA = 'live'): before that, this file was
//    the real data and must not be touched.
// 2. data/backup/bbbgbb-full.json.enc: every table, everything, encrypted with BACKUP_PASSPHRASE (the repo is
//    public). Needs SUPABASE_SECRET_KEY, which can read everything. Rewritten only when the data changed.
import { readFileSync, writeFileSync, mkdirSync, existsSync } from 'node:fs';
import { createCipheriv, createDecipheriv, createHash, randomBytes, scryptSync } from 'node:crypto';
import { SUPABASE, SITE_DATA } from '../js/config.js';
import { TABLES, KEYS, documentFromRows } from '../js/dbshape.js';
import { serialize } from '../js/store.js';

const FULL = 'data/backup/bbbgbb-full.json.enc';
const FULL_HASH = 'data/backup/bbbgbb-full.sha256';
const MIRROR = 'data/bbbgbb.json';
export const ALL_TABLES = [...Object.keys(TABLES), 'copy_pictures', 'changes', 'favorites', 'friendships', 'requests', 'hidden_people', 'game_changes', 'game_change_people'];

/* ---------- Encryption: AES-256-GCM, key from the passphrase with scrypt ---------- */
const MAGIC = 'BBBGBB-BACKUP-1';
export function encrypt(text, passphrase) {
  const salt = randomBytes(16);
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', scryptSync(passphrase, salt, 32), iv);
  const body = Buffer.concat([cipher.update(text, 'utf8'), cipher.final()]);
  return [MAGIC, salt.toString('base64'), iv.toString('base64'), cipher.getAuthTag().toString('base64'), body.toString('base64')].join('\n') + '\n';
}
export function decrypt(file, passphrase) {
  const [magic, salt, iv, tag, body] = file.trim().split('\n');
  if (magic !== MAGIC) throw new Error('Not a BBBGBB backup file.');
  const decipher = createDecipheriv('aes-256-gcm', scryptSync(passphrase, Buffer.from(salt, 'base64'), 32), Buffer.from(iv, 'base64'));
  decipher.setAuthTag(Buffer.from(tag, 'base64'));
  try {
    return Buffer.concat([decipher.update(Buffer.from(body, 'base64')), decipher.final()]).toString('utf8');
  } catch {
    throw new Error('Wrong passphrase, or the file is damaged.');
  }
}

/* ---------- Reading the database ---------- */
async function get(url, key, path) {
  const res = await fetch(`${url}/rest/v1/${path}`, { headers: { apikey: key } }); // the new keys go in apikey only
  if (!res.ok) throw new Error(`${path}: HTTP ${res.status} ${await res.text()}`);
  return res.json();
}
/** Every row of every table, a page at a time, in key order (so unchanged data gives the same file). */
async function readEverything(url, key) {
  const rows = {};
  for (const table of ALL_TABLES) {
    const order = (KEYS[table] ?? ['id']).map((k) => `${k}.asc`).join(',');
    rows[table] = [];
    for (let from = 0; ; from += 1000) {
      const page = await get(url, key, `${table}?select=*&order=${order}&limit=1000&offset=${from}`);
      rows[table].push(...page);
      if (page.length < 1000) break;
    }
  }
  return rows;
}

async function main() {
  const args = process.argv.slice(2);
  if (args[0] === '--decrypt') {
    const [, input, output] = args;
    if (!input || !output || !process.env.BACKUP_PASSPHRASE) throw new Error('Usage: BACKUP_PASSPHRASE=… node tools/backup.mjs --decrypt <file> <out.json>');
    writeFileSync(output, decrypt(readFileSync(input, 'utf8'), process.env.BACKUP_PASSPHRASE));
    console.log(`Decrypted ${input} → ${output}`);
    return;
  }

  const { url, key: publicKey } = SUPABASE.live;

  // 1. The readable copy of what visitors see. (Loaded every night anyway: the visit keeps a free project from pausing.)
  const res = await fetch(`${url}/rest/v1/rpc/load_all`, { method: 'POST', headers: { apikey: publicKey, 'Content-Type': 'application/json' }, body: '{}' });
  if (!res.ok) {
    const why = `load_all: HTTP ${res.status} ${await res.text()}`;
    if (SITE_DATA === 'live') throw new Error(why);
    console.log(`Note: the database isn't ready for the site yet (${why}).`); // fine before the switch
  } else {
    console.log(`The database answers: ${(await res.clone().json()).plays.length} recorded games visible to visitors.`);
  }
  if (SITE_DATA === 'live') {
    const visible = await res.json();
    writeFileSync(MIRROR, serialize(documentFromRows(visible)));
    console.log(`Wrote ${MIRROR} (what visitors see).`);
  } else {
    console.log(`Skipped ${MIRROR}: the site still keeps its data there (SITE_DATA = '${SITE_DATA}').`);
  }

  // 2. The full, encrypted backup.
  const secret = process.env.SUPABASE_SECRET_KEY;
  const passphrase = process.env.BACKUP_PASSPHRASE;
  if (!secret || !passphrase) {
    console.log('Skipped the full backup: SUPABASE_SECRET_KEY and BACKUP_PASSPHRASE are needed (GitHub → Settings → Secrets).');
    return;
  }
  const text = JSON.stringify({ made: new Date().toISOString(), project: url, rows: await readEverything(url, secret) });
  // The same data gives the same hash (the "made" time aside), so unchanged nights don't add a commit.
  const hash = createHash('sha256').update(text.replace(/"made":"[^"]*",/, '')).digest('hex');
  if (existsSync(FULL_HASH) && readFileSync(FULL_HASH, 'utf8').trim() === hash) {
    console.log('Full backup: nothing changed since the last one.');
    return;
  }
  mkdirSync('data/backup', { recursive: true });
  writeFileSync(FULL, encrypt(text, passphrase));
  writeFileSync(FULL_HASH, `${hash}\n`);
  const counts = Object.entries(JSON.parse(text).rows).map(([t, r]) => `${r.length} ${t}`).join(', ');
  console.log(`Wrote ${FULL} (encrypted): ${counts}.`);
}

if (import.meta.url === `file://${process.argv[1]}`) {
  main().catch((err) => {
    console.error(err.message);
    process.exit(1);
  });
}
