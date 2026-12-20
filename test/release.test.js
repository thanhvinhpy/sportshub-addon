import test from 'node:test';
import assert from 'node:assert/strict';
import worker, { makeId, parseId } from '../src/index.js';
import { recentSnapshot, retainOnOutage } from '../src/cache-policy.js';

const encode = data => 'sh_' + Buffer.from(JSON.stringify(data)).toString('base64url');
const get = path => worker.fetch(new Request('https://example.test/' + path), {});

test('saved v1 cards retain their original meta and playback ID', async () => {
  const id = encode({ v: 1, name: 'Montréal vs Toronto', sport: 'hockey', sources: [] });
  const { meta } = await (await get('meta/tv/' + id + '.json')).json();
  assert.equal(meta.id, id);
  assert.equal(meta.behaviorHints.defaultVideoId, id);
  assert.equal(meta.name, 'Montréal vs Toronto');
  const result = await get('stream/tv/' + id + '.json?diagnostics=1');
  assert.equal(result.status, 200);
  assert.equal((await result.json()).selection.knownSources, 0);
});

test('short cards preserve routing, Unicode and start times without provider posters', () => {
  const sources = [{ provider: 'nuvio', id: 'a', viaAio: true }];
  const event = { name: 'Montréal', start: 123, poster: 'https://example.test/poster' };
  const id = makeId({ ...event, sourceIds: sources });
  assert.ok(id.length < encode({ v: 1, sources, ...event }).length);
  assert.deepEqual(parseId(id), { v: 2, sources, name: event.name, start: 123 });
});

test('invalid encodings and malformed source references fail before discovery', async () => {
  for (const id of ['sh_%ZZ', encode({ v: 3 }), encode({ v: 2, r: ['ab'] }),
    encode({ v: 1, sources: [{ provider: 'a', id: 1 }] })]) {
    assert.equal((await get('stream/tv/' + id + '.json')).status, 400);
  }
  assert.equal(parseId('sh_' + 'a'.repeat(65536)), null);
});

test('only a complete outage can restore a recent snapshot', () => {
  const previous = { refreshedAt: 100, events: [{}] };
  assert.equal(recentSnapshot(previous, 300100), null);
  assert.equal(recentSnapshot(previous, 300099), previous);
  assert.equal(retainOnOutage(2, 1, 0, previous), false);
  assert.equal(retainOnOutage(2, 2, 0, previous), true);
  assert.equal(retainOnOutage(0, 0, 0, previous), false);
});

import { liveCatalogEvents } from '../src/live-catalog.js';

test('a slow catalog cannot hide verified games from a cold Home request', async t => {
  let unblock;
  const held = new Promise(resolve => { unblock = resolve; });
  let checks = 0;
  t.mock.method(globalThis, 'fetch', async input => {
    const url = new URL(input);
    if (url.hostname === 'slow.test') await held;
    if (url.pathname.includes('/stream/')) {
      checks++;
      return Response.json({ streams: [{ name: 'English', url: 'https://video.test/game.mp4' }] });
    }
    return Response.json({ metas: url.hostname === 'slow.test' ? [] :
      [{ id: 'game', name: 'LIVE: UFC 400: Smith vs Jones' }] });
  });
  const writes = [], jobs = [];
  const options = {
    cache: { async match() {}, async put(key, value) { writes.push(await value.json()); } },
    origin: 'https://cold-home.test', waitForLiveChecks: true,
    waitUntil: task => jobs.push(task), deadline: performance.now() + 2300
  };
  const env = { NUVIO_MANIFEST_URL: 'https://quick.test/manifest.json',
    CNC_MANIFEST_URL: 'https://slow.test/manifest.json', SPORTHUB_CHECK_SCOREBOARD_STREAMS: 'true' };
  try {
    const result = await liveCatalogEvents({ fixtures: [] }, env, [], options, Date.now());
    assert.deepEqual(result.map(event => event.name), ['UFC 400: Smith vs Jones']);
    assert.equal(writes.length, 0);
  } finally {
    unblock();
    await Promise.all(jobs);
  }
  assert.equal(checks, 1);
  assert.equal(writes.length, 1);
  assert.equal(writes[0].events.length, 1);
});

test('catalog extras return a complete first page and no repeated lookups for pagination', async t => {
  let calls = 0;
  t.mock.method(globalThis, 'fetch', async () => {
    calls++;
    return Response.json({ events: [] });
  });
  const catalog = path => worker.fetch(new Request('https://example.test/catalog/tv/' + path),
    { SPORTHUB_CATALOGS: 'live_now' });
  for (const page of ['live_now/skip=100.json', 'live_now.json?skip=20']) {
    assert.deepEqual(await (await catalog(page)).json(), { metas: [] });
  }
  assert.equal((await catalog('upcoming_today/skip=1.json')).status, 404);
  assert.equal(calls, 0);
  assert.equal((await catalog('live_now/genre=All&skip=0.json')).status, 200);
  assert.ok(calls > 0);
});

test('duplicate source references leave room for a working alternative', async () => {
  const ref = id => ({ provider: 'PP', viaAio: true, id });
  const id = makeId({ name: 'Test', sourceIds: ['first','first','first','backup'].map(ref) });
  const calls = [];
  const response = await worker.fetch(new Request('https://example.test/stream/tv/' + id + '.json'), {
    AIOSTREAMS_MANIFEST_URL: 'https://example.test/manifest.json',
    FETCH_AIOSTREAMS: async url => {
      calls.push(url);
      const link = 'https://media.test/video.mp4';
      return Response.json({ streams: url.includes('backup') ?
        [{name:'Spanish 1080p', url:link}, {name:'English 1080p', url:link}] : [] });
    }, SPORTHUB_STREAM_LANGUAGES: 'english'
  });
  assert.equal((await response.json()).streams.length, 1);
  assert.equal(calls.length, 2);
});

import { eventFrom, matchesCatalog } from '../src/event-matching.js';

test('generic NBA listings are excluded while real games survive', () => {
  const card = name => eventFrom({ id: 'nuvio_sport_1', name, league: 'NBA', releaseInfo: 'LIVE' }, 'NUVIO');
  assert.equal(card('NBA'), null);
  assert.equal(card('NBA HD'), null);
  assert.equal(card('Toronto vs Boston').sport, 'basketball');
});

import { catalogs } from '../docs/catalogs.js';

test('UEFA matches appear in soccer and the correct competition only', () => {
  for (const [league, expected] of [['UEFA Conference League','conference_league'],
    ['UEFA Europa Conference League','conference_league'], ['UEFA Europa League','europa_league']]) {
    const card = eventFrom({ id: 'nuvio_sport_1', name: 'AFC Ajax vs Getafe',
      description: 'LIVE\nCompetition: ' + league }, 'NUVIO');
    assert.equal(card.sport, 'soccer');
    const matches = id => matchesCatalog(card, catalogs.find(row => row.id === id));
    assert.ok(matches('league_' + expected));
    assert.ok(matches('sport_soccer'));
    assert.ok(!matches('sport_other'));
    assert.ok(!matches('league_' + (expected === 'conference_league' ? 'europa_league' : 'conference_league')));
  }
});
