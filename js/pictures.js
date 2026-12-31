// Finding a photo of a game, an expansion or a faction, without any API keys:
//
//   1. Wikimedia Commons (commons.wikimedia.org), where every file has a free licence.
//   2. Openverse (openverse.org): openly licensed photos from Flickr and elsewhere, only those that may be used for anything
//      and changed (they're cut to size).
//
// Never box art or faction art: that's its publisher's. (Wikipedia's articles do show boxes, as fair use there, not here.) A photo
// comes with its credit, and goes on your own copy, like one you take or upload yourself.
//
// Both allow requests straight from the browser, and so do their files, so a chosen picture can be shrunk and stored.

const MAX_PHOTOS = 16;

async function getJSON(url, signal) {
  const res = await fetch(url, { signal });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return res.json();
}
/** The words in a bit of HTML (Commons writes authors with links). */
const plainText = (html) => new DOMParser().parseFromString(html, 'text/html').body.textContent.replace(/\s+/g, ' ').trim();
const creditOf = ({ title, by, license, from }) =>
  `${title ? `“${title}”` : 'Photo'}${by ? ` by ${by}` : ''} (${[license, from].filter(Boolean).join(', ')})`;

async function commons(query, signal) {
  const params = new URLSearchParams({
    action: 'query',
    format: 'json',
    origin: '*',
    generator: 'search',
    gsrnamespace: '6',
    gsrsearch: `${query} game filetype:bitmap`,
    gsrlimit: '12',
    prop: 'imageinfo',
    iiprop: 'url|extmetadata',
    iiurlwidth: '480',
    iiextmetadatafilter: 'Artist|LicenseShortName',
  });
  const data = await getJSON(`https://commons.wikimedia.org/w/api.php?${params}`, signal);
  return Object.values(data.query?.pages ?? {})
    .sort((a, b) => a.index - b.index)
    .map((page) => ({ title: page.title.replace(/^File:|\.\w+$/g, ''), info: page.imageinfo?.[0] }))
    .filter(({ info }) => info?.thumburl && info.extmetadata?.LicenseShortName?.value)
    .map(({ title, info }) => ({
      url: info.thumburl,
      title,
      credit: creditOf({ title, by: plainText(info.extmetadata.Artist?.value ?? ''), license: plainText(info.extmetadata.LicenseShortName.value), from: 'Wikimedia Commons' }),
    }));
}

async function openverse(query, signal) {
  const params = new URLSearchParams({ q: `${query} board game`, page_size: '6', mature: 'false', license_type: 'commercial,modification' });
  const data = await getJSON(`https://api.openverse.org/v1/images/?${params}`, signal);
  return (data.results ?? [])
    .filter((r) => r.thumbnail && r.license && !/n[cd]/i.test(r.license)) // (non-commercial, no changes)
    .map((r) => {
      const license = /^(cc0|pdm)$/i.test(r.license) ? r.license.toUpperCase() : `CC ${r.license.toUpperCase()}${r.license_version ? ` ${r.license_version}` : ''}`;
      return { url: r.thumbnail, title: r.title || 'Photo', credit: creditOf({ title: r.title, by: r.creator, license }) };
    });
}

/** Free photos for a game's name, best first: [{ url, title, credit }]. Throws only if every source failed. */
export async function findPictures(query, signal) {
  const lists = await Promise.allSettled([commons(query, signal), openverse(query, signal)]);
  if (signal?.aborted) return [];
  if (lists.every((r) => r.status === 'rejected')) {
    throw new Error('Couldn’t reach the photo search. Check your connection and try again.');
  }
  const found = new Map();
  for (const list of lists) for (const picture of list.value ?? []) if (!found.has(picture.url)) found.set(picture.url, picture);
  return [...found.values()].slice(0, MAX_PHOTOS);
}

/** The image file behind a search result, ready to be shrunk. */
export async function downloadPicture(url) {
  const res = await fetch(url, { mode: 'cors' });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return res.blob();
}
