import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cacheKey, chooseOpened, kindCandidates } from '../src/csfd-parse.js';

const uuid = '93ba22b1-833e-47ba-ae94-8ee7b9eefa9a';

test('HBO Max title is read from the isolates in the aria-label', () => {
  const label = '\u2066\u2068\u2068Harry Potter and the Philosopher\'s Stone\u2069\u2069. \u20681 of 20\u2069. \u2068\u2068New\u2069\u2069\u2069';
  assert.equal(globalThis.ncsfdHboTitle(label), "Harry Potter and the Philosopher's Stone");
  assert.equal(globalThis.ncsfdHboTitle('\u2068The Hobbit: An Unexpected Journey Extended Edition\u2069'), 'The Hobbit: An Unexpected Journey');
  assert.equal(globalThis.ncsfdHboTitle('no isolates'), null);
  assert.equal(globalThis.ncsfdHboTitle(null), null);
});

test('HBO Max link gives ID and kind; sport and videos are ignored', () => {
  assert.deepEqual(globalThis.ncsfdHboTile(`/movie/${uuid}`), { id: `hbo:${uuid}`, kind: 'movie' });
  assert.deepEqual(globalThis.ncsfdHboTile(`/show/${uuid}?x=1`), { id: `hbo:${uuid}`, kind: 'series' });
  assert.equal(globalThis.ncsfdHboTile(`/mini-series/${uuid}`).kind, 'series');
  assert.equal(globalThis.ncsfdHboTile(`/standalone/${uuid}`).kind, 'other');
  assert.equal(globalThis.ncsfdHboTile(`/sport/${uuid}`), null);
  assert.equal(globalThis.ncsfdHboTile(`/video/watch/${uuid}`), null);
});

test('film and series of the same name have separate cache keys, Netflix keys are unchanged', () => {
  assert.equal(cacheKey('From'), 'v2:from');
  assert.equal(cacheKey('From', `hbo:${uuid}`, 'movie'), 'v2:hbo2:movie::from');
  assert.equal(cacheKey('From', `hbo:${uuid}`, 'series'), 'v2:hbo2:series::from');
  assert.equal(cacheKey('Dune', '81199139'), 'v2:netflix:81199139:236957');
  assert.equal(cacheKey('Dune', 'hbo:e7dc7b3a-a494-4ef1-8107-f4308aa6bbf7', 'movie'), 'v2:hbo:e7dc7b3a-a494-4ef1-8107-f4308aa6bbf7:236957');
});

test('year is read after the title only', () => {
  assert.equal(globalThis.ncsfdHboYear('\u2068The Batman\u2069. \u2068Released in 2022\u2069'), 2022);
  assert.equal(globalThis.ncsfdHboYear('\u2068Blade Runner 2049\u2069. \u20683 of 20\u2069'), null);
});

// The Batman / The Dark Knight as ČSFD returned them on 26. 12. 2026.
const hit = (id, title, year, color, kind = 'movie') => ({ id, title, year, color, kind, type: 'x' });
const batman = [
  hit(1, 'Batman', 2022, 'good'), hit(2, 'The Batman', 1943, 'average'), hit(3, 'Batman', 1989, 'good'),
  hit(4, 'Batman', 1966, 'good'), hit(5, 'Batman vítězí', 2004, 'average', 'series')
];

test('hits of the right kind and year are opened first', () => {
  assert.equal(kindCandidates(batman, 'The Batman', 'movie', 2022)[0].id, 1);
  assert.equal(kindCandidates(batman, 'The Batman', 'series')[0].id, 5);
  assert.ok(kindCandidates(batman, 'The Batman', 'movie').some((r) => r.id === 1));
});

const page = (id, year, votes, names = ['X'], sameName = true, sameKind = true) => ({
  result: { id, year, votes }, names, sameName, sameKind
});
const pick = (opened, title = 'X', year = null) => {
  const r = chooseOpened(opened, title, year);
  return r && [r.id, r.confident];
};

test('year decides, otherwise votes; an unclear choice is only a guess', () => {
  const pages = [page(2, 1943, 300), page(1, 2022, 30000)];
  assert.deepEqual(pick(pages, 'X', 1943), [2, true]);
  assert.deepEqual(pick(pages), [1, true]);
  assert.deepEqual(pick([page(1, 2017, 2600), page(2, 2024, 257)]), [1, false]); // Thelma
  assert.deepEqual(pick([page(1, 1995, 9000)], 'X', 2021), null); // only a namesake of another year
  assert.deepEqual(pick([page(1, 2001, 90000, ['X'], true, false)]), [1, false]);
  assert.equal(pick([]), null);
});

test('an unrelated hit is not shown as a guess', () => {
  const other = (year, names) => [page(1, year, 100, names, false)];
  assert.equal(pick(other(2006, ['Parfém', 'Perfume: The Story of a Murderer']), 'A Story of Derry', 2026), null);
  assert.equal(pick(other(2019, ['Game of Thrones: The Last Watch']), 'Game of Thrones: Fireplace'), null);
  assert.equal(pick(other(2026, ['Harry Potter']), 'Harry Potter: The Official Series Podcast'), null);
  assert.deepEqual(pick(other(2021, ['Ted Bundy: A Faking It Special']), 'Faking It: Ted Bundy', 2021), [1, false]);
});
