import test from 'node:test';
import assert from 'node:assert/strict';
import worker,{eventFrom,manifest,makeId,parseId,isUsableStream,appendPath,metaOf} from '../src/index.js';
import { rankStreams } from '../src/stream-quality.js';

function scheduleFixture(id, name, sport, league = '', options = {}) {
  const [home, away] = name.split(' vs ');
  return { idEvent: id, strTimestamp: '2026-11-23T22:30:00Z', strStatus: 'Live',
    strHomeTeam: home, strAwayTeam: away, strSport: sport, strLeague: league, ...options };
}
function mockSchedule(t, fixtures) {
  t.mock.method(Date, 'now', () => Date.parse('2026-11-23T23:00:00Z'));
  return url => Response.json({ events: url.hostname === 'www.thesportsdb.com' ? fixtures : [] });
}


test('league catalogs are opt-in and keep NBA, WNBA, and the sport row distinct', async t => {
  const schedule = mockSchedule(t, [
    scheduleFixture('nba', 'Boston vs New York', 'Basketball', 'NBA Playoffs'),
    scheduleFixture('wnba', 'Seattle vs Phoenix', 'Basketball', 'WNBA'),
    scheduleFixture('college', 'Duke vs Kansas', 'Basketball', 'NCAA Basketball')
  ]);
  t.mock.method(globalThis, 'fetch', async input => schedule(new URL(input)));
  const env = { NUVIO_MANIFEST_URL: 'https://provider.test/manifest.json',
    SPORTHUB_CATALOGS: 'sport_basketball,league_nba,league_wnba,league_pwhl' };
  const get = async id => (await (await worker.fetch(new Request(`https://x/catalog/tv/${id}.json`), env)).json()).metas.map(e => e.name);
  assert.equal(manifest().catalogs.some(catalog => catalog.id.startsWith('league_')), false);
  assert.deepEqual(await get('league_nba'), ['Boston vs New York']);
  assert.deepEqual(await get('league_wnba'), ['Seattle vs Phoenix']);
  assert.deepEqual(await get('sport_basketball'), ['Boston vs New York', 'Seattle vs Phoenix', 'Duke vs Kansas']);
  assert.deepEqual(await get('league_pwhl'), ['No games today']);
});

test('Public Hockey, Live Now, and Upcoming Today include hockey from all leagues', async t => {
  t.mock.method(Date, 'now', () => Date.parse('2026-11-23T23:00:00Z'));
  const leagues = ['NHL Playoffs', 'Professional Women’s Hockey League', 'AHL', 'ECHL', 'IIHF Worlds', ''];
  const liveNames = leagues.map((_, index) => `Live Home ${index} vs Live Away ${index}`);
  const upcomingNames = leagues.map((_, index) => `Next Home ${index} vs Next Away ${index}`);
  t.mock.method(globalThis, 'fetch', async input => {
    const url = new URL(input);
    const sportsDb = url.hostname === 'www.thesportsdb.com' && url.searchParams.get('d') === '2026-11-24';
    return Response.json({ events: sportsDb ? [...leagues.map((league, index) => ({
      idEvent: String(index + 1),
      strTimestamp: '2026-11-24T00:30:00',
      strLeague: league,
      strSport: 'Ice Hockey',
      strHomeTeam: `Next Home ${index}`,
      strAwayTeam: `Next Away ${index}`
    })), ...leagues.map((league, index) => scheduleFixture('live-' + index, liveNames[index], 'Ice Hockey', league))] : [] });
  });
  const env = { NUVIO_MANIFEST_URL: 'https://provider.test/manifest.json' };
  const names = async id => {
    const response = await worker.fetch(new Request(`https://x/catalog/tv/${id}.json`), env);
    return (await response.json()).metas.map(event => event.name);
  };
  assert.deepEqual(await names('live_now'), liveNames);
  assert.deepEqual(await names('upcoming_today'), upcomingNames);
  assert.deepEqual(await names('sport_hockey'), [...liveNames, ...upcomingNames]);
});

test('ESPN fight cards and F1 sessions populate catalogs and resolve matching broadcasts on open', async t => {
  t.mock.method(Date, 'now', () => Date.parse('2026-11-23T23:00:00Z'));
  const liveStatus = { type: { state: 'in' } };
  const scheduledStatus = { type: { state: 'pre' } };
  t.mock.method(globalThis, 'fetch', async input => {
    const url = new URL(input);
    if (url.pathname.includes('/mma/ufc/scoreboard')) return Response.json({ events: [
      { id: 'fight', name: 'UFC Fight Night: Smith vs. Jones', date: '2026-11-23T22:00Z', status: liveStatus }
    ] });
    if (url.pathname.includes('/racing/f1/scoreboard')) return Response.json({ events: [
      { id: 'gp', name: 'Abu Dhabi Grand Prix', competitions: [
        { id: 'qual', type: { abbreviation: 'Qual' }, date: '2026-11-23T22:00Z', status: liveStatus },
        { id: 'race', type: { abbreviation: 'Race' }, date: '2026-11-24T00:00Z', status: scheduledStatus }
      ] }
    ] });
    if (url.hostname === 'provider.test' && url.pathname.startsWith('/catalog/')) return Response.json({ metas: [
      { ...live('F1 Abu Dhabi GP Qualifying', 'motorsport'), id: 'f1-qual' },
      { ...live('F1 Abu Dhabi GP Race', 'motorsport'), id: 'f1-race' },
      { ...live('Smith vs Jones', 'mma'), id: 'ufc-main' }
    ] });
    if (url.hostname === 'provider.test' && url.pathname.startsWith('/stream/')) {
      return Response.json({ streams: [{ name: 'English', url: `https://video.test/${url.pathname.split('/').at(-1)}` }] });
    }
    return Response.json({ events: [] });
  });
  const env = { NUVIO_MANIFEST_URL: 'https://provider.test/manifest.json' };
  const get = async path => (await worker.fetch(new Request('https://x/' + path), env)).json();
  const { metas } = await get('catalog/tv/live_now.json');
  assert.deepEqual(metas.map(event => event.name), ['UFC Fight Night: Smith vs. Jones', 'Abu Dhabi Grand Prix · Qualifying']);
  const upcoming = await get('catalog/tv/upcoming_today.json');
  assert.deepEqual(upcoming.metas.map(event => event.name), ['Abu Dhabi Grand Prix · Race']);
  for (const [index, streamId] of ['ufc-main', 'f1-qual'].entries()) {
    const { streams } = await get(`stream/tv/${metas[index].id}.json`);
    assert.deepEqual(streams.map(stream => stream.url), [`https://video.test/${streamId}.json`]);
  }
});

