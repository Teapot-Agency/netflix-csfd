// Shared by the content script (classic script) and the service worker
// (imported for its side effect by csfd-parse.js): the cache key of a title.
// Lowercase, no diacritics, no punctuation: "Gangs of New York!" -> "gangs of new york"
globalThis.ncsfdNormalizeTitle = function normalizeTitle(title) {
  const entities = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', '#39': "'" };
  return String(title)
    .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(+n))
    .replace(/&#x([0-9a-f]+);/gi, (_, n) => String.fromCodePoint(parseInt(n, 16)))
    .replace(/&([a-z0-9#]+);/gi, (m, name) => entities[name] ?? m)
    .normalize('NFD')
    .replace(/\p{M}/gu, '')
    .toLowerCase()
    .replace(/&/g, ' and ')
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim();
};

// AIDEV-NOTE: Use verified Netflix or HBO Max ("hbo:<uuid>") IDs for titles that ČSFD search confuses with a namesake.
const csfdMatchesByTitleId = new Map([
  ['81199139', { id: 236957, title: 'Duna', year: 2021 }],
  ['hbo:e7dc7b3a-a494-4ef1-8107-f4308aa6bbf7', { id: 236957, title: 'Duna', year: 2021 }],
  // The 2026 series carries the name of the 2001 film.
  ['hbo:9d3f89d6-da94-4780-88d1-d12a36887992', { id: 1558544, title: 'Harry Potter', year: 2026 }],
  ['hbo:c235a32b-2955-45b0-a91e-ab342384036a', { id: 1558544, title: 'Harry Potter', year: 2026 }], // with ASL
  // John Woo's Paris remake, not his 1989 film or Fincher's.
  ['hbo:cbe88f38-3c9e-45cb-a604-a57f878bc184', { id: 1429573, title: 'Killer', year: 2024 }]
]);

globalThis.ncsfdKnownMatch = (titleId) => csfdMatchesByTitleId.get(titleId);

globalThis.ncsfdNetflixId = function netflixIdFromHref(href) {
  if (!href) return null;
  let url;
  try {
    url = new URL(href, 'https://www.netflix.com');
  } catch {
    return null;
  }
  if (url.origin !== 'https://www.netflix.com') return null;
  const id = url.searchParams.get('jbv') ?? url.pathname.match(/^\/(?:title|watch)\/(\d+)\/?$/)?.[1];
  return /^\d+$/.test(id ?? '') ? id : null;
};

// HBO Max links say what a tile is: /movie/<uuid>, /show/<uuid>, /mini-series/<uuid>.
// Sport, channels and single videos are not titles ČSFD would know -> null.
globalThis.ncsfdHboTile = function hboTileFromHref(href) {
  const m = String(href ?? '').match(/\/(movie|show|mini-series|standalone|topical)\/([0-9a-f-]{36})(?:[/?#]|$)/);
  if (!m) return null;
  const kind = { movie: 'movie', show: 'series', 'mini-series': 'series' }[m[1]] ?? 'other';
  return { id: `hbo:${m[2]}`, kind };
};

// HBO Max aria-label: "<<Title>>. <4 of 20>. <<Just Added>>", where < and > are
// the invisible Unicode isolates U+2068 and U+2069. The title is the first
// innermost pair, whatever the language of the page.
globalThis.ncsfdHboTitle = function hboTitleFromLabel(label) {
  const title = String(label ?? '').match(/\u2068([^\u2066-\u2069]+)\u2069/)?.[1].trim();
  return title?.replace(/\s+(Extended Edition|\(with ASL\))$/i, '') || null;
};

// Search tiles of films also say "Released in 2022"; rows do not. Looks only
// after the title, so "Blade Runner 2049" is not taken for a year.
globalThis.ncsfdHboYear = function hboYearFromLabel(label) {
  const rest = String(label ?? '').replace(/\u2068[^\u2066-\u2069]+\u2069/, '');
  const year = rest.match(/\b(?:19|20)\d{2}\b/)?.[0];
  return year ? +year : null;
};

// `kind` ('movie' | 'series' | 'other' for specials) is known on HBO Max only; it keeps a film and a
// series of the same name apart. Netflix keys stay as they were.
globalThis.ncsfdCacheKey = (title, titleId, kind, year) => {
  const match = globalThis.ncsfdKnownMatch(titleId);
  if (match) return `v2:${titleId.startsWith('hbo:') ? '' : 'netflix:'}${titleId}:${match.id}`;
  const name = globalThis.ncsfdNormalizeTitle(title);
  if (!kind) return `v2:${name}`;
  return `v2:hbo2:${kind}:${year ?? ''}:${name}`;
};

// Bump when matching changes: older stored entries are then shown as they are
// but count as stale, so they are fetched again in the background.
globalThis.ncsfdMatchVersion = 3;
