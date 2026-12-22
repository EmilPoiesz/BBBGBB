// Finding a picture for a game, without any API keys.
//
//   1. Wikipedia articles about board games (English, then German), which usually show the box.
//      Searches only articles with a game infobox, so you get games rather than designers or places.
//   2. Openverse (openverse.org): openly licensed photos from Flickr and Wikimedia Commons,
//      often of the game on the table.
//
// All of these allow requests straight from the browser, and so do their image files, so a chosen
// picture can be shrunk and stored in the data file like an uploaded photo.

const WIKIS = [
  { lang: 'en', infobox: 'Infobox game', label: 'Wikipedia' },
  { lang: 'de', infobox: 'Infobox Spiel', label: 'Wikipedia DE' },
];
const MAX_RESULTS = 16;

async function getJSON(url, signal) {
  const res = await fetch(url, { signal });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return res.json();
}

async function wikipedia({ lang, infobox, label }, query, signal) {
  const params = new URLSearchParams({
    action: 'query',
    format: 'json',
    origin: '*',
    generator: 'search',
    gsrsearch: `${query} hastemplate:"${infobox}"`,
    gsrlimit: '8',
    prop: 'pageimages',
    piprop: 'thumbnail',
    pithumbsize: '480',
    pilicense: 'any',
  });
  const data = await getJSON(`https://${lang}.wikipedia.org/w/api.php?${params}`, signal);
  return Object.values(data.query?.pages ?? {})
    .sort((a, b) => a.index - b.index)
    .filter((page) => page.thumbnail)
    .map((page) => ({
      url: page.thumbnail.source,
      title: page.title,
      source: label,
      credit: `From the Wikipedia article “${page.title}”`,
    }));
}

async function openverse(query, signal) {
  const params = new URLSearchParams({ q: `${query} board game`, page_size: '6', mature: 'false' });
  const data = await getJSON(`https://api.openverse.org/v1/images/?${params}`, signal);
  return (data.results ?? [])
    .filter((r) => r.thumbnail)
    .map((r) => ({
      url: r.thumbnail,
      title: r.title,
      source: 'Photo',
      credit: [
        r.title ? `“${r.title}”` : 'Photo',
        r.creator && `by ${r.creator}`,
        r.license && `(CC ${r.license.toUpperCase()}${r.license_version ? ` ${r.license_version}` : ''})`,
      ]
        .filter(Boolean)
        .join(' '),
    }));
}

/** Pictures that match a game name, best first. Throws only if every source failed. */
export async function findPictures(query, signal) {
  const lists = await Promise.allSettled([...WIKIS.map((w) => wikipedia(w, query, signal)), openverse(query, signal)]);
  if (signal?.aborted) return [];
  if (lists.every((r) => r.status === 'rejected')) {
    throw new Error('Couldn’t reach the picture search. Check your connection and try again.');
  }
  const seen = new Set();
  const pictures = [];
  for (const list of lists) {
    if (list.status !== 'fulfilled') continue;
    for (const picture of list.value) {
      if (seen.has(picture.url)) continue;
      seen.add(picture.url);
      pictures.push(picture);
    }
  }
  return pictures.slice(0, MAX_RESULTS);
}

/** The image file behind a search result, ready to be shrunk. */
export async function downloadPicture(url) {
  const res = await fetch(url, { mode: 'cors' });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return res.blob();
}

/** A regular web image search, for games none of the sources above know. */
export function webSearchUrl(query) {
  return `https://www.google.com/search?tbm=isch&q=${encodeURIComponent(`${query} board game box`)}`;
}
