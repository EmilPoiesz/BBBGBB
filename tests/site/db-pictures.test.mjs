// The site on the shared database: pictures, on your own copy of a game. Finding, uploading and pasting one, of the game, its
// factions and its expansions; how it's shown; and the colour it gives the game.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { box, BOXES, card, game, open, pictures, PNG, root, saveGame, vagabonds } from '../helpers/expansions.mjs';
import { go, haveBox, openCopy, overflow, saveCopy, settled, toast } from '../helpers/site.mjs';
import { ada, adminVotesToo, as, ben, db, givePictures } from '../helpers/site-db.mjs';

/** On your copy's page: one of its pictures, to tap. */
const picture = (page, name) => page.locator('#picture-tiles .tile', { has: page.locator(':scope > span:last-child', { hasText: new RegExp(`^${name}$`) }) });

test('pictures of factions and characters: on your copy of what they come with, to find, upload or paste one; in front of the names on the game’s page; one goes with the name', async () => {
  await vagabonds(['Homeland']);
  const page = await as(ada, '?db=test#mylibrary/g-root');
  page.setDefaultTimeout(5000);
  await openCopy(page, 'g-root');
  assert.equal(await page.locator('#pictures-what').textContent(), 'of factions & characters');
  await page.click('#copy-pictures summary');
  const upload = async (name) => {
    await picture(page, name).click();
    await page.locator('#picture-options').waitFor();
    await page.setInputFiles('#image-file', { name: 'face.png', mimeType: 'image/png', buffer: PNG });
    await picture(page, name).locator('img').waitFor();
    assert.equal(await page.locator('#picture-options').isVisible(), false);
  };
  const tiles = () => page.locator('#picture-tiles .tiles').evaluateAll((els) => els.map((el) => [el.previousElementSibling.textContent, [...el.querySelectorAll('.tile')].map((x) => x.lastElementChild.textContent)]));
  assert.deepEqual(await tiles(), [['Factions', ['Eyrie', 'Vagabond']], ['Characters', ['Thief', 'Tinker']]], 'what the game itself comes with');
  for (const name of ['Eyrie', 'Thief']) await upload(name);
  assert.equal(await page.locator('#pictures-count').textContent(), ' · 2');
  await saveCopy(page);
  // What Homeland brings is on that one's page. The Thief is one of its captains too: one picture.
  const homeland = async () => {
    await openCopy(page, 'g-root', 'Homeland');
    assert.equal(await page.locator('#pictures-what').textContent(), 'of factions & captains');
    await page.click('#copy-pictures summary');
    assert.deepEqual(await tiles(), [['Factions', ['Knaves']], ['Captains', ['Jailor', 'Cheat', 'Thief', 'Ronin']]]);
  };
  await homeland();
  assert.equal(await page.locator('#pictures-count').textContent(), ' · 1');
  await upload('Ronin');
  await saveCopy(page);
  assert.deepEqual(Object.keys(await pictures('g-root')), ['name:Eyrie', 'name:Ronin', 'name:Thief']);
  // Without Homeland, its own pictures go (it says so); the Thief's is the game's.
  await haveBox(page, 'g-root', 'Homeland', false);
  assert.deepEqual(page.dialogs, ['Remove Homeland from your library? Your pictures for it go too.']);
  assert.deepEqual(Object.keys(await pictures('g-root')), ['name:Eyrie', 'name:Thief']);
  await haveBox(page, 'g-root', 'Homeland');
  await homeland();
  await upload('Ronin');
  // Without one again.
  await picture(page, 'Ronin').click();
  assert.match(await page.locator('#image-credit').textContent(), /^Only you see it$/);
  await page.click('[data-action="clear-image"]');
  assert.equal(await picture(page, 'Ronin').locator('img').count(), 0);
  assert.equal(await page.locator('#pictures-count').textContent(), ' · 1');
  // Looked for with the game's name, right under the one you tapped; another one moves it there.
  await picture(page, 'Cheat').click();
  await page.click('[data-action="find-pictures"]');
  assert.equal(await page.locator('#picture-query').inputValue(), 'Root Cheat');
  assert.equal(await picture(page, 'Cheat').evaluate((el) => el.nextElementSibling.id), 'picture-options');
  await picture(page, 'Jailor').click();
  assert.deepEqual([await picture(page, 'Jailor').evaluate((el) => el.nextElementSibling.id), await page.locator('#picture-search').isVisible(), await picture(page, 'Cheat').getAttribute('aria-expanded')], ['picture-options', false, 'false']);
  assert.equal(await overflow(page), 0);
  await saveCopy(page);
  assert.deepEqual(Object.keys(await pictures('g-root')), ['name:Eyrie', 'name:Thief']);
  // On the game's page they're in front of the names, just to look at. Another name takes its picture along.
  await card(page).locator('[data-action="edit-game"]').click();
  await page.click('#roles-section > summary');
  const square = (name) => page.locator(`#role-list li[data-row]:has(> .row-line > [aria-label="Remove ${name}"]) > .row-line > .row-pic`);
  assert.deepEqual([await square('Eyrie').locator('img').count(), await square('Vagabond').locator('img').count(), await square('Vagabond').textContent()], [1, 0, 'Va']);
  assert.equal(await page.locator('#setup-list .row-pic, button.row-pic').count(), 0);
  await page.locator('#role-list input').first().fill('Eyrie Dynasties');
  assert.equal(await overflow(page), 0);
  await page.click('#game-save');
  await page.waitForSelector('#game-page', { state: 'hidden' });
  await page.locator('#toast.show', { hasText: 'Root updated.' }).waitFor();
  const saved = await pictures('g-root');
  assert.deepEqual(Object.keys(saved), ['name:Eyrie Dynasties', 'name:Thief']);
  assert.match(saved['name:Thief'], /^data:image\/jpeg;base64,/);
  assert.deepEqual(page.errors, []);
});

