// Other ways to win than on points, for the site tests about them: Root with its expansions before each test, recording it up
// to how it ended, what someone's row asks, and the form where a game's ways to win and their restrictions are set.
import { beforeEach } from 'node:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { REPO } from './database.mjs';
import { latest as recorded, row } from './recording.mjs';
import { gamePage, go, playing, setupPick, skipSetup } from './site.mjs';
import { ada, as, db } from './site-db.mjs';

const ROOT_SQL = readFileSync(join(REPO, 'supabase/extras/root_expansions.sql'), 'utf8');
/** Root as the script fills it in, and Ada has every expansion. */
beforeEach(async () => {
  await db.value(ada.id, `select public.own_game('g-root')`);
  await db.exec(ROOT_SQL);
  await db.giveBoxes('p-ada', 'g-root', (await db.query(`select b ->> 'name' as name from public.games g, jsonb_array_elements(g.boxes) b where g.id = 'g-root'`)).rows.map((b) => b.name));
});

export const link = (page, name) => row(page, name).locator('.aim-link');
export const faction = async (page, name, role) => row(page, name).locator('[data-role="player-role"]').selectOption(role);
/** What someone's row asks, as { what: 'Dominance', offers: ['Mouse', …] }; null when it's about points. */
export const asked = (page, name) =>
  row(page, name).locator('.aim-slot').evaluate((el) => (el.children.length ? { what: el.querySelector('.exp-label')?.textContent ?? '', offers: [...el.querySelectorAll('.owner-opt')].map((x) => x.textContent) } : null));
export const pick = async (page, name, ...options) => {
  for (const o of options) await row(page, name).locator('.aim-slot .owner-opt', { hasText: o }).click();
};
/** Root with these players, up to how it ended. deck: the one that's picked. */
export async function record(page, names, deck) {
  await go(page, '#record');
  await page.selectOption('#record-game', { label: 'Root' });
  await playing(page, names);
  if (deck) {
    await setupPick(page, 'Lake');
    await setupPick(page, deck);
  }
  await skipSetup(page);
}
/** The last game recorded, and how everyone did: { Ada: [place, points, what they went for] }. */
export const latest = () => recorded('aim');
/** The restrictions shown there, each as it reads. */
export const restrictions = (loc) =>
  loc.locator('.restriction:visible').evaluateAll((els) => els.map((el) => [...el.querySelectorAll('select, .restriction-from')].map((x) => (x.matches('select') ? x.selectedOptions[0].textContent : `${x.querySelector('input').value} ${x.textContent}`)).join(' ')));
/** Something on an expansion's lists: tapped, what goes with it opens under it. */
export const goTo = async (loc, name) => {
  const line = loc.locator(`.has-panel:has(> .row-line > [aria-label="Remove ${name}"])`).first();
  await line.locator('> .row-line > input').click();
  await line.locator('> .row-panel').waitFor();
  return line.locator('> .row-panel');
};
/** A way to win's panel, open, by which one it is; and another restriction on it, or on something else (loc: its panel). */
export const wayPanel = async (page, i) => {
  const way = page.locator('.way-choice').nth(i);
  const panel = way.locator('> .row-panel');
  if (!(await panel.isVisible())) await way.locator('.setup-label').click();
  await panel.waitFor();
  return panel;
};
export const restrict = async (loc, kind, other) => {
  await loc.locator('[data-action="row-restriction"]').first().click();
  await loc.locator('.restriction-kind').last().selectOption({ label: kind });
  if (kind === 'from') await loc.locator('.restriction-players').last().fill(other);
  else await loc.locator('.restriction-that').last().selectOption({ label: other });
};
/** A restriction, as it's saved. */
export const entry = (kind, options, of, what = true) => ({ label: { apart: 'Not together', needs: 'Requires', from: 'From' }[kind], options, [kind]: what, ...(of.some(Boolean) && { of }) });
export const noPoints = (way) => entry('apart', [way, 'Most points'], [way, 'Most points']);
export const flat = (t) => t.replace(/\s+/g, ' ').trim();
/** Ada's page; what isn't there soon isn't coming. */
export async function open(path) {
  const page = await as(ada, path);
  page.setDefaultTimeout(5000);
  return page;
}
/** The form of Root, as it's set here to be a game nothing like it. */
export async function editRoot(page) {
  await (await gamePage(page, 'g-root')).locator('[data-action="edit-game"]').click();
  await page.waitForSelector('#game-page:not([hidden])');
}
export async function saveRoot(page) {
  await page.click('#game-save');
  await page.waitForSelector('#game-page', { state: 'hidden' });
  return (await db.query(`select setup, can_lose, scores_points from public.games where id = 'g-root'`)).rows[0];
}