test('posted schedules only supplement Upcoming Today and support opting out', async t => {
  t.mock.method(Date, 'now', () => Date.parse('2026-11-23T23:00Z'));
  const match = {
    '@type': 'SportsEvent', '@id': 'rugby-match',
    name: 'Ireland v France', startDate: '2026-11-24T00:30:00Z',
    eventStatus: 'https://schema.org/EventScheduled', organizer: { name: 'International Rugby' },
    performer: ['Ireland', 'France'].map(name => ({ '@type': 'SportsTeam', name }))
  };
  const fetch = t.mock.method(globalThis, 'fetch', async input => {
    const url = new URL(input);
    if (url.hostname !== 'www.whatsportson.com') return Response.json({ events: [] });
    const graph = url.pathname.includes('rugby') ? [
      match, match,
      { ...match, '@id': 'off-day', startDate: '2026-11-24T05:30:00Z' },
      { ...match, '@id': 'no-timezone', startDate: '2026-11-24T00:30:00' },
      { ...match, '@id': 'completed', eventStatus: 'https://schema.org/EventCompleted' }
    ] : [];
    return new Response(`<script type="application/ld+json">${JSON.stringify({ '@graph': graph })}</script>`);
  });
  const get = async (row, enabled) => {
    const request = new Request(`https://x/catalog/tv/${row}.json`);
    return (await (await worker.fetch(request, { SPORTHUB_POSTED_SCHEDULES: enabled })).json()).metas;
  };
  assert.deepEqual(await get('upcoming_today', 'false'), []);
  assert.deepEqual(await get('live_now', 'true'), []);
  const postedCalls = () => fetch.mock.calls.filter(({ arguments: [input] }) =>
    new URL(input).hostname === 'www.whatsportson.com').length;
  assert.equal(postedCalls(), 0);
  const cards = await get('upcoming_today');
  assert.deepEqual(cards.map(card => card.name), ['Ireland vs France']);
  assert.match(cards[0].releaseInfo, /^Rugby · 7:30/);
  assert.equal(postedCalls(), 3);
});

test('stream language preferences support strict, selected, and unrestricted lists', async t => {
  t.mock.method(globalThis, 'fetch', async () => Response.json({ streams: [
    { name: '1080p English', url: 'https://video.test/en.m3u8' },
    { name: '1080p', audioLanguages: [{ code: 'ES-MX' }], url: 'https://video.test/es.m3u8' },
    { description: '720p [FR]', url: 'https://video.test/fr.m3u8' },
    { name: '720p unlabeled', url: 'https://video.test/unknown.m3u8' }
  ] }));
  const id = makeId({ sourceIds: [{ provider: 'NUVIO', id: 'abc' }] });
  const get = async preference => {
    const env = { NUVIO_MANIFEST_URL: 'https://provider.test/manifest.json', SPORTHUB_STREAM_LANGUAGES: preference };
    const { streams } = await (await worker.fetch(new Request(`https://x/stream/tv/${id}.json`), env)).json();
    return streams.map(stream => stream.name.split(' · ').at(-1));
  };
  assert.deepEqual(await get(''), ['English', 'Language unverified']);
  assert.deepEqual(await get('english'), ['English']);
  assert.deepEqual(await get('es,fr,unknown'), ['Spanish', 'French', 'Language unverified']);
  assert.deepEqual(await get('any'), ['English', 'Spanish', 'French', 'Language unverified']);
});

test('catalog preferences expose only the selected rows and keep standard defaults', async () => {
  const env = { SPORTHUB_CATALOGS: ' sport_rugby,upcoming_today,unknown,sport_rugby ' };
  const response = await worker.fetch(new Request('https://x/manifest.json'), env);
  assert.deepEqual((await response.json()).catalogs.map(catalog => catalog.id), ['upcoming_today', 'sport_rugby']);
  assert.equal((await worker.fetch(new Request('https://x/catalog/tv/live_now.json'), env)).status, 404);
  assert.deepEqual(manifest({ SPORTHUB_CATALOGS: ' ' }).catalogs, manifest().catalogs);
});

test('Rugby and Other Sports list schedule fixtures without contacting stream providers', async t => {
  const schedule = mockSchedule(t, [
    scheduleFixture('rugby', 'Ireland vs France', 'Rugby'),
    scheduleFixture('a', 'A vs B', 'Volleyball'),
    scheduleFixture('c', 'C vs D', 'Volleyball')
  ]);
  const fetch = t.mock.method(globalThis, 'fetch', async input => schedule(new URL(input)));
  const env = { NUVIO_MANIFEST_URL: 'https://provider.test/manifest.json' };
  const get = id => worker.fetch(new Request('https://x/catalog/tv/' + id + '.json'), env);
  assert.deepEqual((await (await get('sport_rugby')).json()).metas.map(e => e.name), ['Ireland vs France']);
  assert.deepEqual((await (await get('sport_other')).json()).metas.map(e => e.name), ['A vs B', 'C vs D']);
  assert.deepEqual((await (await get('live_now')).json()).metas.map(e => e.name), ['Ireland vs France', 'A vs B', 'C vs D']);
  assert.equal((await get('playfy_highlights')).status, 404);
  assert.equal(fetch.mock.calls.some(({ arguments: [input] }) => new URL(input).hostname === 'provider.test'), false);
});

