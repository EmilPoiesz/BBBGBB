// Shared setup for the site tests on the shared database (?db=test), answered by a local database with the real SQL.
// Each site/db-*.test.mjs file imports this; each file runs in its own process, so they run side by side.
// The exported names are live: they hold this test's database and logins.
import { before, after, beforeEach } from 'node:test';
import { createDatabase } from './database.mjs';
import { startServer, launch, openPage } from './site.mjs';

export let server, browser, db, ada, ben;
before(async () => {
  server = await startServer();
  browser = await launch();
});
after(async () => {
  await browser.close();
  await server.close();
});
beforeEach(async () => {
  db = await createDatabase(); // Ada is the group's admin, Ben a plain member
  ada = { id: await db.login('ada@example.test'), email: 'ada@example.test' };
  ben = { id: await db.login('ben@example.test'), email: 'ben@example.test' };
  await db.link(ada.id, 'Ada');
  await db.link(ben.id, 'Ben');
  // As on the live site: the players imported before anyone was noted as adding them count as added by the admin
  // (supabase/migrations/20261231000002_imported_players.sql ran after the import there).
  await db.query(`update public.people set created_by = $1 where created_by is null and account_id is null`, [ada.id]);
});

/** A phone-sized page on the site, signed in as `login` (null: a visitor). */
export const as = (login, path) => openPage(browser, server.url, { db, login, path });
/** As it will be when testing is over: the admin needs a vote too (20261231000022_admin_decides.sql). For the tests where
 * Ada, the group's admin, is a player like any other. */
export const adminVotesToo = () =>
  db.exec(`create or replace function app_private.admin_decides() returns boolean language sql immutable set search_path = '' as $$ select false $$`);
export const playCount = async (game) => Number((await db.query('select count(*) n from public.plays where game_id = $1', [game])).rows[0].n);

/** Someone's own pictures of a game, on their copy of it (made if they have none): { game: image, 'name:Thief': image }. */
export async function givePictures(login, game, pictures) {
  await db.value(login.id, 'select public.own_game($1)', [game]);
  const asSaved = Object.fromEntries(Object.entries(pictures).map(([what, image]) => [what, { image }]));
  await db.as(login.id, `select public.save_with_pictures('[]', 'pictures', 'grp-bbbgbb', $1)`, [JSON.stringify({ [game]: asSaved })]);
}
/** Someone adds a player, and records a game outside any tournament (rows as the site would save them). */
export async function addPlayer(who, id, name) {
  await db.as(who, `insert into public.people (id, name) values ($1, $2)`, [id, name]);
  await db.as(who, `insert into public.memberships (group_id, person_id) values ('grp-bbbgbb', $1)`, [id]);
}
export async function recordRows(who, id, people) {
  await db.as(who, `insert into public.plays (id, group_id, game_id, date) values ($1, 'grp-bbbgbb', 'g-azul', '2026-12-24')`, [id]);
  for (const [i, p] of people.entries()) await db.as(who, `insert into public.results (play_id, person_id, rank) values ($1, $2, $3)`, [id, p, i + 1]);
}
