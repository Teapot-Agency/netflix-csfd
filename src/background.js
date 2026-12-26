import {
  cacheKey,
  chooseOpened,
  MATCH_VERSION,
  isBotChallenge,
  kindCandidates,
  movieUrl,
  namesMatch,
  parseMovie,
  parseSearch,
  rankCandidates,
  searchQueries,
  searchUrl
} from './csfd-parse.js';

const DAY = 24 * 60 * 60 * 1000;
// Ratings move slowly. A fresh entry is shown as is; an older one is still
// shown at once and refreshed in the background; past MAX_AGE it is dropped.
const FRESH_FOUND = 14 * DAY;
const FRESH_MISSING = 3 * DAY;
const MAX_AGE = 180 * DAY;

// A few requests at a time, each start at least MIN_GAP_MS after the previous
// one: at ~300 ms per ČSFD page that is a screen of tiles in seconds, while the
// rate stays at a handful of requests per second.
const MAX_PARALLEL = 4;
const MIN_GAP_MS = 150;
const REQUEST_TIMEOUT_MS = 12 * 1000;
const VERIFY_PAUSE_MS = 30 * 1000; // after a bot check, stop asking for a while
const RATE_LIMIT_PAUSE_MS = 10 * 1000; // after HTTP 429

class VerifyNeeded extends Error {}

let blockedUntil = 0;
let pausedUntil = 0;
let active = 0;
let lastStart = 0;
let pumpTimer = null;
const inFlight = new Map();

// Three lanes, served in order:
//  movie - a movie page whose title already has its search done; finishing it
//          puts a badge on screen sooner than starting another title
//  high  - tiles on screen
//  low   - tiles off screen (a whole search grid to sort) and stale refreshes
const lanes = { movie: [], high: [], low: [] };

function fetchCsfd(url, lane) {
  return new Promise((resolve, reject) => {
    lanes[lane].push({ url, resolve, reject });
    pump();
  });
}

function nextJob() {
  return lanes.movie.shift() ?? lanes.high.shift() ?? lanes.low.shift();
}

function pump() {
  while (active < MAX_PARALLEL) {
    if (!lanes.movie.length && !lanes.high.length && !lanes.low.length) return;
    if (Date.now() < blockedUntil) {
      for (const lane of Object.values(lanes)) {
        for (const job of lane.splice(0)) job.reject(new VerifyNeeded());
      }
      return;
    }
    const wait = Math.max(lastStart + MIN_GAP_MS, pausedUntil) - Date.now();
    if (wait > 0) {
      pumpTimer ??= setTimeout(() => {
        pumpTimer = null;
        pump();
      }, wait);
      return;
    }
    const job = nextJob();
    active++;
    lastStart = Date.now();
    run(job.url)
      .then(job.resolve, job.reject)
      .finally(() => {
        active--;
        pump();
      });
  }
}

async function run(url) {
  if (Date.now() < blockedUntil) throw new VerifyNeeded();
  const res = await fetch(url, { credentials: 'include', signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS) });
  const html = await res.text();
  if (isBotChallenge(html)) {
    blockedUntil = Date.now() + VERIFY_PAUSE_MS;
    throw new VerifyNeeded();
  }
  if (res.status === 429) pausedUntil = Date.now() + RATE_LIMIT_PAUSE_MS;
  if (!res.ok) throw new Error(`ČSFD HTTP ${res.status}`);
  return html;
}

function toResult(hit, movie, confident) {
  return {
    status: 'ok',
    id: hit.id,
    url: hit.url,
    title: movie.title || hit.title,
    year: movie.year ?? hit.year,
    rating: movie.rating,
    votes: movie.votes,
    color: movie.color !== 'unknown' ? movie.color : hit.color,
    confident
  };
}

async function search(title, lane) {
  for (const query of searchQueries(title)) {
    const results = parseSearch(await fetchCsfd(searchUrl(query), lane));
    if (results.length) return results;
  }
  return [];
}

