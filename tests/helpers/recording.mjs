// Recording a game, for the site tests about points, teams and other ways to win: the form from who played on, what was
// saved, and how the game is played and won. (The steps before that: helpers/site.mjs.)
import { addPlayer, gamePage, go, skipSetup } from './site.mjs';
import { db } from './site-db.mjs';

/** Someone's row, where you say how it ended. */
export const row = (page, name) => page.locator('#place-grid .place-row', { has: page.locator('.player-cell', { hasText: name }) });
export const points = (page, name) => row(page, name).locator('.points-in');
export const tapPlace = (page, name, place) => row(page, name).locator(`label.place-opt:has(input[value="${place}"])`).click();
export const status = (page) => page.locator('#place-status').textContent();
/** Everyone's place as the form shows it: { Ada: 2 }. */
export const places = (page) =>
  page.locator('#place-grid .place-row').evaluateAll((rows) =>
    Object.fromEntries(rows.map((r) => [r.querySelector('.player-cell > span:last-child').textContent, Number(r.querySelector('.place-opt input:checked')?.value ?? 0)]))
  );
/** Ada's record form, for a game of no tournament with these players. */
export async function record(page, game, others) {
  await go(page, '#record');
  await page.selectOption('#record-game', { label: game });
  await addPlayer(page, ...others); // with whoever is still in from the game before
  await skipSetup(page);
}
export async function save(page) {
  await page.click('#record-form button[type=submit]');
  await page.waitForFunction(() => !location.hash.startsWith('#record'));
}
/** The last game recorded, and how everyone did: { Ada: [place, points, team] }; or what they went for instead of the team ('aim'). */
export const latest = async (what = 'team') => {
  const play = (await db.query('select * from public.plays order by created_at desc limit 1')).rows[0];
  const { rows } = await db.query(`select p.name, r.rank, r.score::float score, r.${what} what from public.results r join public.people p on p.id = r.person_id where play_id = $1 order by p.name`, [play.id]);
  return { ...play, results: Object.fromEntries(rows.map((r) => [r.name, [r.rank, r.score, r.what]])) };
};
/** Change how a game is played and won, in its form. (Wingspan is Ada's and Dev's; Dev hasn't joined, so it's hers to change.) */
export async function rules(page, game, fill) {
  await go(page, '#mylibrary');
  await (await gamePage(page, { Azul: 'g-azul', Wingspan: 'g-wing' }[game])).locator('[data-action="edit-game"]').click();
  await page.waitForSelector('#game-page:not([hidden])');
  await fill(page.locator('#game-form'));
  await page.click('#game-save');
  await page.waitForSelector('#game-page', { state: 'hidden' });
}
/** Say that a game scores points, before the site loads. */
export const scoring = (...ids) => db.query('update public.games set scores_points = true where id = any ($1)', [ids]);
