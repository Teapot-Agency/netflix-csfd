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

// AIDEV-NOTE: Use verified Netflix IDs for titles that ČSFD search confuses with a namesake.
const csfdMatchesByNetflixId = new Map([
  ['81199139', { id: 236957, title: 'Duna', year: 2021 }]
]);

globalThis.ncsfdKnownMatch = (netflixId) => csfdMatchesByNetflixId.get(netflixId);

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

globalThis.ncsfdCacheKey = (title, netflixId) => {
  const match = globalThis.ncsfdKnownMatch(netflixId);
  return match ? `v2:netflix:${netflixId}:${match.id}` : 'v2:' + globalThis.ncsfdNormalizeTitle(title);
};

// Bump when matching changes: older stored entries are then shown as they are
// but count as stale, so they are fetched again in the background.
globalThis.ncsfdMatchVersion = 3;
