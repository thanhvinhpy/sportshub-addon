import { catalogs, expandCatalogIds, optionalSports, sports } from '../docs/catalogs.js';
import { languages } from '../docs/languages.js';
import { parseId } from './index.js';
import { defaultTimeZone, validatedTimeZone } from './time-zone.js';

const validRows = new Set(catalogs.map(row => row.id));
const languageOptions = languages.map(([code, label]) => ({ code, label }));
const supportedLanguages = new Set(languageOptions.map(({ code }) => code));
const optionalFeed = new RegExp('(?:^|\\.)(?:nuvio_sports_|pp-live-)(?:' + optionalSports.map(([id]) => id).join('|') + ')$');
const tokenPattern = /^[A-Za-z0-9_-]{32}$/;
const encoder = new TextEncoder();
const decoder = new TextDecoder();
const privateHeaders = { 'cache-control': 'private, no-store', 'referrer-policy': 'no-referrer' };
const catalogData = catalogs.map(({ id, name, sport, optional }) => ({
  id, name, group: sport === 'soccer' ? 'Soccer' : sport === 'boxing' ? 'Combat Sports'
    : optional || sport === 'winter' ? 'More sports' : sports.find(([key]) => key === sport)?.[1] || 'Overview'
}));

class RequestError extends Error {
  constructor(message, status = 400) {
    super(message);
    this.status = status;
  }
}

function reply(value, status = 200) {
  return Response.json(value, { status, headers: privateHeaders });
}