test('ranks verified playlists first, then resolution, language and bitrate', async t => {
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    assert.equal(url, 'https://stream.nuviosports.xyz/master.m3u8');
    assert.equal(options.redirect, 'manual');
    return new Response('#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=6000000,AVERAGE-BANDWIDTH=5200000,RESOLUTION=1920x1080\n1080.m3u8\n#EXT-X-STREAM-INF:BANDWIDTH=3000000,RESOLUTION=1280x720\n720.m3u8');
  });
  const candidate = (name, language, url) => ({ stream: { name, url }, language, provider: 'Nuvio' });
  const streams = await rankStreams([
    candidate('4K 10 Mbps', 'unknown', 'https://unknown.test/live.m3u8'),
    candidate('1080p 4 Mbps', 'english', 'https://unknown.test/live.m3u8'),
    { ...candidate('720p 8 Mbps', 'english', 'https://unknown.test/live.m3u8'), provider: 'Nuvio' },
    { ...candidate('1080p 9 Mbps', 'unknown', 'https://unknown.test/live.m3u8'), provider: 'Nuvio' },
    candidate('Live', 'english', 'https://stream.nuviosports.xyz/master.m3u8')
  ]);
  assert.deepEqual(streams.map(stream => stream.name), [
    'Up to 1080p · 5.2 Mbps avg · English · ⚡ Verified',
    '2160p · 10 Mbps reported · Language unverified',
    '1080p · 4 Mbps reported · English',
    '1080p · 9 Mbps reported · Language unverified',
    '720p · 8 Mbps reported · English'
  ]);
  assert.equal(streams[0].description, 'Live\nAddon: Nuvio');
});

test('checks the highest-quality playlists in batches until one passes', async t => {
  const candidates = Array.from({ length: 13 }, (_, index) => ({
    stream: {
      height: index < 6 ? 1080 : 720,
      bitrate: (13 - index) * 100000,
      url: `https://stream.nuviosports.xyz/test-batch-${index}.m3u8`
    },
    provider: 'Nuvio', language: 'english'
  }));
  const requested = [];
  t.mock.method(globalThis, 'fetch', async url => {
    requested.push(url);
    return url === candidates[7].stream.url
      ? new Response('#EXTM3U\n#EXTINF:5,\nsegment.ts')
      : new Response(null, { status: 404 });
  });
  const streams = await rankStreams([...candidates].reverse());
  assert.deepEqual(requested, candidates.slice(0, 12).map(candidate => candidate.stream.url));
  assert.deepEqual(streams.map(stream => stream.url), [candidates[7].stream.url, candidates[12].stream.url]);
  assert.ok(streams[0].name.endsWith('⚡ Verified'));
});

test('root-level provider manifests resolve to a single-slash resource path', () => {
  assert.equal(appendPath('https://provider.test/manifest.json', 'catalog/tv/live.json'),
    'https://provider.test/catalog/tv/live.json');
});

test('CNCVerse accepts opaque live event IDs and uses poster matchup fields', () => {
  const item = { id: 'cnc:opaque', name: '🔴 Brentford vs Everton',
    poster: 'https://provider.test/card?isLive=true&isEnded=false&teamA=Brentford&teamB=Everton' };
  const event = eventFrom(item, 'CNC', false);
  assert.deepEqual([event.teamA, event.teamB], ['Brentford', 'Everton']);
  assert.equal(event.sourceIds[0].id, item.id);
  assert.equal(eventFrom({ ...item, poster: item.poster.replace('isEnded=false', 'isEnded=true') }, 'CNC', false), null);
});

test('AIOStreams catalogs preserve provider routes through stream resolution', async t => {
  const schedule = mockSchedule(t, [scheduleFixture('nba', 'Bulls vs Celtics', 'Basketball', 'NBA')]);
  const catalogs = [
    { type: 'tv', id: 'hash.nuvio_sports_live' },
    { type: 'tv', id: 'hash.pp-live-now' }
  ];
  t.mock.method(globalThis, 'fetch', async input => {
    const url = new URL(input);
    if (url.hostname !== 'aio.test') return schedule(url);
    if (url.pathname.endsWith('/manifest.json')) return Response.json({ catalogs, resources: ['stream'] });
    if (url.pathname.endsWith('/hash.nuvio_sports_live.json')) return Response.json({ metas: [
      { ...live('Bulls vs Celtics', 'basketball', 'League: NBA'), id: 'nuvio:80' }
    ] });
    if (url.pathname.endsWith('/hash.pp-live-now.json')) return Response.json({ metas: [
      { ...live('Bulls vs Celtics', 'basketball', 'League: NBA'), id: 'pp-live:80' }
    ] });
    assert.match(url.pathname, /\/private\/stream\/(?:tv\/nuvio|tv\/pp-live)%3A80\.json$/);
    return Response.json({ streams: [{ name: 'English', url: 'https://video.test/live.m3u8' }] });
  });
  const env = { AIOSTREAMS_MANIFEST_URL: 'https://aio.test/private/manifest.json' };
  const { metas } = await (await worker.fetch(new Request('https://x/catalog/tv/live_now.json'), env)).json();
  assert.equal(metas.length, 1);
  assert.deepEqual(parseId(metas[0].id).sources, []);
  const { streams } = await (await worker.fetch(new Request(`https://x/stream/tv/${metas[0].id}.json`), env)).json();
  assert.deepEqual(streams.map(stream => stream.description.split('\n').at(-1)), ['Addon: Nuvio', 'Addon: PenguPlay']);

});

test('hosted AIOStreams add-ons supplement matched events and exclude external notices', async t => {
  const schedule = mockSchedule(t, [scheduleFixture('nba', 'Bulls vs Celtics', 'Basketball', 'NBA')]);
  const catalogs = [
    { type: 'tv', id: 'hash.pp-live-now' },
    { type: 'tv', id: 'hash.stremverse_live_events' },
    { type: 'sports', id: 'hash.streamed-events-live-now' }
  ];
  t.mock.method(globalThis, 'fetch', async input => {
    const url = new URL(input);
    if (url.hostname !== 'aio.test') return schedule(url);
    if (url.pathname.endsWith('/manifest.json')) return Response.json({ catalogs });
    if (url.pathname.endsWith('/hash.pp-live-now.json')) return Response.json({ metas: [
      { ...live('Bulls vs Celtics', 'basketball', 'League: NBA'), id: 'pp-live:80' }
    ] });
    if (url.pathname.endsWith('/hash.stremverse_live_events.json')) return Response.json({ metas: [
      { name: 'Celtics vs Bulls', id: 'stremevent_80' },
      { name: 'Unmatched Team vs Another Team', id: 'stremevent_81' }
    ] });
    if (url.pathname.endsWith('/hash.streamed-events-live-now.json')) return Response.json({ metas: [
      { name: 'Bulls vs Celtics', id: 'streamed:sportzx-80', isLive: true, description: 'NBA · Live now' }
    ] });
    if (url.pathname.endsWith('/stream/sports/streamed%3Asportzx-80.json')) {
      return Response.json({ streams: [{ name: 'Shared free manifest ended', externalUrl: 'https://nebula.test/configure' }] });
    }
    if (url.pathname.endsWith('/stream/tv/stremevent_80.json')) {
      return Response.json({ streams: [{ name: 'English', url: 'https://video.test/stremverse.m3u8' }] });
    }
    return Response.json({ streams: [{ name: 'English', url: 'https://video.test/penguplay.m3u8' }] });
  });
  const env = { AIOSTREAMS_MANIFEST_URL: 'https://aio.test/private/manifest.json' };
  const response = await worker.fetch(new Request('https://x/catalog/tv/live_now.json'), env);
  const { metas } = await response.json();
  assert.equal(metas.length, 1);
  assert.deepEqual(parseId(metas[0].id).sources, []);
  const playback = await worker.fetch(new Request(`https://x/stream/tv/${metas[0].id}.json`), env);
  const { streams } = await playback.json();
  assert.deepEqual(streams.map(stream => stream.url), [
    'https://video.test/penguplay.m3u8', 'https://video.test/stremverse.m3u8'
  ]);
});

