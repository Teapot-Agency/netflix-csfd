// Pure parsers for ČSFD HTML. No DOM: MV3 service workers have no DOMParser,
// and keeping this pure lets Node tests run it against saved pages.

import './normalize.js';

export const CSFD_BASE = 'https://www.csfd.cz';

const ENTITIES = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', '#39': "'" };

export function decodeEntities(text) {
  return text
    .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(+n))
    .replace(/&#x([0-9a-f]+);/gi, (_, n) => String.fromCodePoint(parseInt(n, 16)))
    .replace(/&([a-z0-9#]+);/gi, (m, name) => ENTITIES[name] ?? m);
}

// One implementation for content script and service worker, see normalize.js.
export const normalizeTitle = (title) => globalThis.ncsfdNormalizeTitle(title);
export const cacheKey = globalThis.ncsfdCacheKey;
export const MATCH_VERSION = globalThis.ncsfdMatchVersion;

// Anubis "Making sure you're not a bot" page. The extension never solves it;
// the user's own visit to csfd.cz does, and its cookie then covers our requests.
export function isBotChallenge(html) {
  return html.includes('anubis_challenge') || html.includes("Making sure you&#39;re not a bot");
}

export function searchUrl(query) {
  return `${CSFD_BASE}/hledat/?q=${encodeURIComponent(query)}`;
}

export function movieUrl(id) {
  return `${CSFD_BASE}/film/${id}/prehled/`;
}

function sectionHtml(html, cls) {
  const start = html.indexOf(`class="box ${cls}"`);
  if (start === -1) return '';
  const next = html.slice(start + 1).search(/class="box main-[a-z]+"/);
  return next === -1 ? html.slice(start) : html.slice(start, start + 1 + next);
}

const COLORS = { red: 'good', blue: 'average', grey: 'bad', lightgrey: 'unknown' };

function parseArticles(section, kind) {
  return section
    .split('<article')
    .slice(1)
    .map((article) => {
      const link = article.match(/<a href="(\/film\/(\d+)[^"]*)" class="film-title-name">([^<]+)<\/a>/);
      if (!link) return null;
      const year = article.match(/class="film-title-info"><span class="info">\((\d{4})/);
      const color = article.match(/icon-rounded-square ([a-z]+)/);
      const type = article.match(/class="film-title-info">.*?<span class="info">\(([^)\d][^)]*)\)<\/span>/s);
      return {
        id: +link[2],
        title: decodeEntities(link[3]).trim(),
        year: year ? +year[1] : null,
        color: COLORS[color?.[1]] ?? 'unknown',
        kind,
        type: type ? type[1] : kind === 'movie' ? 'film' : 'seriál',
        url: CSFD_BASE + link[1]
      };
    })
    .filter(Boolean);
}

// Search results, movies first, then series, in ČSFD's own relevance order.
export function parseSearch(html) {
  return [
    ...parseArticles(sectionHtml(html, 'main-movies'), 'movie'),
    ...parseArticles(sectionHtml(html, 'main-series'), 'series')
  ];
}

function parseJsonLd(html) {
  const re = /<script type="application\/ld\+json">([\s\S]*?)<\/script>/g;
  for (const m of html.matchAll(re)) {
    try {
      const data = JSON.parse(m[1]);
      if (['Movie', 'TVSeries', 'TVSeason', 'TVEpisode'].includes(data['@type'])) return data;
    } catch {
      // ignore malformed blocks
    }
  }
  return null;
}

// Movie overview page: rating, votes, Czech name and every alternative name (original, SK, EN...).
export function parseMovie(html) {
  const ld = parseJsonLd(html);
  const avg = html.match(/class="film-rating-average">\s*(\d+)\s*%/);
  const rating = avg ? +avg[1] : ld?.aggregateRating ? Math.round(ld.aggregateRating.ratingValue) : null;
  const pageColor = html.match(/class="page-content page-([a-z]+)"/);
  const names = [...html.matchAll(/class="flag"[^>]*\/>\s*([^<\n]+)/g)].map((m) => decodeEntities(m[1]).trim());
  const h1 = html.match(/<h1>\s*([^<]+?)\s*</);
  const title = decodeEntities(ld?.name ?? h1?.[1] ?? '').trim();
  return {
    title,
    names: [...new Set([title, ...names].filter(Boolean))],
    year: ld?.dateCreated ? +ld.dateCreated : null,
    rating,
    votes: ld?.aggregateRating?.ratingCount ?? null,
    color: { red: 'good', blue: 'average', grey: 'bad', lightgrey: 'unknown' }[pageColor?.[1]] ?? 'unknown'
  };
}

// Order in which to open search hits for a Netflix title. ČSFD lists films and
// series in separate blocks, each by relevance, and its titles are Czech, so a
// result named exactly like the Netflix title is often an obscure namesake
// ("Friends" 2004, no rating) of the real thing ("Přátelé" 1994, series).
// Hits that have a rating go first, the block order and ČSFD order kept within;
// single episodes and seasons are never what a Netflix tile means.
const SKIP_TYPES = new Set(['epizoda', 'série']);

// Order: rated hits titled exactly like the Netflix title, other rated hits,
// unrated exact namesakes, the rest. So "Arcane" (the rated series, listed
// after seven films) beats rated films that only contain the word, while an
// unrated namesake film still loses to a rated series ("Friends" → Přátelé,
// whose search title is Czech).
export function rankCandidates(results, max = 3, netflixTitle = null) {
  const usable = results.filter((r) => !SKIP_TYPES.has(r.type));
  const wanted = netflixTitle ? normalizeTitle(netflixTitle) : null;
  const exact = (r) => wanted !== null && normalizeTitle(r.title) === wanted;
  const rank = (r) => (r.color === 'unknown' ? 2 : 0) + (exact(r) ? 0 : 1);
  return usable
    .map((r, i) => ({ r, i }))
    .sort((a, b) => rank(a.r) - rank(b.r) || a.i - b.i)
    .map(({ r }) => r)
    .slice(0, max);
}

const nearYear = (a, b) => a != null && b != null && Math.abs(a - b) <= 1;

// HBO Max says whether a tile is a film or a series, and sometimes its year.
// Hits of that kind and year go first. Without a year several namesakes have to
// be opened and compared by votes: ČSFD's own first hits (it lists the known
// film first, under its Czech name) plus those titled exactly like the tile.
// One hit of the other kind stays as a last guess.
export function kindCandidates(results, title, kind, year = null) {
  const usable = results.filter((r) => !SKIP_TYPES.has(r.type));
  const own = kind === 'other' ? usable : usable.filter((r) => r.kind === kind);
  const rated = own.filter((r) => r.color !== 'unknown');
  const wanted = normalizeTitle(title);
  const picked = new Set([
    ...(year ? own.filter((r) => nearYear(r.year, year)).slice(0, 3) : []),
    ...rated.slice(0, 3),
    ...rated.filter((r) => normalizeTitle(r.title) === wanted).slice(0, 2),
    ...own.slice(0, 1),
    ...usable.filter((r) => !own.includes(r)).slice(0, 1)
  ]);
  return [...picked].slice(0, 6);
}

// Specials that borrow the name of a film or series but are not it.
const COMPANION = /\b(fireplace|yule log|podcast|ambient video|trailer)\b/;

// Is a hit whose names differ from the tile's still worth showing as a guess?
// At least half of the words must be shared: "Ted Bundy: A Faking It Special"
// for "Faking It: Ted Bundy" is, "Perfume: The Story of a Murderer" for
// "A Story of Derry" is not.
function plausible(title, names) {
  const wanted = normalizeTitle(title);
  const words = new Set(wanted.split(' '));
  return names.map(normalizeTitle).some((name) => {
    const companion = wanted.match(COMPANION)?.[0];
    if (companion && !name.includes(companion)) return false;
    const other = new Set(name.split(' '));
    const shared = [...words].filter((w) => other.has(w)).length;
    return (2 * shared) / (words.size + other.size) >= 0.5;
  });
}

// Which opened page is the tile? `opened`: [{ result, names, sameName, sameKind }].
// Sure when the year fits, or when one namesake has far more votes than others.
// Null when nothing opened looks like the tile: no rating beats a wrong one.
export function chooseOpened(opened, title, year = null) {
  const named = opened.filter((o) => o.sameName && o.sameKind);
  const exact = year ? named.find((o) => nearYear(o.result.year, year)) : null;
  if (exact) return { ...exact.result, confident: true };

  const guess = (o) => ({ ...o.result, confident: false });
  const yearOk = (o, by) => !year || (o.result.year != null && Math.abs(o.result.year - year) <= by);
  const byVotes = named.filter((o) => yearOk(o, 3)).sort((a, b) => (b.result.votes ?? 0) - (a.result.votes ?? 0));
  if (byVotes.length) {
    const [first, second] = byVotes.map((o) => o.result.votes ?? 0);
    const clear = byVotes.length === 1 || first >= 20 * Math.max(second, 1);
    return { ...byVotes[0].result, confident: !year && clear };
  }
  const other =
    opened.find((o) => o.sameName && yearOk(o, 1)) ??
    opened.find((o) => yearOk(o, 1) && plausible(title, o.names));
  return other ? guess(other) : null;
}

// Back-compat helper used by tests: the hit we try first.
export function pickCandidate(results) {
  return rankCandidates(results)[0] ?? null;
}

// Search queries to try in turn. ČSFD finds nothing for long "Series: Subtitle"
// names, but finds the subtitle or the part before the colon.
export function searchQueries(netflixTitle) {
  const title = netflixTitle.trim();
  const queries = [title];
  const colon = title.indexOf(':');
  if (colon > 0) {
    const after = title.slice(colon + 1).trim();
    const before = title.slice(0, colon).trim();
    if (after) queries.push(after);
    if (before) queries.push(before);
  }
  return [...new Set(queries)];
}

export function namesMatch(movie, netflixTitle) {
  const wanted = normalizeTitle(netflixTitle);
  return movie.names.some((n) => normalizeTitle(n) === wanted);
}
