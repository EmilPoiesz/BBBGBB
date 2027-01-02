// What takes long to make and is the same every time: made once, then kept in the computer's temporary folder, for every
// test file and the next runs. It's made again when what it's made from changes, and once a day. Throwing the folder away
// does no harm.
import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { gunzipSync, gzipSync } from 'node:zlib';

const FOLDER = join(tmpdir(), 'bbbgbb-tests');
const today = new Date().toISOString().slice(0, 10);
const short = (what) => createHash('sha256').update(JSON.stringify(what)).digest('hex').slice(0, 16);

/** What `make` gives (bytes), or what it gave before for the same `from` (texts: everything it depends on). Of each
 * `name` only the last one is kept. */
export async function kept(name, from, make) {
  const kind = `${today}-${short(name)}-`;
  const file = join(FOLDER, kind + short(from));
  try {
    return gunzipSync(readFileSync(file));
  } catch {
    const made = Buffer.from(await make());
    mkdirSync(FOLDER, { recursive: true });
    for (const old of readdirSync(FOLDER)) if (!old.startsWith(today) || (old.startsWith(kind) && !file.endsWith(old.split('.')[0]))) rmSync(join(FOLDER, old), { force: true });
    writeFileSync(`${file}.${process.pid}`, gzipSync(made, { level: 1 })); // whole, or not there: another file may be looking for it now
    renameSync(`${file}.${process.pid}`, file);
    return made;
  }
}