/* ---------- Your pictures ---------- */
/** Wikimedia Commons and Openverse, answered here. asked: the addresses looked up. */
async function finder(page, { photos = true } = {}) {
  const asked = [];
  const open = { 'Access-Control-Allow-Origin': '*' };
  await page.context().route(/commons\.wikimedia\.org|api\.openverse\.org|upload\.example/, (route) => {
    const url = new URL(route.request().url());
    asked.push(url);
    if (url.host === 'upload.example') return route.fulfill({ contentType: 'image/png', headers: open, body: PNG });
    if (!photos) return route.fulfill({ status: 503, headers: open, body: '' });
    if (url.host === 'api.openverse.org') {
      const photo = (title, license) => ({ title, license, license_version: '2.0', creator: 'Kim', thumbnail: `https://upload.example/${license}.png` });
      return route.fulfill({ headers: open, json: { results: [photo('Free one', 'by'), photo('Not for sale', 'by-nc')] } });
    }
    const info = { thumburl: 'https://upload.example/commons.png', extmetadata: { Artist: { value: '<a href="//x.test">Kim <b>K</b></a>' }, LicenseShortName: { value: 'CC BY-SA 4.0' } } };
    return route.fulfill({ headers: open, json: { query: { pages: { 7: { index: 1, title: 'File:Root on the table.jpg', imageinfo: [info] } } } } });
  });
  return asked;
}
const accent = (page) => card(page).evaluate((el) => el.style.getPropertyValue('--accent'));