async function lookup(title, titleId, kind, year, lane) {
  const match = globalThis.ncsfdKnownMatch(titleId);
  if (match) {
    const url = movieUrl(match.id);
    const movie = parseMovie(await fetchCsfd(url, lane));
    if (!movie.title) throw new Error('ČSFD nevrátilo detail filmu');
    return toResult({ ...match, color: 'unknown', url }, movie, true);
  }

  const results = await search(title, lane);
  if (kind) return lookupKind(results, title, kind, year);

  const candidates = rankCandidates(results, 3, title);
  if (!candidates.length) return { status: 'missing' };

  // Open hits in ČSFD's order and stop at the first whose names include the
  // tile's title; usually that is the first one, so one page fetch.
  let fallback = null;
  for (const hit of candidates) {
    const movie = parseMovie(await fetchCsfd(movieUrl(hit.id), 'movie'));
    const result = toResult(hit, movie, namesMatch(movie, title));
    if (result.confident) return result;
    fallback ??= result;
  }
  return fallback;
}

// HBO Max: compare namesakes, and stop early once the choice is certain.
const FAMOUS_VOTES = 20000;

async function lookupKind(results, title, kind, year) {
  const opened = [];
  for (const hit of kindCandidates(results, title, kind, year)) {
    const movie = parseMovie(await fetchCsfd(movieUrl(hit.id), 'movie'));
    const sameName = namesMatch(movie, title);
    const result = toResult(hit, movie, false);
    const sameKind = kind === 'other' || hit.kind === kind;
    opened.push({ result, names: movie.names, sameName, sameKind });
    if (!sameName || !sameKind) continue;
    if (year ? Math.abs((result.year ?? 0) - year) <= 1 : result.votes >= FAMOUS_VOTES) break;
  }
  return chooseOpened(opened, title, year) ?? { status: 'missing' };
}

// Fetch from ČSFD and store. Errors and bot checks are not stored, so the next
// view of the tile tries again.
function refresh(key, title, titleId, kind, year, lane) {
  if (inFlight.has(key)) return inFlight.get(key);
  const job = (async () => {
    try {
      const data = await lookup(title, titleId, kind, year, lane);
      const fresh = data.status === 'ok' ? FRESH_FOUND : FRESH_MISSING;
      const now = Date.now();
      // Content scripts watch storage, so every open tab gets this too.
      await chrome.storage.local.set({ [key]: { data, saved: now, expires: now + fresh, match: MATCH_VERSION } });
      return data;
    } catch (err) {
      if (err instanceof VerifyNeeded) return { status: 'verify' };
      console.warn('[netflix-csfd]', title, err);
      return {
        status: 'error',
        reason: err?.name === 'TimeoutError' ? 'ČSFD neodpovedá' : String(err?.message ?? err)
      };
    } finally {
      inFlight.delete(key);
    }
  })();
  inFlight.set(key, job);
  return job;
}

async function getRating(title, titleId, kind, year, lane) {
  const key = cacheKey(title, titleId, kind, year);
  if (key.endsWith(':')) return { status: 'missing' };

  const cached = (await chrome.storage.local.get(key))[key];
  if (cached) {
    // Stale (old, or matched by an older version): show it, refresh quietly.
    if (cached.expires <= Date.now() || cached.match !== MATCH_VERSION) refresh(key, title, titleId, kind, year, 'low');
    return cached.data;
  }
  return refresh(key, title, titleId, kind, year, lane);
}

chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
  if (msg?.type === 'csfd-rating' && typeof msg.title === 'string') {
    const lane = msg.priority === 'low' ? 'low' : 'high';
    getRating(msg.title, msg.titleId, ['movie', 'series', 'other'].includes(msg.kind) ? msg.kind : null, Number.isInteger(msg.year) ? msg.year : null, lane).then(sendResponse, (err) =>
      sendResponse({ status: 'error', reason: String(err?.message ?? err) })
    );
    return true; // async response
  }
  if (msg?.type === 'csfd-clear-cache') {
    chrome.storage.local.clear().then(() => sendResponse({ ok: true }));
    return true;
  }
  return false;
});

// Housekeeping: drop 0.1.0 entries (prefix "t:", they preferred wrong
// exact-title hits) and anything older than MAX_AGE.
async function cleanCache() {
  const all = await chrome.storage.local.get(null);
  const now = Date.now();
  const old = Object.entries(all)
    .filter(([k, v]) => k.startsWith('t:') || (k.startsWith('v2:') && now - (v?.saved ?? now) > MAX_AGE))
    .map(([k]) => k);
  if (old.length) await chrome.storage.local.remove(old);
}

chrome.runtime.onInstalled.addListener(cleanCache);
chrome.runtime.onStartup.addListener(cleanCache);
