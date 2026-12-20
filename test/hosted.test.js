import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { readFileSync } from 'node:fs';
import { hostedWorker, recordActivity, observe } from '../src/hosted.js';

test('diagnostics deduplicate streams and affected profiles and expire window keys', async () => {
  const database = new DatabaseSync(':memory:');
  database.exec(readFileSync(new URL('../hosted/migrations/0008_diagnostics.sql', import.meta.url), 'utf8'));
  const db = { prepare: sql => ({ bind: (...args) => ({ run: () => database.prepare(sql).run(...args) }) }) };
  const hit = (day, route, status, result) => {
    const time = Date.parse('2026-01-01T12:00:00Z') + day * 86400000;
    return observe(db, 'private-test-token', route, status, time - 4000, result, time);
  };
  await Promise.all([0, 0].map(day => hit(day, 'stream', 200, { count: 0, upstream: true })));
  await hit(0, 'artwork', 503);
  await hit(1, 'stream', 200, { count: 2 });
  await hit(7, 'meta', 404);
  const rows = database.prepare('SELECT * FROM hosted_usage ORDER BY day').all();
  assert.deepEqual(Object.values(rows[0]), ['2026-01-01', 1, 1, 1, 1]);
  assert.deepEqual(Object.values(rows[1]), ['2026-01-02', 1, 1, 0, 1]);
  assert.deepEqual(Object.values(rows[7]), ['2026-01-08', 0, 1, 1, 1]);
  assert.deepEqual(Object.values(database.prepare("SELECT hits, upstream_errors, slow, avg_ms FROM hosted_diagnostics WHERE outcome='empty'").get()), [2,2,2,4000]);
  assert.equal(database.prepare('SELECT min(day) AS d FROM diagnostic_keys').get().d, '2026-01-08');
  assert.ok(!JSON.stringify(database.prepare('SELECT * FROM diagnostic_keys').all()).includes('private-test-token'));
  database.close();
});
import addon, { makeId } from '../src/index.js';

test('activity counts unique profiles across UTC days and expires window keys', async () => {
  const database = new DatabaseSync(':memory:');
  database.exec(readFileSync(new URL('../hosted/migrations/0007_activity.sql', import.meta.url), 'utf8'));
  const db = { prepare: sql => ({ bind: (...args) => ({ run: () => database.prepare(sql).run(...args) }) }) };
  const start = Date.parse('2026-12-27T00:00:00Z');
  const hit = (token, day) => recordActivity(db, token, start + day * 86400000);
  const totals = () => database.prepare('SELECT dau, wau FROM activity_totals ORDER BY day').all().map(Object.values);
  await Promise.all([hit('one', 0), hit('one', 0)]);
  assert.equal(database.prepare('SELECT count(DISTINCT fingerprint) AS n FROM activity_windows').get().n, 7);
  await hit('two', 1);
  await hit('one', 6);
  await hit('one', 6);
  await hit('three', 7);
  assert.deepEqual(totals().slice(0, 9), [
    [1, 1], [1, 2], [0, 2], [0, 2], [0, 2], [0, 2], [1, 2], [1, 3], [0, 2]
  ]);
  assert.equal(database.prepare('SELECT min(day) AS oldest FROM activity_windows').get().oldest, '2027-01-03');
  assert.equal(database.prepare("SELECT count(*) AS n FROM hosted_activity WHERE utc_day > date('now')").get().n, 0);
  database.close();
});

