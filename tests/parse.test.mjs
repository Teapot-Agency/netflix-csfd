import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  isBotChallenge,
  namesMatch,
  normalizeTitle,
  parseMovie,
  parseSearch,
  pickCandidate,
  rankCandidates,
  searchQueries
} from '../src/csfd-parse.js';
import { searchMock } from './fixtures/search.mjs';
import { movieMock } from './fixtures/movie1.mjs';

const anubis = readFileSync(new URL('./fixtures/anubis.html', import.meta.url), 'utf8');

test('normalizeTitle strips case, diacritics and punctuation', () => {
  assert.equal(normalizeTitle('Na špatné straně'), 'na spatne strane');
  assert.equal(normalizeTitle('The Man from U.N.C.L.E.'), 'the man from u n c l e');
  assert.equal(normalizeTitle('Pride &amp; Prejudice'), 'pride and prejudice');
});

test('parseSearch reads movies and series in order', () => {
  const results = parseSearch(searchMock);
  assert.ok(results.length > 5);
  assert.deepEqual(
    { id: results[0].id, title: results[0].title, year: results[0].year, color: results[0].color, kind: results[0].kind },
    { id: 9499, title: 'Matrix', year: 1999, color: 'good', kind: 'movie' }
  );
  assert.equal(results[0].url, 'https://www.csfd.cz/film/9499-matrix/prehled/');
  assert.ok(results.some((r) => r.kind === 'series'));
});

test('parseSearch reads the result type', () => {
  const results = parseSearch(searchMock);
  assert.equal(results[0].type, 'film');
  assert.ok(results.some((r) => r.type === 'epizoda'));
  assert.ok(results.some((r) => r.type === 'seriál'));
});

test('rankCandidates puts rated hits first and skips episodes', () => {
  // Shape of ČSFD's answer for "Friends": an unrated namesake film ranks above the series.
  const hit = (id, color, kind, type) => ({ id, color, kind, type });
  const results = [
    hit(1, 'good', 'movie', 'film'), // Kamarád taky rád
    hit(2, 'unknown', 'movie', 'film'), // Friends (2004)
    hit(3, 'good', 'series', 'seriál'), // Přátelé
    hit(4, 'average', 'series', 'epizoda')
  ];
  assert.deepEqual(rankCandidates(results).map((r) => r.id), [1, 3, 2]);
  assert.equal(pickCandidate([]), null);
});

test('rankCandidates puts a rated exact title first (Arcane)', () => {
  // ČSFD lists seven films before the series for "Arcane".
  const hit = (id, title, color, type = 'film') => ({ id, title, color, type });
  const results = [
    hit(1, 'Arcane', 'unknown'),
    hit(2, 'Tobias and the Arcane Merchant', 'unknown'),
    hit(3, 'Corto Maltese : La cour secrète des Arcanes', 'average'),
    hit(4, "L'arcano incantatore", 'good'),
    hit(5, 'Arcane', 'good', 'seriál'),
    hit(6, 'Arcane - Season 2', 'good', 'série')
  ];
  assert.deepEqual(rankCandidates(results, 3, 'Arcane').map((r) => r.id), [5, 3, 4]);
  // Friends: no rated hit is titled "Friends", the unrated namesake stays behind.
  const friends = [hit(1, 'Kamarád taky rád', 'good'), hit(2, 'Friends', 'unknown'), hit(3, 'Přátelé', 'good', 'seriál')];
  assert.deepEqual(rankCandidates(friends, 3, 'Friends').map((r) => r.id), [1, 3, 2]);
});

test('searchQueries splits long "Series: Subtitle" names', () => {
  assert.deepEqual(searchQueries('Oblivion'), ['Oblivion']);
  assert.deepEqual(searchQueries('The Hunger Games: The Ballad of Songbirds and Snakes'), [
    'The Hunger Games: The Ballad of Songbirds and Snakes',
    'The Ballad of Songbirds and Snakes',
    'The Hunger Games'
  ]);
});

test('parseMovie reads rating, votes and alternative names', () => {
  const movie = parseMovie(movieMock);
  assert.equal(movie.title, 'Na špatné straně');
  assert.equal(movie.rating, 72);
  assert.equal(movie.votes, 8007);
  assert.equal(movie.year, 2018);
  assert.equal(movie.color, 'good');
  assert.ok(movie.names.includes('Dragged Across Concrete'));
  assert.ok(namesMatch(movie, 'Dragged Across Concrete'));
  assert.ok(!namesMatch(movie, 'Zodiac'));
});

test('isBotChallenge spots the Anubis page only', () => {
  assert.ok(isBotChallenge(anubis));
  assert.ok(!isBotChallenge(searchMock));
  assert.ok(!isBotChallenge(movieMock));
});

test('cacheKey is shared by service worker and content script', async () => {
  const { cacheKey } = await import('../src/csfd-parse.js');
  assert.equal(cacheKey('Gangs of New York!'), 'v2:gangs of new york');
  assert.equal(globalThis.ncsfdCacheKey('Pride & Prejudice'), cacheKey('Pride and Prejudice'));
});
