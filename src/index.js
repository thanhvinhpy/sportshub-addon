import { makeId, parseId } from './event-id.js';
import { SPORTS, OPTIONAL_SPORT_IDS, arr, sportFrom, displayEventName, cleanEventDescription, eventFrom, sameFixture, mergeEvents, matchesCatalog, scheduledEvents } from './event-matching.js';
import { PROVIDER_LABELS, PROVIDERS, fetchJson, appendPath } from './providers.js';
import { isEnglishStream, isUsableStream, sourceStreams, streamSourceKey, fetchStreams } from './stream-selection.js';
import { allEvents } from './provider-discovery.js';
import { liveCatalogEvents } from './live-catalog.js';
import { providerDiagnostics } from './diagnostics.js';
import { loadFixtures, postedScheduleFixtures, detailsBackground, eventPoster, matchupPoster, promotionArtwork, scoreboardPoster } from './fixtures.js';
import { catalogs, enabledCatalogs, sports } from '../docs/catalogs.js';

const SPORT_ICONS = Object.fromEntries(sports.map(([id, , icon]) => [id, icon]));
const JSON_HEADERS = { 'content-type': 'application/json; charset=utf-8', 'access-control-allow-origin': '*', 'access-control-allow-methods': 'GET, OPTIONS', 'access-control-allow-headers': 'Content-Type' };
function emptySport(sport) {
  const name = SPORTS.find(([id]) => id === sport)?.[1] || catalogs.find(catalog => catalog.id === sport)?.league;
  return name ? {
    sport, name: 'No games today', competition: name, releaseInfo: 'No games today',
    description: `No live or upcoming games are listed for ${name} today.`, sourceIds: []
  } : null;
}
function isEmptySport(event) {
  return event?.name === 'No games today' && Boolean(emptySport(event.sport)) && !event.teamA && !event.teamB;
}
function json(data, status = 200, extra = {}) { return new Response(JSON.stringify(data), { status, headers: { ...JSON_HEADERS, ...extra } }); }
function metaOf(e, origin, extension = 'svg', id = makeId(e)) {
  const sportName = SPORTS.find(x => x[0] === e.sport)?.[1] || 'Other Sports';
  const empty = isEmptySport(e);
  const wideArtwork = origin && `${origin}/artwork/wide/${id}.${extension}?style=scoreboard-v5`;
  const poster = wideArtwork || e.landscapePoster || e.poster || e.background;
  const description = e.description || cleanEventDescription(e.sport, e.competition, e.teamA, e.teamB, e.sportLabel);
  const subtitle = [sportName, e.upcoming ? e.timeLabel : 'LIVE NOW'].filter(Boolean).join(' · ');
  return {
    id, type: 'tv', name: e.name || displayEventName('', e.teamA, e.teamB),
    poster, posterShape: 'landscape', landscapePoster: poster,
    background: !empty && origin ? `${origin}/artwork/background/${id}.${extension}?style=matchup-v1` : poster,
    description: !e.upcoming && e.timeLabel ? `${description}\nScheduled start: ${e.timeLabel}` : description,
    releaseInfo: empty ? 'No games today' : subtitle, genres: [sportName],
    cast: [e.teamA, e.teamB].filter(Boolean),
    behaviorHints: { defaultVideoId: id }
  };
}
function isPosterMatchup(event) {
  if (['mma', 'motorsport', 'boxing', 'golf', 'cycling'].includes(event?.sport)) return false;
  if (event?.sport === 'other' && /\b(?:golf|cycling|athletics|track and field|darts|snooker|skiing|skating|surfing|sailing)\b/i
    .test([event.competition, event.name].join(' '))) return false;
  return [event?.teamA, event?.teamB].every(name => typeof name === 'string' && name.trim() && name.length <= 160);
}
function visibleCatalogs(env) {
  const rows = enabledCatalogs(env.SPORTHUB_CATALOGS);
  return env.SPORTHUB_HIDE_COLLEGE_GAMES === 'true'
    ? rows.filter(row => !row.id.startsWith('league_ncaa_'))
    : rows;
}

