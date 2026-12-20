import test from 'node:test';
import assert from 'node:assert/strict';
import { loadFixtures, matchupPoster, postedScheduleFixtures } from '../src/fixtures.js';
import { eventFrom } from '../src/index.js';
import { fetchApiSports, fetchPwhl } from '../src/metadata-sources.js';

test('fixture cache reuses the snapshot and retains fixtures after throttling', async t => {
  t.mock.method(globalThis, 'fetch', async () => new Response(null, { status: 503 }));
  const entries = new Map();
  const cache = {
    async match(request) { return entries.get(request.url)?.clone(); },
    async put(request, response) { entries.set(request.url, response.clone()); }
  };
  const now = Date.parse('2026-11-24T19:00:00Z');
  const options = { now, cache, origin: 'https://worker.test' };
  const env = { SPORTHUB_CATALOGS: 'upcoming_today' };
  const requests = [];
  let throttled = false;
  async function fetchJson(url) {
    if (!url.includes('thesportsdb.com')) return { events: [] };
    requests.push(url);
    if (throttled) throw Object.assign(new Error('HTTP 429'), { retryAfterMs: 15 * 60_000 });
    return { events: [{
      idEvent: url, strTimestamp: '2026-11-25T00:00:00Z', strHomeTeam: 'Toronto'
    }] };
  }
  const first = await loadFixtures(env, fetchJson, options);
  assert.equal(first.fixtures.filter(first.isUpcoming).length, 22);
  assert.equal(requests.length, 22);
  const second = await loadFixtures(env, fetchJson, { ...options, now: now + 60000 });
  assert.equal(second.cached, true);
  assert.equal(requests.length, 22);
  throttled = true;
  const third = await loadFixtures(env, fetchJson, { ...options, now: now + 660000 });
  assert.equal(third.cached, false);
  assert.deepEqual(third.requests, { cached: 22 });
  assert.equal(requests.length, 22);
  const limited = await loadFixtures(env, fetchJson, { ...options, now: now + 22 * 60_000 });
  assert.equal(limited.usedStale, true);
  assert.deepEqual(limited.requests, { '429': 5, deferred: 17 });
  assert.equal(limited.fixtures.filter(limited.isUpcoming).length, 22);
  assert.equal(requests.length, 27);
  const backingOff = await loadFixtures(env, fetchJson, { ...options, now: now + 33 * 60_000 });
  assert.deepEqual(backingOff.requests, { deferred: 22 });
  assert.equal(backingOff.fixtures.filter(backingOff.isUpcoming).length, 22);
  assert.equal(requests.length, 27);
  throttled = false;
  const recovered = await loadFixtures(env, fetchJson, { ...options, now: now + 44 * 60_000 });
  assert.deepEqual(recovered.requests, { ok: 22 });
  assert.equal(recovered.fixtures.filter(recovered.isUpcoming).length, 22);
  assert.equal(requests.length, 49);
  assert.ok(!requests.slice(22, 27).includes(requests[27]));
});

test('fast fixture loading returns an initial pass and serves it during a full background refresh', async t => {
  t.mock.method(globalThis, 'fetch', async () => new Response(null, { status: 503 }));
  const entries = new Map();
  const pending = [];
  const cache = {
    async match(request) { return entries.get(request.url)?.clone(); },
    async put(request, response) { entries.set(request.url, response.clone()); }
  };
  const now = Date.parse('2026-11-24T19:00:00Z');
  const options = { now, cache, origin: 'https://fast-worker.test', waitUntil: promise => pending.push(promise) };
  const env = { SPORTHUB_FAST_RESPONSES: 'true', SPORTHUB_CATALOGS: 'live_now' };
  let calls = 0;
  const refresh = Promise.withResolvers();
  const fetchJson = async url => {
    if (!url.includes('thesportsdb.com')) return { events: [] };
    if (++calls > 5) await refresh.promise;
    return { events: [] };
  };
  const initial = await loadFixtures(env, fetchJson, options);
  assert.equal(initial.partial, true);
  assert.equal(calls, 5);
  try {
    const reused = await loadFixtures(env, fetchJson, { ...options, now: now + 1000 });
    assert.equal(reused.cached, true);
    assert.equal(reused.partial, true);
  } finally {
    refresh.resolve();
  }
  await Promise.all(pending);
  const completed = await loadFixtures(env, fetchJson, { ...options, now: now + 2000 });
  assert.equal(completed.cached, true);
  assert.equal(completed.partial, undefined);
  assert.ok(calls > 5);
});