test('Upcoming Today falls back to scoreboard fixtures when the primary feed is throttled', async t => {
  t.mock.method(Date, 'now', () => Date.parse('2026-11-23T20:00:00Z'));
  t.mock.method(globalThis, 'fetch', async input => {
    const url = new URL(input);
    if (url.hostname === 'www.thesportsdb.com') return new Response(null, { status: 429 });
    const event = {
      id: '100', date: '2026-11-24T00:00:00Z', status: { type: { state: 'pre' } },
      competitions: [{ competitors: [
        { homeAway: 'home', team: { displayName: 'Boston Celtics' } },
        { homeAway: 'away', team: { displayName: 'New York Knicks' } }
      ] }]
    };
    return Response.json({ events: url.pathname.includes('/nba/') ? [event] : [] });
  });
  const { metas } = await (await worker.fetch(new Request('https://x/catalog/tv/upcoming_today.json'), {})).json();
  assert.deepEqual(metas.map(event => event.name), ['Boston Celtics vs New York Knicks']);
});

test('Upcoming Today includes tomorrow UTC games that start tonight in Toronto', async t => {
  const now = Date.parse('2026-11-23T23:00:00Z');
  t.mock.method(Date, 'now', () => now);
  const fixture = {
    idEvent: '101', strTimestamp: '2026-11-24T00:30:00', strLeague: 'NBA',
    strSport: 'Basketball', strHomeTeam: 'Boston Celtics', strAwayTeam: 'New York Knicks',
    strHomeTeamBadge: 'https://r2.thesportsdb.com/images/home.png',
    strAwayTeamBadge: 'https://r2.thesportsdb.com/images/away.png'
  };
  t.mock.method(globalThis, 'fetch', async input => {
    const url = new URL(input);
    if (url.hostname === 'r2.thesportsdb.com') {
      return new Response(url.pathname.endsWith('home.png') ? 'home' : 'away', {
        headers: { 'content-type': 'image/png' }
      });
    }
    if (url.hostname === 'a.espncdn.com') {
      assert.equal(url.pathname, '/i/teamlogos/leagues/500/nba.png');
      return new Response('league', { headers: { 'content-type': 'image/png' } });
    }
    assert.equal(url.hostname, 'www.thesportsdb.com');
    const events = url.searchParams.get('d') === '2026-11-24' ? [
      fixture,
      { ...fixture, idEvent: '102', strTimestamp: '2026-11-24T05:30:00' },
      { ...fixture, idEvent: '103', strStatus: 'Postponed' }
    ] : [];
    return Response.json({ events });
  });
  const { metas } = await (await worker.fetch(new Request('https://x/catalog/tv/upcoming_today.json'), {})).json();
  assert.equal(metas.length, 1);
  const [event] = metas;
  assert.equal(event.name, 'Boston Celtics vs New York Knicks');
  assert.match(event.releaseInfo, /^Basketball · .*7:30/);
  const catalog = async id => (await (await worker.fetch(new Request(`https://x/catalog/tv/${id}.json`), {})).json()).metas;
  assert.deepEqual((await catalog('sport_basketball')).map(game => game.id), [event.id]);
  const [empty] = await catalog('sport_hockey');
  assert.equal(empty.name, 'No games today');
  assert.equal(empty.releaseInfo, 'No games today');
  assert.match(await (await worker.fetch(new Request(empty.poster), {})).text(), /No games today/);
  const { meta: emptyMeta } = await (await worker.fetch(new Request(`https://x/meta/tv/${empty.id}.json`), {})).json();
  assert.equal(emptyMeta.id, empty.id);
  const { streams: emptyStreams } = await (await worker.fetch(new Request(`https://x/stream/tv/${empty.id}.json`), {})).json();
  assert.deepEqual(emptyStreams, []);
  assert.deepEqual(await catalog('live_now'), []);
  const response = await worker.fetch(new Request(event.poster), {});
  assert.match(response.headers.get('content-type'), /image\/svg/);
  const svg = await response.text();
  assert.match(svg, /Boston Celtics/);
  assert.match(svg, /New York Knicks/);
  assert.match(svg, /base64,aG9tZQ==/);
  assert.match(svg, /base64,YXdheQ==/);
  assert.match(svg, /viewBox="0 0 960 540"/);
  assert.equal((svg.match(/<image /g) || []).length, 2);
  assert.notEqual(event.background, event.poster);
  const background = await (await worker.fetch(new Request(event.background), {})).text();
  assert.match(background, /viewBox="0 0 960 540"/);
  assert.match(background, /base64,bGVhZ3Vl/);
  assert.equal((background.match(/<image /g) || []).length, 1);
  assert.doesNotMatch(background, /Boston Celtics|New York Knicks/);
  const { meta } = await (await worker.fetch(new Request(`https://x/meta/tv/${event.id}.json`), {})).json();
  assert.equal(meta.poster, event.poster);
  assert.equal(meta.background, event.background);
  const { streams } = await (await worker.fetch(new Request(`https://x/stream/tv/${event.id}.json`), {})).json();
  assert.deepEqual(streams, []);
});