function manifest(env = {}, rows = visibleCatalogs(env)) {
  return {
    id: 'community.sportshub.live', version: '0.5.1', name: env.SPORTHUB_HOSTED ? 'Sport-O-Hub' : 'SportsHub',
    description: 'Live sports and today’s upcoming games, with configurable stream languages.',
    resources: ['catalog', 'meta', 'stream'], types: ['tv', 'series'], idPrefixes: ['sh_'],
    catalogs: rows.map(({ id, name, extra }) => ({ type: 'tv', id, name, extra })),
    behaviorHints: { configurable: false, configurationRequired: false }
  };
}
export default {
  async fetch(request, env, { artworkExtension, metadataCache, waitUntil, publicBase, scheduledRefresh = false } = {}) {
    const url = new URL(request.url);
    try { decodeURIComponent(url.pathname); }
    catch { return json({ error: 'Invalid path encoding' }, 400); }
    const cacheOptions = { cache: metadataCache, origin: url.origin, waitUntil };
    if (request.method === 'OPTIONS') return new Response(null, { headers: JSON_HEADERS });
    if (request.method !== 'GET') return json({ error: 'Method not allowed' }, 405);
    const hideEmptyLeagues = env.SPORTHUB_HIDE_EMPTY_LEAGUES === 'true';
    const verifyLive = env.SPORTHUB_CHECK_SCOREBOARD_STREAMS === 'true';
    const liveEnv = verifyLive ? { ...env, SPORTHUB_FAST_RESPONSES: 'false' } : env;
    const liveOptions = { ...cacheOptions, scheduledRefresh, waitForLiveChecks: verifyLive, deadline: performance.now() + 6000 };
    const scheduleEnv = verifyLive && waitUntil && !scheduledRefresh ? { ...env, SPORTHUB_FAST_RESPONSES: 'true' } : liveEnv;
    if (url.pathname === '/manifest.json') {
      if (!hideEmptyLeagues) return json(manifest(env), 200, { 'cache-control': 'public, max-age=300' });
      const rows = visibleCatalogs(env);
      const schedule = await loadFixtures(scheduleEnv, fetchJson, cacheOptions);
      const now = Date.now();
      const live = await liveCatalogEvents(schedule, liveEnv, rows, liveOptions, now);
      const upcoming = scheduledEvents(schedule, { id: 'upcoming_today' }, env, rows, now);
      const visible = rows.filter(row => !row.sport || live.some(event => matchesCatalog(event, row))
        || upcoming.some(event => matchesCatalog(event, row)));
      return json(manifest(env, visible), 200, { 'cache-control': 'no-store' });
    }
    if (url.pathname === '/diagnostics/providers.json') {
      if (url.searchParams.has('posted')) {
        const enabled = String(env.SPORTHUB_POSTED_SCHEDULES) !== 'false';
        const sources = [];
        if (enabled) await postedScheduleFixtures(sources);
        return json({ enabled, sources }, 200, { 'cache-control': 'no-store' });
      }
      if (url.searchParams.has('fixtures')) {
        const data = await loadFixtures(env, fetchJson, cacheOptions);
        return json({ requests: data.requests, upcoming: data.fixtures.filter(data.isUpcoming).length,
          cached: data.cached, refreshedAt: new Date(data.refreshedAt).toISOString(), usedStale: data.usedStale
        }, 200, { 'cache-control': 'no-store' });
      }
      return json(await providerDiagnostics(env), 200, { 'cache-control': 'no-store' });
    }
    const artworkMatch = url.pathname.match(/^\/artwork\/(?:(wide|background)\/)?(sh_[\w-]+)\.svg$/);
    if (artworkMatch) {
      const event = parseId(artworkMatch[2]);
      if (artworkMatch[1] === 'background' && event && !isEmptySport(event)) {
        return detailsBackground(event);
      }
      if (isEmptySport(event)) {
        if (artworkMatch[1] === 'wide' && OPTIONAL_SPORT_IDS.has(event.sport)) {
          return scoreboardPoster({ ...event, empty: true }, false);
        }
        return matchupPoster({ empty: true, competition: emptySport(event.sport).competition }, Boolean(artworkMatch[1]));
      }
      if (artworkMatch[1] === 'wide' && typeof event?.name === 'string' && event.name.trim() && event.name.length <= 240) {
        return scoreboardPoster(event, isPosterMatchup(event));
      }
      if (isPosterMatchup(event)) {
        return matchupPoster({ ...event, competition: String(event.competition || '') }, Boolean(artworkMatch[1]));
      }
      if (typeof event?.name === 'string' && event.name.trim() && event.name.length <= 240) {
        return eventPoster(event, promotionArtwork(event), Boolean(artworkMatch[1]));
      }
      return json({ error: 'Invalid artwork' }, 400);
    }
    const catalogMatch = url.pathname.match(/^\/catalog\/tv\/([^/]+?)(?:\/(.*))?\.json$/);
    if (catalogMatch) {
      const catalogId = decodeURIComponent(catalogMatch[1]);
      const availableCatalogs = visibleCatalogs(env);
      const catalog = availableCatalogs.find(candidate => candidate.id === catalogId);
      if (!catalog) return json({ error: 'Catalog not found' }, 404);
      // These rows contain the complete result set. Never restart discovery for a later page.
      const extras = new URLSearchParams(catalogMatch[2] || url.search);
      if (catalogMatch[2] && [...extras.keys()].some(key => !['search', 'genre', 'skip'].includes(key))) {
        return json({ error: 'Unsupported catalog option' }, 400);
      }
      const skip = extras.get('skip') || '0';
      if (!/^\d+$/.test(skip)) return json({ error: 'Invalid offset' }, 400);
      if (Number(skip) > 0) return json({ metas: [] });
      const genre = extras.get('genre')?.trim().toLowerCase();
      const search = extras.get('search')?.trim().toLowerCase();
      const sport = catalog.sport;
      const includesLive = catalogId === 'live_now' || Boolean(sport);
      const [fixtureData, broadcasts] = await Promise.all([
        loadFixtures(scheduleEnv, fetchJson, cacheOptions),
        catalogId === 'upcoming_today' && String(env.SPORTHUB_POSTED_SCHEDULES) !== 'false'
          ? postedScheduleFixtures(undefined, cacheOptions) : []
      ]);
      const schedule = { ...fixtureData, fixtures: [...fixtureData.fixtures, ...broadcasts] };
      let events;
      if (includesLive) {
        const now = Date.now();
        const live = await liveCatalogEvents(schedule, liveEnv, availableCatalogs, liveOptions, now);
        events = live.filter(event => matchesCatalog(event, catalog));
        if (sport) {
          const upcoming = scheduledEvents(schedule, { ...catalog, id: 'upcoming_today' }, env, availableCatalogs, now);
          events.push(...upcoming.filter(event => !events.some(card => card.start === event.start && sameFixture(card, event))));
        }
      } else {
        events = scheduledEvents(schedule, catalog, env, availableCatalogs);
      }
      const metas = events.map(event => metaOf(event, publicBase || url.origin, artworkExtension))
        .filter(meta => (!genre || genre === 'all' || meta.genres.some(label => label.toLowerCase() === genre))
          && (!search || meta.name.toLowerCase().includes(search)));
      if (includesLive && verifyLive && (!metas.length || events.some(event => event.broadcastEnd))) {
        return json({ metas, cacheMaxAge: 0, staleRevalidate: 0, staleError: 0 }, 200, { 'cache-control': 'no-store' });
      }
      return json({ metas, cacheMaxAge: 15, staleRevalidate: 10, staleError: 30 }, 200, { 'cache-control': 'public, max-age=15' });
    }
    const metaMatch = url.pathname.match(/^\/meta\/(tv|series)\/(sh_[^/]+)\.json$/);
    if (metaMatch) {
      const payload = parseId(decodeURIComponent(metaMatch[2])); if (!payload) return json({ meta: null }, 400);
      const fallback = { ...payload, sourceIds: arr(payload.sources), name: payload.name || 'Sports event', competition: payload.competition || '', sport: payload.sport || 'other' };
      const meta = metaOf(fallback, publicBase || url.origin, artworkExtension, metaMatch[2]);
      if (metaMatch[1] === 'series') {
        meta.type = 'series';
        meta.videos = [{ id: meta.id, title: meta.name, season: 1, episode: 1 }];
      }
      return json({ meta, cacheMaxAge: 5 });
    }
    const streamMatch = url.pathname.match(/^\/stream\/(?:tv|series)\/(sh_[^/]+)\.json$/);
    if (streamMatch) {
      const payload = parseId(decodeURIComponent(streamMatch[1])); if (!payload) return json({ streams: [] }, 400);
      const sources = [...arr(payload.sources)];
      const knownSources = sources.length;
      let matchedEvents = 0;
      const canDiscover = sources.length || (Number.isFinite(payload.start) && payload.start <= Date.now());
      const fast = env.SPORTHUB_FAST_RESPONSES === 'true';
      const started = performance.now();
      const preloaded = new Map();
      if (fast && payload.sport) {
        const providers = new Set();
        for (const source of sources) {
          if (!Object.hasOwn(PROVIDER_LABELS, source?.provider) || providers.has(source.provider)) continue;
          providers.add(source.provider);
          const diagnostic = {};
          preloaded.set(streamSourceKey(source), {
            diagnostic, streams: sourceStreams(source, env, 12000, diagnostic).catch(() => [])
          });
          if (providers.size >= 3) break;
        }
      }
      if (canDiscover && payload.sport) {
        const startedGame = Number.isFinite(payload.start) && payload.start <= Date.now();
        const fixture = { ...payload, upcoming: payload.upcoming && !startedGame, status: payload.upcoming && !startedGame ? '' : 'live' };
        const discoveryEnv = fast && preloaded.size
          ? { ...env, reuseCatalogs: Boolean(waitUntil), SPORTHUB_CATALOG_TIMEOUT_MS: 3500 } : env;
        const matches = (await allEvents(discoveryEnv, [fixture], fixture.sport)).filter(event => sameFixture(event, fixture));
        matchedEvents = matches.length;
        if (matches.length === 1) {
          for (const source of matches[0].sourceIds) {
            if (!sources.some(existing => existing.provider === source.provider && existing.id === source.id
                && Boolean(existing.viaAio) === Boolean(source.viaAio))) sources.push(source);
          }
        }
      }
      // Repeated references must not use up a provider's three lookup slots.
      const uniqueSources = new Set();
      const sourceCounts = new Map();
      const selected = sources.filter(source => {
        if (!Object.hasOwn(PROVIDER_LABELS, source?.provider)) return false;
        const key = streamSourceKey(source);
        if (uniqueSources.has(key)) return false;
        uniqueSources.add(key);
        const count = sourceCounts.get(source.provider) || 0;
        if (count >= 3) return false;
        sourceCounts.set(source.provider, count + 1);
        return true;
      });
      const showDiagnostics = url.searchParams.has('diagnostics');
      const diagnostics = showDiagnostics || env.onStreamResult
        ? selected.map(source => ({ provider: PROVIDER_LABELS[source.provider] })) : undefined;
      const selection = showDiagnostics ? { knownSources, matchedEvents, newSources: sources.length - knownSources } : undefined;
      const streams = await fetchStreams(selected, env, diagnostics, undefined, preloaded, { waitUntil, started, selection });
      if (selection) selection.totalMs = Math.round(performance.now() - started);
      env.onStreamResult?.(streams.length, diagnostics.some(d => d.error || d.badGateway || d.timeout));
      return json({ streams, diagnostics: showDiagnostics ? diagnostics : undefined, selection, cacheMaxAge: 2, staleRevalidate: 0, staleError: 0 }, 200, { 'cache-control': 'no-store' });
    }
    return json({ error: 'Not found' }, 404);
  }
};
export { SPORTS, SPORT_ICONS, PROVIDERS, eventFrom, sameFixture, mergeEvents, makeId, parseId, manifest, metaOf, sportFrom, appendPath, isUsableStream, isEnglishStream };