test('posted pages share one snapshot and MotoGP keeps its calendar across fixture refreshes', async t => {
  const entries = new Map();
  const cache = {
    async match(request) { return entries.get(request.url)?.clone(); },
    async put(request, response) { entries.set(request.url, response.clone()); }
  };
  const now = Date.parse('2026-11-28T13:00:00Z');
  const options = { now, cache, origin: 'https://worker.test' };
  let postedCalls = 0;
  let unavailable = true;
  t.mock.method(globalThis, 'fetch', async input => {
    const url = new URL(input);
    if (url.hostname !== 'www.whatsportson.com') return new Response(null, { status: 503 });
    postedCalls++;
    if (unavailable && url.pathname.includes('fighting')) return new Response(null, { status: 503 });
    return new Response('<script type="application/ld+json">{"@graph":[]}</script>');
  });
  await postedScheduleFixtures(undefined, options);
  assert.equal(entries.size, 0);
  unavailable = false;
  await postedScheduleFixtures(undefined, options);
  await postedScheduleFixtures(undefined, { ...options, now: now + 60_000 });
  assert.equal(postedCalls, 6);
  assert.equal(entries.size, 1);
  await postedScheduleFixtures(undefined, { ...options, now: now + 660_000 });
  assert.equal(postedCalls, 9);

  const moto = [];
  async function fetchJson(input) {
    const url = new URL(input);
    if (url.hostname !== 'api.motogp.pulselive.com') return { events: [] };
    const endpoint = url.pathname.split('/').at(-1);
    moto.push(endpoint);
    return {
      seasons: [{ year: 2026, id: 'season' }],
      events: [{ id: 'race', name: 'Grand Prix of Valencia', date_start: '2026-11-27', date_end: '2026-11-29' }],
      categories: [{ id: 'premier', name: 'MotoGP' }],
      sessions: [{ id: 'sprint', type: 'SPR', date: '2026-11-28T15:00:00Z', status: 'SCHEDULED' }]
    }[endpoint];
  }
  const first = await loadFixtures({}, fetchJson, options);
  assert.deepEqual(moto, ['seasons', 'events', 'categories', 'sessions']);
  assert.equal(first.fixtures.find(fixture => fixture.provider === 'motogp').title, 'MotoGP Valencia · Sprint');
  const refreshed = await loadFixtures({}, fetchJson, { ...options, now: now + 660_000 });
  assert.deepEqual(moto, ['seasons', 'events', 'categories', 'sessions', 'sessions']);
  assert.equal(refreshed.fixtures.find(fixture => fixture.provider === 'motogp').title, 'MotoGP Valencia · Sprint');
});

test('PWHL schedule uses official teams and artwork', async () => {
  const logo = 'https://res.cloudinary.com/pwhl-low/image/upload/v1/team.png'.replaceAll('/', '\\/');
  const game = {
    game_id: '123', date_played: '2026-11-25T00:00:00Z', game_status: '7:00 PM',
    home_team: { home_team_name: 'TORONTO SCEPTRES', home_team_logo: [{ secure_url: logo }] },
    visiting_team: { visiting_team_name: 'OTTAWA CHARGE', visiting_team_logo: [{ secure_url: logo }] }
  };
  const content = [{ schedule_block: { schedule: [{ games: [game] }] } }];
  const data = JSON.stringify({ props: { pageData: { content } } });
  const [row] = await fetchPwhl(async () => new Response(`<script id="vike_pageContext" type="application/json">${data}</script>`));
  assert.equal(row.strLeague, 'PWHL');
  assert.equal(row.strHomeTeam, 'Toronto Sceptres');
  assert.equal(row.strAwayTeam, 'Ottawa Charge');
  assert.match(row.strHomeTeamBadge, /w_240,h_240,c_limit,f_png/);
});

test('API-Sports uses its key only in the header and filters schedules', async () => {
  const hosts = [];
  const game = {
    fixture: { id: 1, date: '2026-11-24T19:00:00Z', status: { short: 'NS' } },
    league: { id: 39, name: 'Premier League' },
    teams: { home: { name: 'Arsenal' }, away: { name: 'Chelsea' } }
  };
  const result = await fetchApiSports('example-key', '2026-11-24', async (url, options) => {
    hosts.push(new URL(url).hostname);
    assert.equal(options.headers['x-apisports-key'], 'example-key');
    assert.equal(options.redirect, 'manual');
    assert.equal(url.includes('example-key'), false);
    return Response.json({ response: url.includes('/fixtures') ? [game, { ...game, league: { id: 999 } }] : [] });
  });
  assert.equal(hosts.length, 4);
  assert.equal(result.failed, false);
  assert.deepEqual(result.rows.map(row => row.strLeague), ['Premier League']);
});

