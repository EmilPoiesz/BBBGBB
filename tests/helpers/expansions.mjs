// A game with expansions, for the site tests about them: Root set up as a test needs it, its form (the lists, an expansion's
// page, what goes with something on a list), and the game last recorded.
import { ada, db } from './site-db.mjs';
import { playing } from './site.mjs';

export const BOXES = [
  { id: 'xr', name: 'Riverfolk', roles: ['Riverfolk Company', 'Lizard Cult'], players: 6 },
  { id: 'xu', name: 'Underworld', roles: ['Underground Duchy'], setup: { Map: ['Lake'] } },
  { id: 'xh', name: 'Homeland', roles: ['Lilypad Diaspora'], setup: { Map: ['Marsh'] } },
];
export const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8DwHwAFBQIAX8jx0gAAAABJRU5ErkJggg==', 'base64');
/** Root, with Ada's copy (and Cleo's, who hasn't joined), and the expansions each has. */
export async function root(boxes, { ada: hers = [], cleo = [] } = {}) {
  await db.query(
    `update public.games set role_label = 'Faction', min_players = 2, max_players = 4, boxes = $1, setup = '[{"label":"Map","options":["Autumn","Lake","Marsh"]}]',
     roles = '{Marquise de Cat,Eyrie,Riverfolk Company,Lizard Cult,Underground Duchy,Lilypad Diaspora}' where id = 'g-root'`,
    [JSON.stringify(boxes)]
  );
  await db.value(ada.id, `select public.own_game('g-root')`);
  for (const [who, list] of [['p-ada', hers], ['p-cleo', cleo]]) await db.giveBoxes(who, 'g-root', list);
}
export const game = async (id = 'g-root') => (await db.query('select * from public.games where id = $1', [id])).rows[0];
/** The pictures of a game on anyone's copy: { 'name:Thief': image }. */
export const pictures = async (id) =>
  Object.fromEntries((await db.query('select p.what, p.image from public.copy_pictures p join public.copies c on c.id = p.copy_id where c.game_id = $1 order by p.what', [id])).rows.map((r) => [r.what, r.image]));
export const flat = async (loc) => (await loc.innerText()).replace(/\s+/g, ' ').trim();
export const card = (page) => page.locator('.lib-page .lib-card'); // on its page in the library: #mylibrary/g-root
export const box = (page, name) => page.locator('.box-item', { has: page.locator('strong', { hasText: new RegExp(`^${name}$`) }) });
export const open = async (page, name) => {
  await box(page, name).locator('> summary').click();
  await page.waitForSelector(`.box-item[open] strong:text-is("${name}")`);
};
/** On an expansion's page: what it adds, as { Faction: [names], Map: [names] }; and add some more. */
export const added = (page, name) =>
  box(page, name).locator('.box-body').evaluate((el) => Object.fromEntries([...el.querySelectorAll('.exp-list')].map((ul) => [(!/^Also with/.test(ul.previousElementSibling.textContent) && ul.parentElement.querySelector(':scope > * > [data-choice-field="label"]')?.value) || ul.previousElementSibling.textContent, [...ul.querySelectorAll(':scope > li:not(.add-row)')].map((li) => li.querySelector('input').value)])));
export const add = async (page, name, what, ...names) => {
  await box(page, name).locator('.box-adds .link-btn', { hasText: `+ ${what}` }).or(box(page, name).locator(`.add-tile[data-action="box-new"]:has(+ .inline-add [aria-label^="Another ${what} from"])`)).click();
  for (const n of names) {
    await page.keyboard.type(n);
    await page.keyboard.press('Enter');
  }
};
export const removeAdded = (page, name, what) => box(page, name).locator(`[data-action="box-row-remove"][aria-label="Remove ${what}"]`).click();
/** Something on a list, in a section of the form or on an expansion: tapped, its panel. What goes with it is there, as it reads. */
export const lineOf = (scope, name) => scope.locator(`.has-panel:has(> .row-line > [aria-label="Remove ${name}"])`).first();
export const goTo = async (scope, name) => {
  await lineOf(scope, name).locator('> .row-line > input').click();
  await lineOf(scope, name).locator('> .row-panel').waitFor();
  return lineOf(scope, name).locator('> .row-panel');
};
/** Another restriction on it. */
export const restrict = async (scope, name, kind, other) => {
  const panel = await goTo(scope, name);
  await panel.locator('> .panel-head [data-action="row-restriction"]').click();
  await panel.locator('.restriction-kind').last().selectOption({ label: kind });
  await panel.locator('.restriction-that').last().selectOption({ label: other });
};
/** The lists on the game's own cards: what's the game's, then what expansions add, each as "Homeland: Marsh, Gorge". */
export const own = (page) =>
  page.evaluate(() => Object.fromEntries([['Roles', document.querySelector('#roles-section')], ...[...document.querySelectorAll('.setup-choice')].map((c) => [c.querySelector('.setup-label').value, c])]
    .map(([label, el]) => {
      const at = el.querySelector('.exp-list').parentElement;
      const names = (ul) => [...ul.querySelectorAll(':scope > li[data-row]')].map((li) => li.querySelector('input').value);
      return [label, [...names(at.querySelector(':scope > .exp-list')), ...[...at.querySelectorAll(':scope > .by-box > .exp-label')].map((p) => `${p.textContent}: ${names(p.nextElementSibling).join(', ')}`)]];
    })));
/** What a list offers, in order; no headings: you have it because you have the expansion. */
export const offered = (loc) => loc.evaluate((el) => (el.querySelector('optgroup') ? ['a heading'] : [...el.options].map((o) => o.value).filter(Boolean)));
export const pickPlace = (page, name, place) => page.locator('#place-grid .place-row', { hasText: name }).locator(`label.place-opt:has(input[value="${place}"])`).click();
/** Root with a Vagabond, who has a character, and Knaves, who have three captains. */
export const vagabonds = async (own) => {
  await root(
    [
      { id: 'xh', name: 'Homeland', roles: ['Knaves'], setup: { Captains: ['Jailor', 'Cheat', 'Thief', 'Ronin'] } },
      { id: 'xv', name: 'Vagabond Pack', type: 'Extras' },
    ],
    { ada: own }
  );
  await db.query(`update public.games set roles = '{Eyrie,Vagabond,Knaves}',
    setup = '[{"label":"Character","options":["Thief","Tinker"],"for":"Vagabond","pick":1},{"label":"Captains","options":["Jailor","Cheat","Thief","Ronin"],"for":"Knaves","pick":3}]' where id = 'g-root'`);
};
/** In the form: Ada and Ben played, and nobody else. */
export const onlyAdaAndBen = (page) => playing(page, ['Ada', 'Ben']);
export const lastPlay = async () => {
  const p = (await db.query(`select id, setup, expansions from public.plays where game_id = 'g-root' order by created_at desc limit 1`)).rows[0];
  const { rows } = await db.query('select person_id, role, picks from public.results where play_id = $1 order by person_id', [p.id]);
  return { setup: p.setup, expansions: p.expansions, roles: rows.map((r) => [r.person_id, r.role, r.picks]) };
};
/** The form, saved. */
export const saveGame = async (page) => {
  await page.click('#game-save');
  await page.waitForSelector('#game-page', { state: 'hidden' });
};