test('live catalog applies independent fixture metadata while keeping upstream stream IDs', async t => {
  t.mock.method(Date, 'now', () => Date.parse('2026-11-23T23:00:00Z'));
  t.mock.method(globalThis, 'fetch', async input => {
    const url = new URL(input);
    if (url.hostname === 'www.thesportsdb.com') return Response.json({ events: [{
      idEvent: '200', strTimestamp: '2026-11-23T22:30:00', strLeague: 'English Premier League',
      strSport: 'Soccer', strStatus: 'live', strHomeTeam: 'Arsenal FC', strAwayTeam: 'Chelsea FC'
    }] });
    return Response.json({ metas: [live('Arsenal vs Chelsea', 'football')] });
  });
  const env = { NUVIO_MANIFEST_URL: 'https://provider.test/manifest.json' };
  const { metas } = await (await worker.fetch(new Request('https://x/catalog/tv/sport_soccer.json'), env)).json();
  assert.equal(metas.length, 1);
  assert.equal(metas[0].name, 'Arsenal FC vs Chelsea FC');
  assert.equal(metas[0].releaseInfo, 'Soccer · LIVE NOW');
  assert.match(metas[0].description, /English Premier League/);
  assert.deepEqual(parseId(metas[0].id).sources, []);
});

test('provider diagnostics report coverage and failures without exposing configured URLs', async t => {
  t.mock.method(globalThis, 'fetch', async input => {
    const host = new URL(input).hostname;
    if (host === 'n.test') return Response.json({ metas: [{ id: 'channel_ch_example' }] });
    return Response.json({ resources: [{ name: 'stream' }], catalogs: [{ id: 'sports' }] });
  });
  const response = await worker.fetch(new Request('https://x/diagnostics/providers.json'), {
    NUVIO_MANIFEST_URL: 'https://n.test/private/manifest.json',
    AIOSTREAMS_MANIFEST_URL: 'https://aio.test/private/manifest.json'
  });
  assert.deepEqual(await response.json(), {
    providers: [
      { provider: 'Nuvio', status: 'ok', catalogEntries: 1, eligibleEvents: 0 },
      { provider: 'CNCVerse', status: 'unconfigured' }
    ],
    aiostreams: { provider: 'AIOStreams', status: 'ok', advertisedCatalogs: 1, advertisesStreams: true }
  });
});
const live=(name,category,description='Status: LIVE NOW')=>({id:`nuvio_${name}`,name:`🔴 LIVE: ${name}`,genres:[category],poster:`https://x/match?cat=${category}&st=live`,releaseInfo:'LIVE',description,cast:name.split(' vs ')});
test('exact final categories in user order',()=>assert.deepEqual(manifest().catalogs.map(c=>c.id),['live_now','upcoming_today','sport_soccer','sport_football','sport_basketball','sport_hockey','sport_baseball','sport_mma','sport_tennis','sport_motorsport','sport_rugby','sport_cricket','sport_other','sport_winter','sport_extreme','sport_soccer_lower']));
test('major soccer accepted and obscure soccer rejected',()=>{assert.equal(eventFrom(live('Arsenal vs Chelsea','football','League: Premier League\nStatus: LIVE NOW'),'NUVIO').sport,'soccer');assert.equal(eventFrom(live('Village FC vs Town FC','football'),'NUVIO'),null)});
test('soccer requires a recognized competition, including in Live Now', () => {
  for (const competition of ['Egyptian Premier League', 'AFC Champions League', 'U17 World Cup', 'World Cup Qualifiers']) {
    assert.equal(eventFrom(live('Team A vs Team B', 'football', `League: ${competition}`), 'NUVIO'), null, competition);
  }
  assert.equal(eventFrom(live('Team A vs Team B', 'football', 'Watch Premier League coverage'), 'NUVIO'), null);
  assert.equal(eventFrom(live('Inter vs Arsenal', 'football', 'League: UEFA Champions League'), 'NUVIO')?.sport, 'soccer');
  assert.equal(eventFrom(live('Team A vs Team B', 'football', 'League: Bundesliga 2'), 'NUVIO')?.sport, 'soccer');
});
test('cricket providers classify live fixtures as cricket',()=>assert.equal(eventFrom(live('India vs Australia','cricket','League: ICC Cricket World Cup'),'NUVIO').sport,'cricket'));

test('public Cricket includes live and upcoming fixtures with cricket artwork and deferred streams', async t => {
  const schedule = mockSchedule(t, [
    scheduleFixture('india', 'India vs Australia', 'Cricket', 'ICC Cricket World Cup'),
    scheduleFixture('england', 'England vs New Zealand', 'Cricket', 'ICC Cricket World Cup', {
      strTimestamp: '2026-11-24T00:30:00Z', strStatus: ''
    })
  ]);
  const fetch = t.mock.method(globalThis, 'fetch', async input => {
    const url = new URL(input);
    if (url.hostname !== 'provider.test') return schedule(url);
    if (url.pathname.startsWith('/catalog/')) return Response.json({
      metas: [live('India vs Australia', 'cricket', 'League: ICC Cricket World Cup')]
    });
    return Response.json({ streams: [{ name: 'English', url: 'https://video.test/cricket' }] });
  });
  const env = { NUVIO_MANIFEST_URL: 'https://provider.test/manifest.json', SPORTHUB_POSTED_SCHEDULES: 'false' };
  const request = path => worker.fetch(new Request('https://worker.test/' + path), env);
  const { metas } = await (await request('catalog/tv/sport_cricket.json')).json();
  assert.deepEqual(metas.map(game => game.name), ['India vs Australia', 'England vs New Zealand']);
  assert.deepEqual((await (await request('catalog/tv/live_now.json')).json()).metas.map(game => game.name), ['India vs Australia']);
  assert.deepEqual((await (await request('catalog/tv/upcoming_today.json')).json()).metas.map(game => game.name), ['England vs New Zealand']);
  assert.equal(fetch.mock.calls.some(({ arguments: [input] }) => new URL(input).hostname === 'provider.test'), false);
  assert.match(await (await worker.fetch(new Request(metas[0].poster), env)).text(), />CRICKET</);
  assert.equal((await (await request(`stream/tv/${metas[0].id}.json`)).json()).streams.length, 1);
});

