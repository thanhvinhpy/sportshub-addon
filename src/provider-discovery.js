import { OPTIONAL_SPORT_IDS, norm, cleanName, query, arr, decodeCnc, eligibleEvent, isPromo, cleanEventDescription, eventFrom, sameFixture, mergeBadges, mergeEvents, collegeGame, findFixture } from './event-matching.js';
import { PROVIDERS, CNC_SD_CATALOG, penguPlaySport, nuvioCatalogSport, AIO_PROVIDERS, fetchJson, appendPath } from './providers.js';
import { fetchStreams } from './stream-selection.js';

// Share short-lived listing data only. Playback URLs and provider failures are never cached here.
const catalogPages = new Map();
async function catalogPage(url, env, cf) {
  if (!cf || env.FETCH_AIOSTREAMS || !env.reuseCatalogs) {
    return fetchJson(url, env.SPORTHUB_CATALOG_TIMEOUT_MS, cf, env.FETCH_AIOSTREAMS);
  }
  const saved = catalogPages.get(url);
  if (saved?.until > Date.now()) return saved.data;
  const data = await fetchJson(url, env.SPORTHUB_CATALOG_TIMEOUT_MS, cf);
  if (Array.isArray(data?.metas) && data.metas.length && data.metas.length <= 500) {
    if (catalogPages.size >= 12) catalogPages.delete(catalogPages.keys().next().value);
    catalogPages.set(url, { data, until: Date.now() + 15000 });
  }
  return data;
}