function base64(bytes) {
  return btoa(String.fromCharCode(...bytes)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function fromBase64(value) {
  return Uint8Array.from(atob(value.replace(/-/g, '+').replace(/_/g, '/')), char => char.charCodeAt(0));
}

function newToken() {
  return base64(crypto.getRandomValues(new Uint8Array(24)));
}

async function tokenHash(token) {
  return base64(new Uint8Array(await crypto.subtle.digest('SHA-256', encoder.encode(token))));
}

// An active profile belongs to seven rolling windows. Hash the private random
// token separately for each end date so stored keys cannot be joined across
// windows or matched against the install hashes in profiles.
export async function recordActivity(db, token, now = Date.now()) {
  const values = await Promise.all(Array.from({ length: 7 }, async (_, offset) => {
    const day = new Date(now + offset * 86400000).toISOString().slice(0, 10);
    return [day, await tokenHash('activity:' + day + ':' + token), Number(offset === 0)];
  }));
  await db.prepare(`
    INSERT INTO activity_windows (day, fingerprint, daily)
    VALUES ${values.map(() => '(?, ?, ?)').join(', ')}
    ON CONFLICT(day, fingerprint) DO UPDATE SET daily = 1
    WHERE excluded.daily = 1 AND activity_windows.daily = 0
  `).bind(...values.flat()).run();
}

// Only memoize successful writes. D1 handles races and cold starts.
const seen = new Set();
async function unique(db, metric, token, now) {
  const day = new Date(now).toISOString().slice(0, 10);
  const key = await tokenHash(metric + ':' + day + ':' + token);
  if (seen.has(key)) return;
  if (metric === 'activity') await recordActivity(db, token, now);
  else {
    const rows = await Promise.all(Array.from({ length: 7 }, async (_, i) => {
      const end = new Date(now + i * 86400000).toISOString().slice(0, 10);
      return [end, metric, i ? await tokenHash(metric + ':' + end + ':' + token) : key, Number(!i)];
    }));
    await db.prepare(`INSERT INTO diagnostic_keys(day, metric, fingerprint, daily)
      VALUES ${rows.map(() => '(?,?,?,?)').join(',')}
      ON CONFLICT(day, metric, fingerprint) DO UPDATE SET daily=1
      WHERE excluded.daily=1 AND diagnostic_keys.daily=0`).bind(...rows.flat()).run();
  }
  if (seen.size >= 2048) seen.clear();
  seen.add(key);
}

export async function observe(db, token, route, status, start, stream, now = Date.now()) {
  const ok = status >= 200 && status < 300;
  const tasks = [];
  if (ok && route === 'catalog') tasks.push(unique(db, 'activity', token, now));
  if (route === 'stream') tasks.push(unique(db, 'stream', token, now));
  if (!ok || stream?.upstream) tasks.push(unique(db, 'error', token, now));
  if (!ok || route === 'stream' || Math.random() < 0.05) {
    const ms = Math.max(0, now - start);
    const outcome = !ok ? (stream?.reason || 'error') : route !== 'stream' ? 'sample' :
      !stream ? 'unknown' : stream.count ? 'available' : 'empty';
    tasks.push(db.prepare(`INSERT INTO diagnostic_requests VALUES (?,?,?,?,1,?,?,?,?)
      ON CONFLICT(day,route,status,outcome) DO UPDATE SET hits=hits+1,
      upstream_errors=upstream_errors+excluded.upstream_errors,
      elapsed_ms=elapsed_ms+excluded.elapsed_ms, slow=slow+excluded.slow,
      max_ms=max(max_ms,excluded.max_ms)`)
      .bind(new Date(now).toISOString().slice(0,10), route, status, outcome,
        Number(!!stream?.upstream), ms, Number(ms >= 3000), ms).run());
  }
  await Promise.all(tasks);
}

async function encryptionKey(secret) {
  const bytes = fromBase64(secret);
  if (bytes.length !== 32) throw new Error('Invalid profile key');
  return crypto.subtle.importKey('raw', bytes, 'AES-GCM', false, ['encrypt', 'decrypt']);
}

async function encryptConfig(secret, profileId, config) {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ciphertext = await crypto.subtle.encrypt(
    { name: 'AES-GCM', iv, additionalData: encoder.encode(profileId) },
    await encryptionKey(secret), encoder.encode(JSON.stringify(config))
  );
  return [base64(iv), base64(new Uint8Array(ciphertext))].join('.');
}

async function decryptConfig(secret, row) {
  const [nonce, ciphertext] = row.encrypted_config.split('.');
  const plaintext = await crypto.subtle.decrypt(
    { name: 'AES-GCM', iv: fromBase64(nonce), additionalData: encoder.encode(row.install_hash) },
    await encryptionKey(secret), fromBase64(ciphertext)
  );
  return JSON.parse(decoder.decode(plaintext));
}

async function readJson(message, limit) {
  if (!message.body || Number(message.headers.get('content-length')) > limit) {
    await message.body?.cancel();
    throw new Error('JSON body missing or too large');
  }
  const reader = message.body.getReader();
  const text = new TextDecoder();
  let data = '', size = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > limit) throw new Error('JSON body too large');
      data += text.decode(value, { stream: true });
    }
    return JSON.parse(data + text.decode());
  } finally {
    await reader.cancel().catch(() => {});
  }
}

function manifestAddress(value, ownHost) {
  const invalid = new RequestError('Paste a public HTTPS AIOStreams link ending in /manifest.json.');
  if (typeof value !== 'string' || value.trim().length > 4096) throw invalid;
  let url;
  try { url = new URL(value.trim()); } catch { throw invalid; }
  const host = url.hostname.toLowerCase();
  if (url.protocol !== 'https:' || url.port || url.username || url.password || url.hash
      || !/^[a-z0-9-]+(?:\.[a-z0-9-]+)*\.[a-z][a-z0-9-]*$/.test(host)
      || /(?:^|\.)(?:localhost|local|internal|test|invalid|example|onion)$/.test(host)
      || host === ownHost || host.endsWith('.sportshub-live.workers.dev')
      || !/\/manifest\.json$/i.test(url.pathname)) throw invalid;
  return url;
}

