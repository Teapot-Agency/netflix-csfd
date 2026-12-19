import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cacheKey, movieUrl } from '../src/csfd-parse.js';

test('Dune uses its verified Netflix ID and ignores the old namesake rating', async (t) => {
  const href = '/search?q=action&suggestionId=Video%3A70280859&jbv=81199139';
  const netflixId = globalThis.ncsfdNetflixId(href);
  assert.equal(netflixId, '81199139');
  assert.equal(globalThis.ncsfdNetflixId('/watch/81199139?trackId=123'), netflixId);
  assert.equal(globalThis.ncsfdNetflixId('/title/81199139'), netflixId);
  assert.equal(globalThis.ncsfdNetflixId('/search?suggestionId=Video%3A70280859'), null);
  assert.equal(globalThis.ncsfdNetflixId('https://example.com/?jbv=81199139'), null);

  const oldKey = cacheKey('Dune');
  const duneKey = cacheKey('Dune', netflixId);
  assert.notEqual(duneKey, oldKey);
  assert.equal(duneKey, cacheKey('Duna', netflixId));
  assert.equal(cacheKey('Dune', '70280859'), oldKey);

  const oldRating = { status: 'ok', year: 1984, rating: 68 };
  const entries = {
    [oldKey]: { data: oldRating, expires: Date.now() + 60_000, match: globalThis.ncsfdMatchVersion }
  };
  let onMessage;
  t.mock.method(globalThis, 'fetch', async (url) => {
    assert.equal(url, movieUrl(236957));
    return new Response(`<script type="application/ld+json">
      {"@type":"Movie","name":"Duna","dateCreated":"2021","aggregateRating":{"ratingValue":82}}
      </script><div class="page-content page-red"></div>`);
  });
  const register = { addListener() {} };
  globalThis.chrome = {
    runtime: {
      onMessage: { addListener: (listener) => { onMessage = listener; } },
      onInstalled: register,
      onStartup: register
    },
    storage: {
      local: {
        get: async (key) => ({ [key]: entries[key] }),
        set: async (update) => Object.assign(entries, update)
      }
    }
  };
  t.after(() => { delete globalThis.chrome; });
  await import('../src/background.js');

  const request = (id) => new Promise((resolve) => {
    assert.equal(onMessage({ type: 'csfd-rating', title: 'Dune', netflixId: id }, {}, resolve), true);
  });
  const result = await request(netflixId);
  assert.equal(result.year, 2021);
  assert.equal(result.rating, 82);
  assert.equal(result.url, movieUrl(236957));
  assert.equal(result.confident, true);
  assert.deepEqual(entries[duneKey].data, result);
  assert.deepEqual(await request(netflixId), result);
  assert.deepEqual(await request('70280859'), oldRating);
  assert.equal(globalThis.fetch.mock.callCount(), 1);
});