test('the seven additional sport themes render for Other Sports events', async () => {
  for (const category of ['Golf', 'Darts', 'Snooker', 'Cycling', 'Athletics', 'Alpine Skiing', 'Handball']) {
    const card = metaOf({ name: 'Sample event', category, sport: 'other' }, 'https://worker.test');
    const artwork = await worker.fetch(new Request(card.poster), {});
    assert.equal(artwork.status, 200);
    assert.ok((await artwork.text()).includes(`>${category.toUpperCase()}</text>`), category);
  }
});

test('the standard extra sports have separate rows and opt-outs also apply to mixed rows', async t => {
  const schedule = mockSchedule(t, [
    scheduleFixture('premier', 'Arsenal vs Chelsea', 'Soccer', 'English Premier League'),
    scheduleFixture('efl', 'Norwich vs Watford', 'Soccer', 'English League Championship'),
    scheduleFixture('snow', 'World Cup Snowboard Cross', 'Skiing'),
    scheduleFixture('bmx', 'BMX Freestyle Final', 'Extreme Sports', '', {
      strTimestamp: '2026-11-24T00:30:00Z', strStatus: ''
    })
  ]);
  const fetch = t.mock.method(globalThis, 'fetch', async input => schedule(new URL(input)));
  const get = async (row, config) => {
    const response = await worker.fetch(new Request(`https://x/catalog/tv/${row}.json`), {
      SPORTHUB_CATALOGS: config, SPORTHUB_POSTED_SCHEDULES: 'false'
    });
    return { status: response.status, cards: (await response.json()).metas?.map(card => card.name) };
  };
  assert.deepEqual((await get('sport_soccer')).cards, ['Arsenal vs Chelsea']);
  assert.deepEqual((await get('sport_soccer_lower')).cards, ['Norwich vs Watford']);
  assert.deepEqual((await get('sport_winter')).cards, ['World Cup Snowboard Cross']);
  assert.deepEqual((await get('sport_extreme')).cards, ['BMX Freestyle Final']);
  assert.deepEqual((await get('live_now')).cards, ['Arsenal vs Chelsea', 'Norwich vs Watford', 'World Cup Snowboard Cross']);
  assert.deepEqual((await get('upcoming_today')).cards, ['BMX Freestyle Final']);
  assert.ok(fetch.mock.calls.some(({ arguments: [input] }) => new URL(input).searchParams.get('s') === 'Skiing'));
  assert.ok(fetch.mock.calls.some(({ arguments: [input] }) => new URL(input).searchParams.get('s') === 'Extreme Sports'));
  const restricted = 'live_now,upcoming_today,sport_soccer';
  assert.deepEqual((await get('live_now', restricted)).cards, ['Arsenal vs Chelsea']);
  assert.deepEqual((await get('upcoming_today', restricted)).cards, []);
  assert.equal((await get('sport_winter', restricted)).status, 404);
});
test('WNBA and PWHL grouped by sport',()=>{assert.equal(eventFrom(live('Liberty vs Aces','basketball','League: WNBA'),'NUVIO').sport,'basketball');assert.equal(eventFrom(live('Toronto vs Montreal','hockey','League: PWHL'),'NUVIO').sport,'hockey')});
test('Other Sports accepts volleyball',()=>assert.equal(eventFrom(live('Team A vs Team B','volleyball'),'NUVIO').sport,'other'));
test('tennis and motorsport tournament restrictions',()=>{assert.equal(eventFrom(live('A vs B','tennis','League: Wimbledon'),'NUVIO').sport,'tennis');assert.equal(eventFrom(live('A vs B','tennis'),'NUVIO'),null);assert.equal(eventFrom(live('F1 Grand Prix','motorsport'),'NUVIO').sport,'motorsport');assert.equal(eventFrom(live('Formula 2 Grand Prix','motorsport'),'NUVIO'),null)});
test('English and unknown stream candidates allowed but explicit non-English blocked',()=>{assert.equal(isUsableStream({name:'HD feed',url:'https://x/live.m3u8'}),true);assert.equal(isUsableStream({name:'Spanish',url:'https://x/live.m3u8'}),false);assert.equal(isUsableStream({name:'English',url:'https://x/live.m3u8'}),true)});
test('verified English streams appear before clearly labeled unknown streams',async()=>{const original=globalThis.fetch;try{globalThis.fetch=async()=>Response.json({streams:[{name:'HD',url:'https://x/1.m3u8'},{name:'English HD',url:'https://x/2.m3u8'},{name:'Spanish HD',url:'https://x/3.m3u8'}]});const id=makeId({sourceIds:[{provider:'NUVIO',id:'abc'}]});const env={NUVIO_MANIFEST_URL:'https://x/token/manifest.json'};let body=await(await worker.fetch(new Request(`https://x/stream/tv/${id}.json`),env)).json();assert.deepEqual(body.streams.map(stream=>stream.name),["Quality unknown · Bitrate unknown · English","Quality unknown · Bitrate unknown · Language unverified"]);globalThis.fetch=async()=>Response.json({streams:[{name:'HD',url:'https://x/1.m3u8'},{name:'Spanish HD',url:'https://x/3.m3u8'}]});body=await(await worker.fetch(new Request(`https://x/stream/tv/${id}.json`),env)).json();assert.equal(body.streams.length,1);assert.match(body.streams[0].name,/Language unverified/)}finally{globalThis.fetch=original}});
test('event IDs roundtrip',()=>assert.equal(parseId(makeId({sourceIds:[{provider:'NUVIO',id:'abc'}]})).sources[0].id,'abc'));
test('provider stream preserves playback hints',async()=>{const original=globalThis.fetch;try{globalThis.fetch=async()=>Response.json({streams:[{name:'English HD',url:'https://cdn.test/live.m3u8',behaviorHints:{notWebReady:true},proxyHeaders:{request:{Referer:'https://provider.test'}}}]});const id=makeId({sourceIds:[{provider:'NUVIO',id:'abc'}]});const body=await(await worker.fetch(new Request(`https://x/stream/tv/${id}.json`),{NUVIO_MANIFEST_URL:'https://n.test/token/manifest.json'})).json();assert.equal(body.streams[0].behaviorHints.notWebReady,true);assert.equal(body.streams[0].proxyHeaders.request.Referer,'https://provider.test')}finally{globalThis.fetch=original}});