test('finding a picture: only free photos, with who made them; it’s on your card, in its colour, and others keep the initials and set colour', async () => {
  await root(BOXES, { ada: ['Riverfolk'] });
  await db.value(ben.id, `select public.own_game('g-root')`);
  let page = await as(ada, '?db=test#mylibrary/g-root');
  const setColour = await accent(page);
  assert.equal(await card(page).locator('.lib-thumb').innerText(), 'Ro');
  const asked = await finder(page);
  await openCopy(page, 'g-root');
  // What you can do with a picture is there once you tap it, and gone again with another one picked.
  const options = page.locator('#picture-options');
  const big = page.getByRole('button', { name: 'Add a picture', exact: true });
  assert.deepEqual([await options.isVisible(), await big.getAttribute('aria-expanded')], [false, 'false']);
  await big.click();
  assert.deepEqual([await big.getAttribute('aria-expanded'), (await options.locator('.btn:visible').allInnerTexts()).join()], ['true', 'Find a picture,Take photo,Upload,Paste'], 'nothing to remove yet');
  assert.equal(await page.locator('#image-credit').textContent(), 'Only you see it');
  await page.click('[data-action="find-pictures"]');
  await page.waitForSelector('.ps-item');
  assert.deepEqual(await page.locator('.ps-item').evaluateAll((all) => all.map((el) => el.title)), [
    '“Root on the table” by Kim K (CC BY-SA 4.0, Wikimedia Commons)', '“Free one” by Kim (CC BY 2.0)',
  ], 'only what’s free for anything');
  assert.ok(asked.some((u) => u.searchParams.get('license_type') === 'commercial,modification') && !asked.some((u) => u.host.includes('wikipedia')));
  assert.equal(await overflow(page), 0);
  await page.locator('.ps-item').first().click();
  await page.waitForSelector('#image-preview img');
  await options.waitFor({ state: 'hidden' });
  assert.equal(await page.locator('#picture-search').isVisible(), false);
  assert.equal(await page.evaluate(() => document.activeElement.getAttribute('aria-label')), 'Change the picture', 'the keyboard goes on from there');
  await page.keyboard.press('Enter');
  assert.equal(await page.locator('[data-action="clear-image"]').isVisible(), true);
  assert.match(await page.locator('#image-credit').textContent(), /^Only you see it · .*by Kim K \(CC BY-SA 4\.0/);
  await page.keyboard.press('Enter');
  assert.equal(await options.isVisible(), false, 'tapped again: gone');
  // And some for the factions.
  await page.click('#copy-pictures summary');
  for (const name of ['Marquise de Cat', 'Eyrie']) {
    assert.equal(await options.isVisible(), false);
    await page.getByRole('button', { name: `Add the picture of ${name}`, exact: true }).click();
    await page.click('[data-action="find-pictures"]');
    await page.locator('#picture-tiles .ps-item').first().click();
    await picture(page, name).locator('img').waitFor();
    assert.equal(await page.evaluate(() => document.activeElement.getAttribute('aria-label')), `Change the picture of ${name}`);
    assert.equal(await overflow(page), 0);
  }
  // Then a photo of her own instead, all red: that's the card's colour too.
  const red = await page.evaluate(() => {
    const c = Object.assign(document.createElement('canvas'), { width: 200, height: 200 });
    const x = c.getContext('2d');
    x.fillStyle = '#c81e28';
    x.fillRect(0, 0, 200, 200);
    return c.toDataURL('image/png').split(',')[1];
  });
  await page.click('#image-preview');
  await page.setInputFiles('#image-file', { name: 'red.png', mimeType: 'image/png', buffer: Buffer.from(red, 'base64') });
  await page.waitForFunction(() => document.querySelector('#color-options .color-label').textContent === 'From the box');
  await saveCopy(page);
  assert.equal((await game()).image, null);
  // One of Riverfolk, on her copy of that: looked for with the game's name too.
  await openCopy(page, 'g-root', 'Riverfolk');
  await page.click('#image-preview');
  await page.click('[data-action="find-pictures"]');
  assert.equal(await page.locator('#picture-query').inputValue(), 'Root Riverfolk');
  await page.locator('.ps-item').first().click();
  await page.waitForSelector('#image-preview img');
  await saveCopy(page);
  assert.deepEqual(Object.keys(await pictures('g-root')), ['box:xr', 'game', 'name:Eyrie', 'name:Marquise de Cat']);
  await page.waitForFunction((was) => document.querySelector('.lib-page .lib-card').style.getPropertyValue('--accent') !== was, setColour);
  const [r, g, b] = (await accent(page)).match(/\w\w/g).map((x) => parseInt(x, 16));
  assert.ok(r > 170 && g < 70 && b < 80, `red, like her photo: ${r} ${g} ${b}`);
  assert.equal(await card(page).locator('.lib-thumb img').count(), 1);
  // And without one again.
  await openCopy(page, 'g-root');
  await page.click('#image-preview');
  await page.click('[data-action="clear-image"]');
  assert.deepEqual([await options.isVisible(), await page.locator('#image-preview').innerText()], [false, 'Add a picture']);
  await saveCopy(page);
  assert.deepEqual(Object.keys(await pictures('g-root')), ['box:xr', 'name:Eyrie', 'name:Marquise de Cat']);
  assert.equal(await card(page).locator('.lib-thumb img').count(), 0);
  assert.deepEqual(page.errors, []);
  // Ben has Root too: its initials, on the set colour; and when recording, the factions by name.
  page = await as(ben, '?db=test#mylibrary/g-root');
  assert.equal(await card(page).locator('.lib-thumb').innerText(), 'Ro');
  assert.equal(await accent(page), setColour);
  assert.equal((await page.content()).includes('data:image/jpeg'), false);
  await page.goto(page.url().replace('#mylibrary/g-root', '#record'));
  await page.selectOption('#record-game', 'g-root');
  assert.equal(await page.locator('#place-grid .role-slot').first().locator('select').count(), 1);
  assert.equal(await page.locator('#place-grid .tile').count(), 0);
  assert.deepEqual(page.errors, []);
});

const edit = async (page) => {
  await card(page).locator('[data-action="edit-game"]').click();
  await page.waitForSelector('#game-page:not([hidden])');
};

test('a game that isn’t yours has nowhere to put a picture; and no photos to reach says so', async () => {
  await root(BOXES);
  await adminVotesToo();
  await db.value(ben.id, `select public.own_game('g-root')`);
  await db.value(ada.id, `select public.leave_copy('g-root')`);
  let page = await as(ada, '?db=test#library/everyone/g-root');
  // She looks after Cleo's copy, who hasn't joined: what's in the box, without pictures. And on the game's page, nothing to show.
  await openCopy(page, 'g-root');
  assert.equal(await page.locator('#copy-title').textContent(), 'Cleo’s copy of Root');
  for (const sel of ['#image-preview', '#copy-pictures', '#picture-options']) assert.equal(await page.locator(sel).isVisible(), false, sel);
  await page.click('#copy-page [data-action="close-form"]');
  await edit(page);
  await page.click('#roles-section > summary');
  await page.click('#exp-section > summary');
  assert.equal(await page.locator('.row-pic').count(), 0);
  assert.deepEqual(page.errors, []);
  await db.value(ada.id, `select public.own_game('g-root')`);
  page = await as(ada, '?db=test#mylibrary/g-root');
  await finder(page, { photos: false });
  await openCopy(page, 'g-root');
  await page.click('#image-preview');
  await page.click('[data-action="find-pictures"]');
  await page.waitForFunction(() => document.querySelector('#picture-status').textContent.startsWith('Couldn’t reach the photo search'));
});

test('a new name that goes to a vote: your picture is there before and after', async () => {
  await root(BOXES);
  await adminVotesToo();
  await db.value(ben.id, `select public.own_game('g-root')`);
  const image = `data:image/png;base64,${PNG.toString('base64')}`;
  await givePictures(ada, 'g-root', { 'name:Eyrie': image, 'box:xr': image });
  let page = await as(ada, '?db=test#mylibrary/g-root');
  await edit(page);
  await page.click('#roles-section > summary');
  await page.locator('#role-list input[data-original="Eyrie"]').fill('Eyrie Dynasties');
  await page.click('#exp-section > summary');
  await open(page, 'Riverfolk');
  await box(page, 'Riverfolk').locator('[data-box-field="name"]').fill('The Riverfolk');
  await saveGame(page);
  assert.match(await toast(page), /goes to a vote/);
  assert.deepEqual(Object.keys(await pictures('g-root')), ['box:xr', 'name:Eyrie', 'name:Eyrie Dynasties']);
  const { id, changes } = (await db.query('select id, changes from public.game_changes')).rows[0];
  assert.equal(JSON.stringify(changes).includes('base64'), false, 'nobody is shown it');
  // Ben agrees: she still has both pictures, under the new names.
  assert.equal(await db.value(ben.id, 'select public.vote_change($1, true)', [id]), 'live');
  page = await as(ada, '?db=test#mylibrary/g-root');
  await edit(page);
  await page.click('#roles-section > summary');
  await page.click('#exp-section > summary');
  assert.equal(await page.locator('#role-list li[data-row]:has(> .row-line > [aria-label="Remove Eyrie Dynasties"]) .row-pic img').count(), 1);
  assert.equal(await box(page, 'The Riverfolk').locator('.box-thumb img').count(), 1);
  assert.deepEqual(page.errors, []);
});

test('box pictures show whole and at their own shape: white margins trimmed, the frame follows the box', async () => {
  await db.query(`update public.games set family = 'Boxes' where id in ('g-azul', 'g-root')`); // both on one page
  const page = await as(ada, '?db=test#library/everyone/g-azul');
  await page.waitForSelector('.shelf-game, .lib-page');
  const [banded, tall] = await page.evaluate(() => {
    const make = (w, h, box) => {
      const c = document.createElement('canvas');
      c.width = w;
      c.height = h;
      const x = c.getContext('2d');
      x.fillStyle = '#fff';
      x.fillRect(0, 0, w, h);
      x.fillStyle = '#c33';
      x.fillRect(...box);
      return c.toDataURL('image/png');
    };
    return [make(200, 200, [0, 50, 200, 100]), make(100, 200, [0, 0, 100, 200])]; // a wide box on a white square; a tall box
  });
  await givePictures(ada, 'g-azul', { game: banded });
  await givePictures(ada, 'g-root', { game: tall });
  await page.reload();
  await page.waitForFunction(() => {
    const imgs = [...document.querySelectorAll('.lib-img')];
    return imgs.length >= 2 && imgs.every((i) => i.complete && i.dataset.trimmed);
  });
  await settled(page);
  const frame = (name) => page.locator('.lib-card', { has: page.locator('.lib-name', { hasText: new RegExp(`^${name}$`) }) }).locator('.lib-thumb').first().boundingBox();
  const azul = await frame('Azul');
  const root = await frame('Root');
  assert.ok(azul.width / azul.height > 1.6, `the white bands are gone: a wide frame (${azul.width}×${azul.height})`);
  assert.ok(root.height / root.width > 1.4, `the tall box shows tall, uncut (${root.width}×${root.height})`);
  const card = (name) => page.locator('.lib-card', { has: page.locator('.lib-name', { hasText: new RegExp(`^${name}$`) }) }).first();
  assert.equal(await card('Azul').evaluate((el) => el.classList.contains('wide-pic')), true, 'a wide box gets the wide layout');
  const area = (b) => b.width * b.height;
  assert.ok(area(azul) > area(root) * 0.7 && area(azul) < area(root) * 1.5, `about as big as a tall one (${azul.width}×${azul.height} vs ${root.width}×${root.height})`);
  const name = await card('Azul').locator('.lib-name').boundingBox();
  assert.ok(name.x > azul.x + azul.width && name.y < azul.y + azul.height, 'the name beside it');
  const chips = await card('Azul').locator('.chips').boundingBox();
  assert.ok(chips.y >= azul.y + azul.height, 'the chips below both');
  assert.equal(await card('Root').evaluate((el) => el.classList.contains('wide-pic')), false, 'a tall box stays beside the name');
  await page.reload();
  await page.waitForFunction(() => document.querySelector('.lib-card.wide-pic'));
  assert.equal(await card('Azul').evaluate((el) => el.classList.contains('wide-pic')), true, 'and again after a reload');
  assert.equal(await overflow(page), 0);
  assert.deepEqual(page.errors, []);
});

test('a game’s colour: its box’s own by default (from the picture), or one picked on your copy’s page', async () => {
  const page = await as(ada, '?db=test#mylibrary');
  await page.waitForSelector('.shelf-game, .lib-page');
  // A red box on white, as a picture.
  const red = await page.evaluate(() => {
    const c = document.createElement('canvas');
    c.width = 60;
    c.height = 80;
    const x = c.getContext('2d');
    x.fillStyle = '#ffffff';
    x.fillRect(0, 0, 60, 80);
    x.fillStyle = '#d03020';
    x.fillRect(8, 8, 44, 64);
    x.fillStyle = '#ffffff';
    x.fillRect(20, 30, 20, 10); // a white title on it
    return c.toDataURL('image/png');
  });
  await givePictures(ada, 'g-azul', { game: red });
  await page.reload();
  await page.waitForSelector('.shelf-game, .lib-page');
  const accent = (sel) => page.locator(sel).first().evaluate((el) => getComputedStyle(el).getPropertyValue('--accent').trim());
  await page.waitForFunction(() => /^#d|^#c/.test(getComputedStyle(document.querySelector('.shelf-game[data-accent="g-azul"]')).getPropertyValue('--accent').trim()));
  const boxRed = await accent('.shelf-game[data-accent="g-azul"]');
  assert.match(boxRed, /^#[cd][0-9a-f][23][0-9a-f][12][0-9a-f]$/, `the box’s red: ${boxRed}`);
  const set = ['#e04f39', '#1f9e89', '#3a6ea5', '#f2b632', '#7b4fa0', '#e07a9a', '#5a8f3c', '#d9822b'];
  assert.ok(set.includes(await accent('.shelf-game[data-accent="g-wing"]')), 'Wingspan (no picture): one of the set colours');

  // My copy: From the box (its red) is picked; choose a set colour instead.
  await openCopy(page, 'g-azul');
  await page.waitForFunction(() => document.querySelector('#color-options .color-label')?.textContent === 'From the box');
  assert.equal(await page.locator('#color-options input[value=""]').isChecked(), true);
  await page.click('#color-options label[title="#1f9e89"]');
  await saveCopy(page);
  await settled(page);
  assert.equal((await db.query(`select color c from public.copies where game_id = 'g-azul'`)).rows[0].c, '#1f9e89');
  assert.equal(await accent('.lib-card[data-accent="g-azul"]'), '#1f9e89');
  await go(page, '#mygames');
  assert.equal(await accent('.pf-game[data-accent="g-azul"]'), '#1f9e89', 'its rows in My games history too');

  // Any colour (the rainbow).
  await go(page, '#mylibrary');
  await openCopy(page, 'g-azul');
  await page.locator('#color-custom').fill('#123456');
  assert.equal(await page.locator('#color-options .color-custom.is-picked').count(), 1);
  await saveCopy(page);
  await settled(page);
  assert.equal((await db.query(`select color c from public.copies where game_id = 'g-azul'`)).rows[0].c, '#123456');
  assert.equal(await accent('.lib-card[data-accent="g-azul"]'), '#123456');

  // Back to From the box.
  await openCopy(page, 'g-azul');
  await page.click('#color-options .color-auto');
  await saveCopy(page);
  await settled(page);
  assert.equal((await db.query(`select color c from public.copies where game_id = 'g-azul'`)).rows[0].c, null);
  assert.equal(await accent('.lib-card[data-accent="g-azul"]'), boxRed);
  assert.equal(await overflow(page), 0);
  assert.deepEqual(page.errors, []);
});

test('your copy’s page: its picture shows whole, at its own shape; a wide one is bigger', async () => {
  const page = await as(ada, '?db=test#mylibrary');
  await page.waitForSelector('.shelf-game, .lib-page');
  const pic = (w, h) => page.evaluate(([w, h]) => {
    const c = document.createElement('canvas');
    c.width = w;
    c.height = h;
    const x = c.getContext('2d');
    x.fillStyle = '#2b6cb0';
    x.fillRect(0, 0, w, h);
    return c.toDataURL('image/png');
  }, [w, h]);
  await givePictures(ada, 'g-azul', { game: await pic(240, 120) });
  await givePictures(ada, 'g-wing', { game: await pic(100, 170) });
  await page.reload();
  await page.waitForSelector('.shelf-game, .lib-page');
  const shape = async (id) => {
    await openCopy(page, id);
    await page.waitForFunction(() => document.querySelector('#image-preview img')?.complete);
    await settled(page);
    const got = await page.evaluate(() => {
      const img = document.querySelector('#image-preview img');
      const r = img.getBoundingClientRect();
      return { ratio: +(r.width / r.height).toFixed(2), wide: document.querySelector('#image-preview').classList.contains('is-wide'), width: Math.round(r.width) };
    });
    await page.click('#copy-page [data-action="close-form"]');
    return got;
  };
  const wide = await shape('g-azul');
  assert.equal(wide.ratio, 2, 'the whole wide box: 2 to 1, uncut');
  assert.equal(wide.wide, true);
  assert.ok(wide.width > 150, `bigger than a tall one’s column: ${wide.width}px`);
  const tall = await shape('g-wing');
  assert.equal(tall.ratio, 0.59, 'the whole tall box, uncut');
  assert.equal(tall.wide, false);
  assert.equal(await overflow(page), 0);
  assert.deepEqual(page.errors, []);
});