function upstreamFetch(manifest, networkFetch) {
  const directory = manifest.pathname.replace(/\/manifest\.json$/i, '');
  return async (value, options) => {
    const url = new URL(value);
    if (url.origin !== manifest.origin || (url.pathname !== manifest.pathname
        && !url.pathname.startsWith(directory + '/catalog/')
        && !url.pathname.startsWith(directory + '/stream/'))) throw new Error('Unexpected provider route');
    url.search = manifest.search;
    // A redirect must stay a non-success response so the private path is never forwarded.
    const response = await networkFetch(url, { ...options, redirect: 'manual' });
    if (!response.ok) {
      await response.body?.cancel().catch(() => {});
      return response;
    }
    return { ok: true, json: () => readJson(response, 2 * 1024 * 1024) };
  };
}

async function validateManifest(value, ownHost, networkFetch) {
  const url = manifestAddress(value, ownHost);
  let manifest;
  try {
    const response = await upstreamFetch(url, networkFetch)(url, {
      signal: AbortSignal.timeout(8000), headers: { accept: 'application/json' }
    });
    if (!response.ok) throw new Error('Manifest unavailable');
    manifest = await response.json();
  } catch {
    throw new RequestError('Sport-O-Hub could not read that manifest. Check that the full link opens over HTTPS.');
  }
  const hasStreams = Array.isArray(manifest?.resources) && manifest.resources.some(resource =>
    resource === 'stream' || resource?.name === 'stream');
  const hasSports = Array.isArray(manifest?.catalogs) && manifest.catalogs.some(row =>
    optionalFeed.test(row?.id) || /(?:^|\.)(?:nuvio_sports_live|pp-live-now|pp-live-mma|stremverse_live_events|streamed-events-live-now|cnc_[a-z]+LiveEvents_tv)$/i.test(row?.id));
  if (!hasStreams || !hasSports) {
    throw new RequestError('This manifest does not advertise a supported live sports catalog and stream resource. Enable a sports add-on in AIOStreams and copy its configured manifest again.');
  }
  return url.href;
}

function selectedRows(value) {
  if (!Array.isArray(value) || !value.length || value.length > validRows.size) {
    throw new RequestError('Select at least one valid catalog.');
  }
  const selected = new Set(expandCatalogIds(value));
  if ([...selected].some(id => !validRows.has(id))) throw new RequestError('Select at least one valid catalog.');
  return catalogs.filter(row => selected.has(row.id)).map(row => row.id);
}

function languagePreference(value = 'preferred') {
  if (typeof value === 'string' && value.length <= 256) {
    const selection = new Set(value.toLowerCase().split(',').map(code => code.trim()).filter(Boolean));
    if (selection.size === 1 && ['preferred', 'english', 'any'].some(mode => selection.has(mode))) {
      return [...selection][0];
    }
    if ([...selection].every(code => supportedLanguages.has(code) || code === 'unknown')
        && [...selection].some(code => supportedLanguages.has(code))) {
      return [...languageOptions.map(({ code }) => code), 'unknown'].filter(code => selection.has(code)).join(',');
    }
  }
  throw new RequestError('Choose a language mode or select at least one supported language.');
}

function profileTimeZone(value) {
  const zone = validatedTimeZone(value);
  if (!zone) throw new RequestError('Choose a valid time zone.');
  return zone;
}

function profileClockFormat(value) {
  if (value !== '12' && value !== '24') throw new RequestError('Choose a 12-hour or 24-hour clock.');
  return value;
}

function resolutionPreference(value) {
  if (typeof value !== 'string' || !/^(?:0|(?:720|1080|1440|2160)(?:,unknown)?)$/.test(value)) {
    throw new RequestError('Choose a supported minimum stream resolution.');
  }
  return value;
}

function manifestLink(origin, token) {
  return new URL('/p/' + token + '/manifest.json', origin).href;
}