test('American football and basketball only major North American competitions',()=>{
 for(const [sport,cat,league] of [['football','american football','NFL'],['football','american football','NCAA Football'],['basketball','basketball','NBA'],['basketball','basketball','WNBA'],['basketball','basketball','NCAA Basketball']]) { const e=eventFrom(live('Team A vs Team B',cat,`League: ${league}`),'NUVIO'); assert.equal(e?.sport,sport,league); }
 for(const [cat,league] of [['american football','CFL'],['american football','UFL'],['american football','European League of Football'],['basketball','EuroLeague'],['basketball','FIBA World Cup'],['basketball','NBL Australia'],['basketball','NBA G League'],['basketball','Unknown League']]) assert.equal(eventFrom(live('Team A vs Team B',cat,`League: ${league}`),'NUVIO'),null,league);
});
test('PWHL and MLB games are eligible for their sport catalogs',()=>{assert.equal(eventFrom(live('Toronto vs Montreal','hockey','League: PWHL'),'NUVIO').sport,'hockey');assert.equal(eventFrom(live('Yankees vs Mets','baseball','League: MLB'),'NUVIO').sport,'baseball')});

test('CNCVerse Live Events SD supplies streams for corroborated live rugby games', async t => {
  const schedule = mockSchedule(t, [scheduleFixture('rugby', 'US Dax vs Union Sportive Oyonnax', 'Rugby')]);
  t.mock.method(globalThis, 'fetch', async input => {
    const url = new URL(input);
    if (url.hostname !== 'aio.test') return schedule(url);
    if (url.pathname.endsWith('/manifest.json')) return Response.json({ catalogs: [
      { type: 'tv', id: 'hash.nuvio_sports_live' },
      { type: 'tv', id: 'hash.cnc_LIVEEVENTSSD_tv' }
    ] });
    if (url.pathname.endsWith('/hash.nuvio_sports_live.json')) return Response.json({ metas: [
      { ...live('US Dax vs Union Sportive Oyonnax', 'rugby'), id: 'nuvio_sport_1' },
      { ...live('SU US Dax vs Union Sportive Oyonnax', 'volleyball'), id: 'nuvio_sport_2' }
    ] });
    if (url.pathname.endsWith('/hash.cnc_LIVEEVENTSSD_tv.json')) return Response.json({ metas: [
      { name: 'US Dax vs US Oyonnax', id: 'cnc:sd-match' },
      { name: 'US Dax vs US Oyonnax', id: 'cnc:ended', poster: 'https://example.test/?isEnded=true' },
      { name: 'Unlisted vs Fixture', id: 'cnc:unlisted' }
    ] });
    const streams = url.pathname.endsWith('/stream/tv/cnc%3Asd-match.json')
      ? [{ name: 'English', url: 'https://video.test/rugby.m3u8' }] : [];
    return Response.json({ streams });
  });
  const env = { AIOSTREAMS_MANIFEST_URL: 'https://aio.test/private/manifest.json' };
  const { metas } = await (await worker.fetch(new Request('https://x/catalog/tv/sport_rugby.json'), env)).json();
  assert.equal(metas.length, 1);
  assert.deepEqual(parseId(metas[0].id).sources, []);
  const { streams } = await (await worker.fetch(new Request(`https://x/stream/tv/${metas[0].id}.json`), env)).json();
  assert.equal(streams.length, 1);
  assert.match(streams[0].description, /Addon: CNCVerse/);
});

test('college scoreboards recover unlabeled Nuvio games and PenguPlay sports supplement Live Now', async t => {
  t.mock.method(Date, 'now', () => Date.parse('2026-11-27T20:00:00Z'));
  t.mock.method(globalThis, 'fetch', async input => {
    const url = new URL(input);
    if (url.pathname.endsWith('/football/college-football/scoreboard') ||
        url.pathname.endsWith('/basketball/mens-college-basketball/scoreboard')) {
      const football = url.pathname.includes('/football/');
      assert.equal(url.searchParams.get('groups'), football ? '80' : '50');
      const teams = football ? ['Akron Zips', 'Buffalo Bulls'] : ['Memphis Tigers', 'Wake Forest Demon Deacons'];
      return Response.json({ events: [{
        id: football ? 'cfb' : 'cbb', date: '2026-11-27T19:00:00Z',
        status: { type: { state: 'in' } },
        competitions: [{ competitors: teams.map((displayName, i) => ({
          homeAway: i ? 'away' : 'home', team: { displayName }
        })) }]
      }] });
    }
    if (url.hostname === 'www.thesportsdb.com') return Response.json({ events: [
      scheduleFixture('rugby', 'Ireland vs Australia', 'Rugby', 'Autumn Nations', { strTimestamp: '2026-11-27T19:00:00Z' })
    ] });
    if (url.hostname !== 'aio.test') return Response.json({ events: [] });
    if (url.pathname.endsWith('/manifest.json')) return Response.json({ catalogs: [
      { type: 'tv', id: 'hash.nuvio_sports_live' },
      { type: 'tv', id: 'hash.pp-live-now' },
      { type: 'tv', id: 'hash.pp-live-rugby' }
    ] });
    if (url.pathname.endsWith('/hash.nuvio_sports_live.json')) return Response.json({ metas: [
      { id: 'nuvio:akron', name: 'Akron vs Buffalo', category: 'american-football', releaseInfo: 'LIVE' },
      { id: 'nuvio:memphis', name: 'Memphis vs Wake Forest', category: 'basketball', releaseInfo: 'LIVE' },
      { id: 'nuvio:unrelated', name: 'Unlisted vs Teams', category: 'basketball', releaseInfo: 'LIVE' }
    ] });
    if (url.pathname.endsWith('/hash.pp-live-now.json')) return Response.json({ metas: [] });
    if (url.pathname.endsWith('/hash.pp-live-rugby.json')) return Response.json({ metas: [
      { id: 'pp-live:rugby', name: '🔴 LIVE: Ireland vs Australia' },
      { id: 'pp-live:upcoming', name: 'Upcoming: France vs Wales' },
      { id: 'pp-live:channel', name: '🔴 LIVE: Rugby Network' }
    ] });
    return Response.json({ streams: [{ name: 'English', url: 'https://video.test/game.m3u8' }] });
  });
  const env = { AIOSTREAMS_MANIFEST_URL: 'https://aio.test/private/manifest.json' };
  const get = async path => (await worker.fetch(new Request('https://x' + path), env)).json();
  const { metas } = await get('/catalog/tv/live_now.json');
  const games = metas.map(meta => ({ meta, event: parseId(meta.id) }));
  assert.deepEqual(games.map(({ event }) => [event.sport, event.competition]), [
    ['football', 'NCAA Football'], ['basketball', 'NCAA Basketball'], ['rugby', 'Autumn Nations']
  ]);
  for (const { meta, event } of games) {
    const { streams } = await get('/stream/tv/' + meta.id + '.json');
    const addon = event.sport === 'rugby' ? 'PenguPlay' : 'Nuvio';
    assert.equal(streams.length, 1);
    assert.ok(streams[0].description.includes('Addon: ' + addon));
  }
  const rugby = await get('/catalog/tv/sport_rugby.json');
  assert.equal(rugby.metas[0].name, 'Ireland vs Australia');
  const withoutCollege = await worker.fetch(new Request('https://x/catalog/tv/live_now.json'), {
    ...env, SPORTHUB_HIDE_COLLEGE_GAMES: 'true'
  });
  assert.deepEqual((await withoutCollege.json()).metas.map(meta => meta.name), ['Ireland vs Australia']);
});

