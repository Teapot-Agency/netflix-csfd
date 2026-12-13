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

globalThis.ncsfdCacheKey = (title) => 'v2:' + globalThis.ncsfdNormalizeTitle(title);

// Bump when matching changes: older stored entries are then shown as they are
// but count as stale, so they are fetched again in the background.
globalThis.ncsfdMatchVersion = 3;