test('artwork falls back to an addon logo if the metadata logo fails', async t => {
  const badge = 'https://a.espncdn.com/i/teamlogos/soccer/500/359.png';
  const source = eventFrom({
    id: 'game', name: 'Arsenal vs Chelsea', releaseInfo: 'LIVE', category: 'football',
    description: 'League: Premier League', team1: { name: 'Arsenal', logo: badge },
    team2: { name: 'Chelsea', logo: 'https://private.test/logo.png' }
  }, 'NUVIO');
  assert.equal(source.badgeA, badge);
  assert.equal(source.badgeB, '');
  const requested = [];
  t.mock.method(globalThis, 'fetch', async url => {
    requested.push(url);
    return url === badge
      ? new Response(new Uint8Array([1, 2, 3]), { headers: { 'content-type': 'image/png' } })
      : new Response(null, { status: 404 });
  });
  const poster = await matchupPoster({
    teamA: source.teamA, teamB: source.teamB, competition: 'Premier League',
    badgeA: badge.replace('359', '123'), fallbackBadgeA: source.badgeA
  });
  assert.deepEqual(requested, [badge.replace('359', '123'), badge]);
  assert.match(await poster.text(), /data:image\/png;base64,AQID/);
});

test('viewer time zone changes the calendar day and kickoff time, and Saudi fixtures are opt-in', async t => {
  t.mock.method(globalThis, 'fetch', async () => new Response(null, { status: 503 }));
  const seen = [];
  const fetchJson = async url => {
    seen.push(url);
    return { events: [] };
  };
  const now = Date.parse('2026-12-07T02:00:00Z');
  const fixture = { start: Date.parse('2026-12-07T05:30:00Z'), status: '' };
  const eastern = await loadFixtures({}, fetchJson, { now });
  assert.equal(eastern.isUpcoming(fixture), false);
  assert.match(eastern.formatTime(fixture.start), /12:30/);
  assert.ok(!seen.some(url => url.includes('/ksa.1/')));
  const riyadh = await loadFixtures({
    SPORTHUB_TIME_ZONE: 'Asia/Riyadh', SPORTHUB_CATALOGS: 'upcoming_today,sport_soccer_arabian'
  }, fetchJson, { now });
  assert.equal(riyadh.isUpcoming(fixture), true);
  assert.match(riyadh.formatTime(fixture.start), /8:30/);
  const military = await loadFixtures({ SPORTHUB_TIME_ZONE: 'Asia/Riyadh', SPORTHUB_CLOCK_FORMAT: '24' }, fetchJson, { now });
  assert.equal(military.isUpcoming(fixture), true);
  assert.match(military.formatTime(Date.parse('2026-12-07T16:30:00Z')), /^19:30/);
  assert.match(military.formatTime(Date.parse('2026-12-07T21:00:00Z')), /^00:00/);
  assert.ok(seen.some(url => url.includes('/ksa.1/')));
});

test('non-default zones use single ESPN days and retain a live game across the date boundary', async t => {
  t.mock.method(globalThis, 'fetch', async () => new Response(null, { status: 503 }));
  const requestedDays = [];
  const now = Date.parse('2026-12-09T04:30:00Z');
  const schedule = await loadFixtures({ SPORTHUB_TIME_ZONE: 'Europe/London' }, async input => {
    const url = new URL(input);
    if (!url.pathname.endsWith('/hockey/nhl/scoreboard')) return { events: [] };
    const day = url.searchParams.get('dates');
    requestedDays.push(day);
    if (!/^\d{8}$/.test(day)) throw new Error('HTTP 400');
    const live = day === '20261208';
    return { events: [{
      id: day, date: live ? '2026-12-09T04:00:00Z' : '2026-12-09T19:00:00Z',
      status: { type: { state: live ? 'in' : 'pre' } },
      competitions: [{ competitors: [
        { homeAway: 'home', team: { displayName: 'Home Team' } },
        { homeAway: 'away', team: { displayName: 'Away Team' } }
      ] }]
    }] };
  }, { now });
  assert.deepEqual(requestedDays, ['20261208', '20261209']);
  assert.ok(schedule.fixtures.some(fixture => fixture.status === 'live'));
  assert.equal(schedule.fixtures.filter(schedule.isUpcoming).length, 1);
});