async function profileInput(request) {
  if (request.headers.get('content-type')?.split(';')[0] !== 'application/json') {
    throw new RequestError('Expected a JSON request.', 415);
  }
  try {
    const value = await readJson(request, 8192);
    if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('Invalid object');
    return value;
  } catch {
    throw new RequestError('The profile request is invalid.');
  }
}

async function profileApi(request, url, env, networkFetch) {
  if (!['GET', 'POST', 'PUT', 'DELETE'].includes(request.method)) throw new RequestError('Method not allowed.', 405);
  const origin = request.headers.get('origin');
  if (origin && origin !== url.origin) throw new RequestError('Open the setup page directly to manage your profile.', 403);
  if (!env.PROFILES || !env.HOSTED_PROFILE_KEY) throw new RequestError('Profile storage is unavailable.', 503);
  if (request.method !== 'GET' && env.PROFILE_WRITES) {
    const { success } = await env.PROFILE_WRITES.limit({ key: request.headers.get('cf-connecting-ip') || 'no-ip' });
    if (!success) throw new RequestError('Too many profile changes. Try again in a minute.', 429);
  }
  const db = env.PROFILES;
  const secret = env.HOSTED_PROFILE_KEY;
  if (request.method === 'POST') {
    const input = await profileInput(request);
    const rows = selectedRows(input.catalogs);
    const streamLanguages = languagePreference(input.streamLanguages);
    const timeZone = profileTimeZone(input.timeZone ?? defaultTimeZone);
    const clockFormat = profileClockFormat(input.clockFormat ?? '12');
    const streamResolution = resolutionPreference(input.streamResolution ?? '0');
    const manifestUrl = await validateManifest(input.manifestUrl, url.hostname, networkFetch);
    const installToken = newToken(), manageToken = newToken();
    const [installHash, manageHash] = await Promise.all([tokenHash(installToken), tokenHash(manageToken)]);
    const config = await encryptConfig(secret, installHash, { installToken, manifestUrl });
    await db.prepare('INSERT INTO profiles (install_hash, manage_hash, encrypted_config, catalogs, stream_languages, time_zone, clock_format, stream_resolution) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
      .bind(installHash, manageHash, config, JSON.stringify(rows), streamLanguages, timeZone, clockFormat, streamResolution).run();
    return reply({
      installUrl: manifestLink(url.origin, installToken), manageUrl: url.origin + '/#manage=' + manageToken,
      catalogs: rows, streamLanguages, timeZone, clockFormat, streamResolution
    }, 201);
  }
  const token = request.headers.get('authorization')?.match(/^Bearer ([A-Za-z0-9_-]{32})$/)?.[1];
  if (!token) throw new RequestError('Open your private management link.', 401);
  const manageHash = await tokenHash(token);
  const row = await db.prepare('SELECT install_hash, encrypted_config, catalogs, stream_languages, time_zone, clock_format, stream_resolution FROM profiles WHERE manage_hash = ?')
    .bind(manageHash).first();
  if (!row) throw new RequestError('This profile is unavailable.', 404);
  if (request.method === 'DELETE') {
    await db.prepare('DELETE FROM profiles WHERE manage_hash = ?').bind(manageHash).run();
    return reply({ deleted: true });
  }
  const config = await decryptConfig(secret, row);
  let rows = selectedRows(JSON.parse(row.catalogs));
  let streamLanguages = row.stream_languages;
  let timeZone = row.time_zone;
  let clockFormat = row.clock_format;
  let streamResolution = row.stream_resolution;
  if (request.method === 'PUT') {
    const input = await profileInput(request);
    rows = selectedRows(input.catalogs);
    streamLanguages = languagePreference(input.streamLanguages ?? streamLanguages);
    timeZone = profileTimeZone(input.timeZone ?? timeZone);
    clockFormat = profileClockFormat(input.clockFormat ?? clockFormat);
    streamResolution = resolutionPreference(input.streamResolution ?? streamResolution);
    if (input.manifestUrl) config.manifestUrl = await validateManifest(input.manifestUrl, url.hostname, networkFetch);
    const encrypted = await encryptConfig(secret, row.install_hash, config);
    await db.prepare('UPDATE profiles SET encrypted_config = ?, catalogs = ?, stream_languages = ?, time_zone = ?, clock_format = ?, stream_resolution = ? WHERE manage_hash = ?')
      .bind(encrypted, JSON.stringify(rows), streamLanguages, timeZone, clockFormat, streamResolution, manageHash).run();
  }
  return reply({ installUrl: manifestLink(url.origin, config.installToken), catalogs: rows, streamLanguages, timeZone, clockFormat, streamResolution });
}

async function artworkCacheKey(url, path) {
  const match = /^\/artwork\/(?:(wide|background)\/)?(sh_[\w-]+)\.png$/.exec(path);
  if (!match) return null;
  const event = parseId(match[2]);
  if (!event || typeof event !== 'object') return null;
  const { sport, category, competition, name, teamA, teamB, badgeA, badgeB, fallbackBadgeA, fallbackBadgeB } = event;
  // Include the artwork inputs only. Profile links and provider IDs must stay out of the key.
  const key = await tokenHash(JSON.stringify([
    match[1], sport, category, competition, name, teamA, teamB,
    badgeA, badgeB, fallbackBadgeA, fallbackBadgeB, Boolean(event.upcoming),
    event.upcoming ? event.timeLabel : null
  ]));
  return new URL((match[1] === 'background' ? '/_artwork-cache/background-v2/' : '/_artwork-cache/png-v1/') + key, url.origin).href;
}

export function hostedWorker(addon, networkFetch = (...args) => fetch(...args)) {
  return {
    async fetch(request, env, context) {
      const start = Date.now();
      let track;
      try {
        const url = new URL(request.url);
        if (url.pathname === '/api/catalogs' && request.method === 'GET') return reply(catalogData);
        if (url.pathname === '/api/languages' && request.method === 'GET') return reply(languageOptions);
        if (url.pathname === '/api/profile') return await profileApi(request, url, env, networkFetch);
        if (['/', '/index.html', '/setup.js', '/setup.css'].includes(url.pathname) && request.method === 'GET') {
          const asset = await env.HOSTED_ASSETS.fetch(request);
          const headers = new Headers(asset.headers);
          headers.set('referrer-policy', 'no-referrer');
          headers.set('x-content-type-options', 'nosniff');
          headers.set('content-security-policy', "default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'");
          return new Response(asset.body, { status: asset.status, headers });
        }
        const route = /^\/p\/([^/]+)(\/(?:manifest\.json|(?:catalog|stream|meta|artwork)\/.+))$/.exec(url.pathname);
        if (!route || !tokenPattern.test(route[1])) throw new RequestError('Not found.', 404);
        if (request.method === 'OPTIONS') {
          return new Response(null, { status: 204, headers: {
            'access-control-allow-origin': '*', 'access-control-allow-methods': 'GET, OPTIONS'
          } });
        }
        if (request.method !== 'GET') throw new RequestError('Method not allowed.', 405);
        if (!env.PROFILES || !env.HOSTED_PROFILE_KEY) throw new RequestError('Profile storage is unavailable.', 503);
        const row = await env.PROFILES.prepare('SELECT install_hash, encrypted_config, catalogs, stream_languages, time_zone, clock_format, stream_resolution, first_catalog_at FROM profiles WHERE install_hash = ?')
          .bind(await tokenHash(route[1])).first();
        if (!row) return Response.json({ error: 'Profile not found.' }, { status: 404, headers: {
          ...privateHeaders, 'access-control-allow-origin': '*'
        } });
        let stream;
        const kind = route[2].split('/', 2)[1];
        if (context?.waitUntil && kind !== 'manifest.json' && env.HOSTED_DIAGNOSTICS !== 'off') {
          track = status => {
            if (status === 404 && kind === 'catalog') {
              const parts = route[2].split('/');
              const id = parts[3]?.replace(/\.json$/, '');
              const reason = parts[2] !== 'tv' ? 'other_type' : !catalogs.some(row => row.id === id)
                ? 'unknown_catalog' : !expandCatalogIds(JSON.parse(row.catalogs)).includes(id) ? 'disabled_catalog' : 'other_path';
              stream = { reason };
            }
            context.waitUntil(observe(env.PROFILES, route[1], kind, status, start, stream)
              .catch(() => console.warn('Hosted counters unavailable')));
          };
        }
        const cache = globalThis.caches?.default;
        const cacheKey = cache && context?.waitUntil ? await artworkCacheKey(url, route[2]) : null;
        let artworkStatus;
        let result;
        if (cacheKey) {
          result = await cache.match(cacheKey).catch(() => undefined);
          if (result) artworkStatus = 'HIT';
        }
        const render = async () => {
          const { manifestUrl } = await decryptConfig(env.HOSTED_PROFILE_KEY, row);
          const runtime = {
            AIOSTREAMS_MANIFEST_URL: manifestUrl,
            SPORTHUB_CATALOGS: JSON.parse(row.catalogs).join(','),
            SPORTHUB_STREAM_LANGUAGES: row.stream_languages,
            SPORTHUB_TIME_ZONE: row.time_zone,
            SPORTHUB_CLOCK_FORMAT: row.clock_format,
            SPORTHUB_MIN_STREAM_RESOLUTION: row.stream_resolution,
            SPORTHUB_HOSTED: true,
            onStreamResult: track && kind === 'stream' ? (count, upstream) => { stream = { count, upstream }; } : undefined,
            SPORTHUB_CHECK_LIVE_ADDON_STREAMS: 'true',
            SPORTHUB_CHECK_SCOREBOARD_STREAMS: 'true',
            SPORTHUB_FAST_RESPONSES: env.SPORTHUB_FAST_RESPONSES,
            SPORTHUB_POSTED_SCHEDULES: env.SPORTHUB_POSTED_SCHEDULES ?? 'false',
            FETCH_AIOSTREAMS: upstreamFetch(new URL(manifestUrl), networkFetch)
          };
          const publicBase = url.origin + '/p/' + route[1];
          url.pathname = route[2];
          return addon.fetch(new Request(url, { method: 'GET' }), runtime, context, { publicBase });
        };
        if (!result) {
          result = await render();
          if (cacheKey) {
            artworkStatus = 'MISS';
            if (result.ok && result.headers.get('content-type') === 'image/png') {
              context.waitUntil(cache.put(cacheKey, result.clone()).catch(() => {}));
            }
          }
        }
        if (result.ok && route[2].startsWith('/catalog/') && context?.waitUntil) {
          if (!track) context.waitUntil(recordActivity(env.PROFILES, route[1]).catch(() => {
            console.warn('Could not update hosted activity counts');
          }));
          if (!row.first_catalog_at) context.waitUntil(env.PROFILES.prepare(
            'UPDATE profiles SET first_catalog_at = CURRENT_TIMESTAMP WHERE install_hash = ? AND first_catalog_at IS NULL'
          ).bind(row.install_hash).run().catch(() => {}));
        }
        const headers = new Headers(result.headers);
        headers.set('cache-control', route[2].startsWith('/artwork/') ? 'private, max-age=300' : 'private, no-store');
        headers.set('referrer-policy', 'no-referrer');
        if (artworkStatus) headers.set('x-sporthub-artwork-cache', artworkStatus);
        const response = new Response(result.body, { status: result.status, headers });
        track?.(result.status);
        return response;
      } catch (error) {
        track?.(error instanceof RequestError ? error.status : 503);
        if (error instanceof RequestError) return reply({ error: error.message }, error.status);
        return reply({ error: 'Sport-O-Hub could not complete this request. Please try again.' }, 503);
      }
    }
  };
}