test('landscape cards use scoreboard artwork while promotion logos remain available in details', async t => {
  const origin = 'https://sportshub.test';
  const fight = eventFrom({ ...live('UFC 315: Muhammad vs Della Maddalena', 'MMA'),
    id: 'nuvio_sport_ufc', landscapePoster: 'https://provider.test/ufc315.jpg' }, 'NUVIO');
  const fightCard = metaOf(fight, origin);
  assert.equal(fightCard.name, 'UFC 315: Muhammad vs Della Maddalena');
  assert.equal(fightCard.posterShape, 'landscape');
  assert.match(fightCard.landscapePoster, /\/artwork\/wide\//);
  const race = { name: 'Formula 1 & Grand Prix', sport: 'motorsport', teamA: 'One', teamB: 'Two', sourceIds: [] };
  const raceCard = metaOf(race, origin);
  assert.match(raceCard.poster, /\/artwork\/wide\//);
  t.mock.method(globalThis, 'fetch', async url => {
    assert.equal(new URL(url).hostname, 'upload.wikimedia.org');
    return new Response(new Uint8Array([0x89, 0x50, 0x4e, 0x47]), { headers: { 'content-type': 'image/png' } });
  });
  const art = await (await worker.fetch(new Request(raceCard.poster), {})).text();
  assert.match(art, /width="960" height="540"/);
  assert.match(art, />MOTORSPORT</);
  assert.match(art, /Formula 1 &amp; Grand Prix/);
  assert.doesNotMatch(art, />VS</);
  assert.match(await (await worker.fetch(new Request(raceCard.background), {})).text(), /data:image\/png;base64,/);
});

test('scoreboard artwork places names beside available logos on opposite sides', async t => {
  t.mock.method(globalThis, 'fetch', async () =>
    new Response(new Uint8Array([0x89, 0x50, 0x4e, 0x47]), { headers: { 'content-type': 'image/png' } }));
  const card = metaOf({
    name: 'Stanford vs Georgia Southern', sport: 'other', category: 'Volleyball',
    teamA: 'Stanford', teamB: 'Georgia Southern',
    badgeA: 'https://a.espncdn.com/i/teamlogos/ncaa/500/24.png'
  }, 'https://sportshub.test');
  const art = await (await worker.fetch(new Request(card.poster), {})).text();
  assert.match(art, />VOLLEYBALL</);
  assert.equal(art.match(/<image /g)?.length, 1);
  assert.match(art, /<image [^>]*width="134" height="134"/);
  assert.match(art, /<text text-anchor="start"[^>]*><tspan x="232"[^>]*>Stanford<\/tspan>/);
  assert.match(art, /<text text-anchor="end"[^>]*><tspan x="905"[^>]*>Georgia<\/tspan><tspan x="905"[^>]*>Southern<\/tspan>/);
});

test('stream resolution drops clearly broken HLS while keeping uncertain and header-protected feeds', async t => {
  const item = makeId({ sourceIds: [{ provider: 'NUVIO', id: 'fixture' }] });
  const referrer = 'https://nuviosports.xyz/';
  const urls = ['valid', 'dead', 'html', 'protected', 'unsupported', 'timeout'].map(name =>
    'https://stream.nuviosports.xyz/test-health-' + name + '.m3u8');
  const requested = new Map();
  t.mock.method(globalThis, 'fetch', async (input, options) => {
    const { hostname, pathname } = new URL(input);
    if (hostname === 'provider.test') return Response.json({ streams: urls.map((url, i) => ({
      name: i === 0 ? 'English 720p 3 Mbps' : 'English 1080p 6 Mbps', url,
      ...(i === 0 ? { behaviorHints: { proxyHeaders: { request: { Referer: referrer } } } } : {}),
      ...(i === 4 ? { behaviorHints: { proxyHeaders: { request: { Authorization: 'fixture' } } } } : {})
    })) });
    requested.set(pathname, options.headers);
    if (pathname.includes('-dead')) return new Response(null, { status: 410 });
    if (pathname.includes('-protected')) return new Response(null, { status: 403 });
    if (pathname.includes('-timeout')) throw new DOMException('probe timed out', 'TimeoutError');
    if (pathname.includes('-html')) return new Response('<html>feed removed</html>');
    return new Response('#EXTM3U\n#EXTINF:5,\nsegment.ts');
  });
  const request = new Request('https://sportshub.test/stream/tv/' + item + '.json');
  const env = { NUVIO_MANIFEST_URL: 'https://provider.test/manifest.json' };
  const result = await (await worker.fetch(request, env)).json();
  assert.deepEqual(result.streams.map(stream => stream.url), [urls[0], urls[3], urls[4], urls[5]]);
  assert.deepEqual(result.streams.map(stream => stream.name.endsWith(' · ⚡ Verified')), [true, false, false, false]);
  assert.equal(new Headers(requested.get(new URL(urls[0]).pathname)).get('referer'), referrer);
  assert.equal(requested.has(new URL(urls[4]).pathname), false);
  requested.clear();
  await worker.fetch(request, env);
  assert.equal(requested.has(new URL(urls[0]).pathname), false);
  assert.equal(requested.has(new URL(urls[1]).pathname), false);
  assert.equal(requested.has(new URL(urls[5]).pathname), true);
});