async function providerCatalog(p, env, filter = true, aioCatalog) {
  const path = `catalog/${p.type}/${encodeURIComponent(aioCatalog || p.catalog)}.json`;
  const base = aioCatalog ? env.AIOSTREAMS_MANIFEST_URL : env[p.env];
  const cf = env.SPORTHUB_FAST_RESPONSES === 'true' ? {
    cacheEverything: true, cacheTtlByStatus: { '200-299': 25, '300-599': 0 }
  } : undefined;
  const data = await catalogPage(appendPath(base, path), env, cf);
  if (!Array.isArray(data?.metas)) throw new Error('Invalid catalog response');
  const sportHint = p.key === 'PP' ? penguPlaySport(aioCatalog || '')
    : p.key === 'NUVIO' ? nuvioCatalogSport(aioCatalog || '') : undefined;
  const events = data.metas.map(x => eventFrom(x, p.key, filter, sportHint)).filter(Boolean);
  const fallbackSources = p.key === 'CNC' && CNC_SD_CATALOG.test(aioCatalog || '')
    ? data.metas.flatMap(cncSdSource) : [];
  if (aioCatalog) for (const event of events) event.sourceIds[0].viaAio = true;
  return { events, fallbackSources, catalogEntries: data.metas.length };
}
function aioCatalogs(manifest, provider, sport) {
  return arr(manifest?.catalogs).filter(entry => entry.type === provider.type &&
    !/highlights?|replays?/i.test(`${entry.id} ${entry.name || ''}`) &&
    (entry.id === provider.catalog || String(entry.id).endsWith(`.${provider.catalog}`) ||
      (provider.key === 'PP' && penguPlaySport(entry.id) && (!sport || penguPlaySport(entry.id) === sport)) ||
      (provider.key === 'NUVIO' && nuvioCatalogSport(entry.id) && (!sport || nuvioCatalogSport(entry.id) === sport
        || (sport === 'boxing' && nuvioCatalogSport(entry.id) === 'mma'))) ||
      (provider.key === 'CNC' && (CNC_SD_CATALOG.test(entry.id) || /(?:^|\.)cnc_[a-z]+LiveEvents_tv$/i.test(entry.id)))));
}
async function aioManifest(env) {
  return fetchJson(env.AIOSTREAMS_MANIFEST_URL, 6000, {
    cacheEverything: true, cacheTtlByStatus: { '200-299': 90, '400-599': 0 }
  }, env.FETCH_AIOSTREAMS);
}
async function catalogForProvider(provider, env, manifest, filter = true, sport, takeFetch = () => true) {
  const catalogs = aioCatalogs(manifest, provider, sport).filter(() => takeFetch());
  if (catalogs.length) {
    const results = await Promise.allSettled(catalogs.map(catalog => providerCatalog(provider, env, filter, catalog.id)));
    const available = results.filter(result => result.status === 'fulfilled');
    if (available.length) return {
      transport: 'AIOStreams',
      events: available.flatMap(result => result.value.events),
      fallbackSources: available.flatMap(result => result.value.fallbackSources),
      catalogEntries: available.reduce((sum, result) => sum + result.value.catalogEntries, 0)
    };
    if (!env[provider.env]) throw results[0].reason;
  }
  return env[provider.env] && takeFetch() ? providerCatalog(provider, env, filter) : { events: [], catalogEntries: 0 };
}
async function discoverLiveEvents(env, checkAllAddOnCards, checkScoreboard, progress) {
  const manifest = env.AIOSTREAMS_MANIFEST_URL ? await aioManifest(env).catch(() => null) : null;
  const choices = ['NUVIO', 'PP', 'CNC'].map(key => {
    const provider = AIO_PROVIDERS.find(candidate => candidate.key === key);
    const catalog = aioCatalogs(manifest, provider).find(entry =>
      entry.id === provider.catalog || entry.id.endsWith('.' + provider.catalog));
    return catalog || env[provider.env] ? { provider, catalog } : null;
  });
  const [nuvio, pengu, cnc] = choices;
  const selected = [nuvio, pengu || cnc].filter(Boolean);
  if (checkScoreboard) {
    selected.splice(0, selected.length, ...choices.filter(Boolean));
    for (const provider of AIO_PROVIDERS) {
      const extra = aioCatalogs(manifest, provider).filter(catalog =>
        /(?:^|\.)(?:pp-live-mma|nuvio_sports_mma|cnc_LIVEEVENTSSD_tv|stremverse_live_events|streamed-events-live-now)$/i.test(catalog.id));
      selected.push(...extra.map(catalog => ({ provider, catalog })));
    }
    if (nuvio?.catalog && env.NUVIO_MANIFEST_URL) selected.push({ provider: nuvio.provider });
    const additional = AIO_PROVIDERS.flatMap(provider => aioCatalogs(manifest, provider)
      .filter(catalog => OPTIONAL_SPORT_IDS.has(provider.key === 'PP' ? penguPlaySport(catalog.id)
        : provider.key === 'NUVIO' ? nuvioCatalogSport(catalog.id) : undefined)
        || (provider.key === 'CNC' && /(?:^|\.)cnc_PlayZTVLiveEvents_tv$/i.test(catalog.id)))
      .map(catalog => ({ provider, catalog })));
    selected.push(...additional.slice(0, 2));
  }
  const unique = new Map(selected.map(choice => [choice.provider.key + ':' + (choice.catalog?.id || ''), choice]));
  const catalogKey = (provider, catalog) => provider.key + ":" + (catalog?.id || "");
  const requests = [...unique.values()].slice(0, 11);
  const results = await Promise.allSettled(requests.map(async ({ provider, catalog }) => {
    const { events, fallbackSources } = await providerCatalog(provider, env, !checkScoreboard, catalog?.id);
    const cards = events.filter(event => event.sport !== 'other' || event.teamB)
      .filter(event => !/\b(?:network|channel)(?:\s+(?:HD|FHD|UHD|4K))?$/i.test(event.name))
      .map(({ raw, ...event }) => ({
        ...event, catalogKey: catalogKey(provider, catalog), college: collegeGame({ ...event, raw }),
        eligible: !checkScoreboard || (event.sport === 'other' && Boolean(event.sportLabel)) || eligibleEvent(event.sport, raw, decodeCnc(event.id), event.competition)
      }));
    if (!checkScoreboard) return cards;
    progress?.cards.push(...cards);
    return [...cards, ...fallbackSources.map(({ teamA, teamB, source }) => ({
      teamA, teamB, provider: source.provider, sport: 'other', sourceIds: [source], onlyScoreboard: true
    }))];
  }));
  results.forEach((result, i) => {
    if (result.status === 'rejected') progress?.failed.add(catalogKey(requests[i].provider, requests[i].catalog));
  });
  const events = results.flatMap(result => result.status === 'fulfilled' ? result.value : []);
  if (checkAllAddOnCards && !events.length && env.AIOSTREAMS_MANIFEST_URL && !manifest) return null;
  if (checkAllAddOnCards && !events.length && results.some(result => result.status === 'rejected')) return null;
  if (checkAllAddOnCards) return events;
  const otherEvents = mergeEvents(events.filter(event => event.sport === 'other'));
  // Keep catalog refreshes bounded even when an add-on lists hundreds of events.
  const candidates = otherEvents.sort((a, b) => b.sourceIds.length - a.sourceIds.length).slice(0, 8);
  const checked = await Promise.all(candidates.map(async event => {
    const streams = await fetchStreams(event.sourceIds.slice(0, 2), env, undefined, 2500);
    return streams.length ? event : null;
  }));
  return [...events.filter(event => event.sport !== 'other'), ...checked.filter(Boolean)];
}
function expandCncTeamName(name) {
  return String(name ?? '').trim().replace(/^US\s+(?=\S)/i, 'Union Sportive ');
}
function cncSdSource(item) {
  if (!item?.id?.startsWith('cnc:') || isPromo(item)) return [];
  const poster = query(item.poster);
  if (poster.get('isEnded') === 'true' || poster.get('isLive') === 'false') return [];
  const name = cleanName(item.name || item.title).replace(/\s+---\s+CH\s+\d+$/i, '');
  const [teamA, teamB, extra] = name.split(/\s+(?:vs\.?|v\.?|@)\s+/i).map(expandCncTeamName);
  return teamA && teamB && !extra
    ? [{ teamA, teamB, source: { provider: 'CNC', id: item.id, viaAio: true } }]
    : [];
}
async function allEvents(env, fixtureData = [], sport) {
  const manifest = env.AIOSTREAMS_MANIFEST_URL ? await aioManifest(env).catch(() => null) : null;
  const configured = AIO_PROVIDERS.filter(p => env[p.env] || aioCatalogs(manifest, p, sport).length);
  // Leave room for the stream endpoints and playlist checks in the same request.
  let remaining = 9;
  const takeFetch = () => remaining-- > 0;
  const lookups = [];
  const nuvio = PROVIDERS[0];
  // Query the configured direct source alongside AIOStreams so either route can supply the event.
  if (env.NUVIO_MANIFEST_URL && aioCatalogs(manifest, nuvio, sport).length && takeFetch()) {
    lookups.push(providerCatalog(nuvio, env, false));
  }
  // CNCVerse can advertise many catalogs. Give the other providers their turn first.
  const cnc = configured.find(provider => provider.key === 'CNC');
  lookups.push(...configured.filter(provider => provider !== cnc)
    .map(provider => catalogForProvider(provider, env, manifest, false, sport, takeFetch)));
  if (cnc) lookups.push(catalogForProvider(cnc, env, manifest, false, sport, takeFetch));
  const [results, fixtures] = await Promise.all([
    Promise.allSettled(lookups),
    fixtureData
  ]);
  const events = results.flatMap(r => r.status === 'fulfilled' ? r.value.events : []);
  const live = mergeEvents(events.filter(event => event.provider !== 'STREMVERSE').flatMap(event => {
    const fixture = findFixture(event, fixtures);
    if (!fixture && event.provider === 'CNC' && event.sport === 'other' && !decodeCnc(event.id)) return [];
    const updated = fixture ? { ...event, ...fixture } : event;
    if (fixture) mergeBadges(updated, event);
    const classification = fixture ? { category: fixture.category, competition: fixture.competition } : event.raw;
    const cnc = !fixture && event.provider === 'CNC' ? decodeCnc(event.id) : null;
    return eligibleEvent(updated.sport, classification, cnc, updated.competition)
      && (env.SPORTHUB_HIDE_COLLEGE_GAMES !== 'true' || !collegeGame(updated)) ? [updated] : [];
  }));
  // StremVerse catalog cards can lack sport and status. Only add a standalone
  // card when the scoreboard confirms the matchup is in progress.
  const activeFixtures = fixtures.filter(fixture => !fixture.upcoming && /^live$/i.test(fixture.status || ''));
  for (const event of events.filter(candidate => candidate.provider === 'STREMVERSE')) {
    const matches = live.filter(match => sameFixture({ ...event, sport: match.sport }, match));
    if (matches.length === 1) {
      const match = matches[0];
      if (!match.sourceIds.some(source => source.provider === event.provider && source.id === event.id)) {
        match.sourceIds.push(...event.sourceIds);
      }
    } else if (!matches.length) {
      const fixture = findFixture({ ...event, sport: 'other' }, activeFixtures);
      if (fixture && eligibleEvent(fixture.sport, fixture, null, fixture.competition)
          && (env.SPORTHUB_HIDE_COLLEGE_GAMES !== 'true' || !collegeGame(fixture))) {
        live.push({
          ...event, ...fixture,
          description: cleanEventDescription(fixture.sport, fixture.competition, fixture.teamA, fixture.teamB)
        });
      }
    }
  }
  // SD entries can lack sport and live status. Use them as streams for corroborated live games.
  for (const candidate of results.flatMap(r => r.status === 'fulfilled' ? r.value.fallbackSources || [] : [])) {
    const exact = [];
    const similar = [];
    const candidateTeams = [norm(candidate.teamA), norm(candidate.teamB)].sort().join('|');
    for (const event of live) {
      const teamA = expandCncTeamName(event.teamA);
      const teamB = expandCncTeamName(event.teamB);
      if ([norm(teamA), norm(teamB)].sort().join('|') === candidateTeams) exact.push(event);
      else if (sameFixture({ ...event, teamA, teamB }, { ...candidate, sport: event.sport })) similar.push(event);
    }
    const matches = exact.length ? exact : similar;
    if (matches.length !== 1) continue;
    const event = matches[0];
    if (!event.sourceIds.some(source => source.provider === 'CNC' && source.id === candidate.source.id)) {
      event.sourceIds.push(candidate.source);
    }
  }
  return live;
}

export { discoverLiveEvents, providerCatalog, aioCatalogs, aioManifest, catalogForProvider, allEvents };