test('hosted profiles isolate credentials and keep the same install URL through edits', async t => {
  const storedImages = new Map();
  const previousCaches = Object.getOwnPropertyDescriptor(globalThis, 'caches');
  Object.defineProperty(globalThis, 'caches', { configurable: true, value: { default: {
    match: async key => storedImages.get(key)?.clone(),
    put: async (key, response) => { storedImages.set(key, response); }
  } } });
  t.after(() => {
    if (previousCaches) Object.defineProperty(globalThis, 'caches', previousCaches);
    else delete globalThis.caches;
  });
  const database = new DatabaseSync(':memory:');
  database.exec(readFileSync(new URL('../hosted/migrations/0001_profiles.sql', import.meta.url), 'utf8'));
  database.exec(readFileSync(new URL('../hosted/migrations/0002_stream_languages.sql', import.meta.url), 'utf8'));
  database.exec(readFileSync(new URL('../hosted/migrations/0003_first_catalog_at.sql', import.meta.url), 'utf8'));
  database.exec(readFileSync(new URL('../hosted/migrations/0004_time_zone.sql', import.meta.url), 'utf8'));
  database.exec(readFileSync(new URL('../hosted/migrations/0005_clock_format.sql', import.meta.url), 'utf8'));
  database.exec(readFileSync(new URL('../hosted/migrations/0006_stream_resolution.sql', import.meta.url), 'utf8'));
  database.exec(readFileSync(new URL('../hosted/migrations/0007_activity.sql', import.meta.url), 'utf8'));
  database.exec(readFileSync(new URL('../hosted/migrations/0008_diagnostics.sql', import.meta.url), 'utf8'));
  const pending = [];
  const context = { waitUntil: task => pending.push(task) };
  const env = {
    HOSTED_PROFILE_KEY: Buffer.from(crypto.getRandomValues(new Uint8Array(32))).toString('base64url'),
    PROFILES: {
      prepare(sql) {
        const statement = database.prepare(sql);
        return {
          bind: (...values) => ({
            first: async () => statement.get(...values),
            run: async () => statement.run(...values)
          })
        };
      }
    }
  };
  const requests = [];
  const entry = { fetch(request, runtime, _context, options) {
    const path = new URL(request.url).pathname;
    if (path.startsWith('/artwork/')) return new Response('png', { headers: { 'content-type': 'image/png', 'cache-control': 'public, max-age=3600' } });
    if (path === '/catalog/tv/live_now.json') return Response.json({ metas: [] });
    if (path === '/catalog/tv/missing.json') return new Response(null, { status: 404 });
    return addon.fetch(request, runtime, options);
  } };
  const worker = hostedWorker(entry, async (url, options) => {
    requests.push({ hostname: url.hostname, search: url.search, redirect: options.redirect });
    if (url.pathname.endsWith('/manifest.json')) {
      return Response.json({ resources: ['stream'], catalogs: [{ id: 'abc.pp-live-now' }] });
    }
    const media = 'https://media.example.org/' + url.hostname + '/';
    return Response.json({ streams: [
      { name: 'English 1080p', url: media + 'english.mp4' },
      { name: '2160p Audio: ES-MX', url: media + 'spanish.mp4' },
      { name: 'Dual audio', audioLanguages: ['en', 'es'], url: media + 'dual.mp4' },
      { name: 'HD', url: media + 'unknown.mp4' }
    ] });
  });
  const base = 'https://beta.example.org';
  const upstream = 'https://aio-one.example.org/private-one/manifest.json?profile=one';
  const send = (target, { method = 'GET', token, body } = {}) => worker.fetch(new Request(new URL(target, base), {
    method,
    headers: {
      ...(token ? { authorization: 'Bearer ' + token } : {}),
      ...(body ? { 'content-type': 'application/json' } : {})
    },
    body: body && JSON.stringify(body)
  }), env, context);
  const create = async (manifestUrl, catalogs, streamLanguages) => {
    const response = await send('/api/profile', { method: 'POST', body: { manifestUrl, catalogs, streamLanguages } });
    assert.equal(response.status, 201);
    return response.json();
  };

  try {
    const choices = await (await send('/api/catalogs')).json();
    assert.equal(choices.find(row => row.id === 'sport_boxing').group, 'Combat Sports');
    assert.equal(choices.find(row => row.id === 'sport_darts').group, 'More sports');
    assert.equal(choices.find(row => row.id === 'sport_winter').group, 'More sports');
    assert.ok(!choices.some(row => row.id === 'league_fis_world_cup'));
    const first = await create(upstream, ['league_ufc', 'live_now']);
    const second = await create('https://aio-two.example.org/private-two/manifest.json', ['league_nhl'], 'any');
    assert.notEqual(first.installUrl, second.installUrl);
    assert.equal(first.timeZone, 'America/New_York');
    assert.equal(first.clockFormat, '12');
    assert.equal(first.streamResolution, '0');
    const firstCatalog = first.installUrl.replace('/manifest.json', '/catalog/tv/live_now.json');
    assert.equal((await send(first.installUrl)).status, 200);
    assert.equal((await send(firstCatalog.replace('live_now', 'missing'))).status, 404);
    await Promise.all(pending.splice(0));
    assert.equal(database.prepare('SELECT affected_dau FROM hosted_usage').get().affected_dau, 1);
    assert.equal((await send(firstCatalog)).status, 200);
    assert.equal(pending.length, 2);
    await Promise.all(pending);
    assert.equal(database.prepare('SELECT COUNT(first_catalog_at) AS used FROM profiles').get().used, 1);
    assert.equal((await send(firstCatalog)).status, 200);
    await Promise.all(pending);
    assert.equal(pending.length, 3);
    assert.deepEqual({ ...database.prepare("SELECT dau, wau FROM activity_totals WHERE day = date('now')").get() }, { dau: 1, wau: 1 });
    const matchup = { sport: 'hockey', name: 'Toronto vs Tampa Bay', teamA: 'Toronto', teamB: 'Tampa Bay' };
    const poster = (profile, fields) => profile.installUrl.replace('/manifest.json', '/artwork/wide/' + makeId({ ...matchup, ...fields }) + '.png');
    const firstArt = await send(poster(first, { sourceIds: [{ provider: 'PP', id: 'a' }] }));
    assert.equal(firstArt.headers.get('x-sporthub-artwork-cache'), 'MISS');
    await Promise.all(pending);
    const secondArt = await send(poster(second, { sourceIds: [{ provider: 'PP', id: 'b' }] }));
    assert.equal(secondArt.headers.get('x-sporthub-artwork-cache'), 'HIT');
    assert.equal(await secondArt.text(), await firstArt.text());
    assert.equal((await send(poster(second, { upcoming: true, timeLabel: '7:00 p.m.' }))).headers.get('x-sporthub-artwork-cache'), 'MISS');
    assert.ok(!JSON.stringify(first).includes('private-one'));
    const firstManifest = await (await send(first.installUrl)).json();
    assert.equal(firstManifest.name, 'Sport-O-Hub');
    assert.equal(firstManifest.id, 'community.sportshub.live');
    assert.deepEqual(firstManifest.catalogs.map(row => row.id), ['live_now', 'league_ufc']);
    assert.deepEqual((await (await send(second.installUrl)).json()).catalogs.map(row => row.id), ['league_nhl']);
    const management = new URLSearchParams(new URL(first.manageUrl).hash.slice(1)).get('manage');
    const stored = database.prepare('SELECT * FROM profiles').all();
    assert.ok(!JSON.stringify(stored).includes('private-one'));
    assert.ok(!JSON.stringify(stored).includes(management));
    assert.equal((await send('/api/profile')).status, 401);
    assert.equal((await send('/api/profile', { token: first.installUrl.split('/').at(-2) })).status, 404);

    const asset = new URL(first.installUrl);
    const event = makeId({ name: 'UFC 400', sport: 'mma', sourceIds: [{ provider: 'PP', id: 'fight', viaAio: true }] });
    const meta = await (await send(new URL('meta/tv/' + event + '.json', asset))).json();
    assert.ok(meta.meta.poster.startsWith(new URL('artwork/', asset).href));
    const urls = async installUrl => {
      const response = await send(new URL('stream/tv/' + event + '.json', installUrl));
      return (await response.json()).streams.map(stream => new URL(stream.url).pathname.split('/').at(-1));
    };
    assert.deepEqual(await urls(asset), ['english.mp4', 'dual.mp4', 'spanish.mp4', 'unknown.mp4']);
    assert.deepEqual(requests.at(-1), { hostname: 'aio-one.example.org', search: '?profile=one', redirect: 'manual' });
    assert.deepEqual(await urls(second.installUrl), ['spanish.mp4', 'english.mp4', 'dual.mp4', 'unknown.mp4']);
    await Promise.all(pending);
    assert.equal(database.prepare('SELECT stream_dau FROM hosted_usage').get().stream_dau, 2);
    assert.equal(database.prepare("SELECT hits FROM hosted_diagnostics WHERE outcome='available'").get().hits, 2);

    database.prepare('UPDATE profiles SET catalogs = ? WHERE catalogs = ?')
      .run(JSON.stringify(['league_fis_world_cup']), JSON.stringify(['live_now', 'league_ufc']));
    assert.deepEqual((await (await send('/api/profile', { token: management })).json()).catalogs, ['sport_winter']);
    assert.deepEqual((await (await send(first.installUrl)).json()).catalogs.map(row => row.id), ['sport_winter']);
    const update = await send('/api/profile', { method: 'PUT', token: management,
      body: { catalogs: ['league_nfl', 'sport_darts'], streamLanguages: 'es,unknown', timeZone: 'Asia/Riyadh', clockFormat: '24' } });
    const edited = await update.json();
    assert.equal(edited.installUrl, first.installUrl);
    assert.equal(edited.streamLanguages, 'es,unknown');
    assert.equal(edited.timeZone, 'Asia/Riyadh');
    assert.equal(edited.clockFormat, '24');
    assert.deepEqual(await urls(asset), ['spanish.mp4', 'dual.mp4', 'unknown.mp4']);
    await send('/api/profile', { method: 'PUT', token: management,
      body: { catalogs: ['league_nfl', 'sport_darts'], streamLanguages: 'english' } });
    assert.deepEqual(await urls(asset), ['english.mp4', 'dual.mp4']);
    assert.deepEqual((await (await send(first.installUrl)).json()).catalogs.map(row => row.id), ['league_nfl', 'sport_darts']);
    const unsafe = await send('/api/profile', {
      method: 'POST', body: { manifestUrl: 'https://127.0.0.1/manifest.json', catalogs: ['live_now'] }
    });
    assert.equal(unsafe.status, 400);
    assert.equal((await send('/api/profile', { method: 'DELETE', token: management })).status, 200);
    assert.equal((await send(first.installUrl)).status, 404);
    assert.equal((await send(second.installUrl)).status, 200);
  } finally {
    database.close();
  }
});
