import { fetchApiSports, fetchPwhl } from './metadata-sources.js';
import { enabledCatalogs, lowerSoccerLeagues, optionalSports, uefaSoccerLeagues } from '../docs/catalogs.js';

import { defaultTimeZone, validatedTimeZone } from './time-zone.js';
const FIXTURE_SPORTS = [
  '', 'Soccer', 'Ice Hockey', 'Fighting', 'Boxing', 'Tennis', 'Motorsport', 'Rugby', 'Volleyball', 'Darts', 'Cricket'
];
function extraFixtureSports(env) {
  const enabled = new Set(enabledCatalogs(env.SPORTHUB_CATALOGS).map(row => row.sport));
  return [...optionalSports, ['winter', 'Skiing'], ['extreme', 'Extreme Sports']]
    .filter(([id, sport]) => enabled.has(id) && !FIXTURE_SPORTS.includes(sport)).map(([, sport]) => sport);
}
const SCOREBOARDS = [
  ['football/nfl', 'American Football', 'NFL'], ['basketball/nba', 'Basketball', 'NBA'],
  ['football/college-football', 'American Football', 'NCAA Football', '90'],
  ['basketball/mens-college-basketball', 'Basketball', 'NCAA Basketball', '50'],
  ['basketball/wnba', 'Basketball', 'WNBA'], ['hockey/nhl', 'Ice Hockey', 'NHL'], ['hockey/pwhl', 'Ice Hockey', 'PWHL'],
  ['baseball/mlb', 'Baseball', 'MLB'], ['soccer/eng.1', 'Soccer', 'Premier League'],
  ['soccer/esp.1', 'Soccer', 'La Liga'], ['soccer/ita.1', 'Soccer', 'Serie A'],
  ['soccer/ger.1', 'Soccer', 'Bundesliga'], ['soccer/fra.1', 'Soccer', 'Ligue 1'],
  ['soccer/uefa.champions', 'Soccer', 'UEFA Champions League'],
  ['mma/ufc', 'MMA', 'UFC'], ['mma/pfl', 'MMA', 'PFL'], ['racing/f1', 'Motorsport', 'Formula 1']
];
const LACROSSE_SCOREBOARDS = [
  ['lacrosse/nll', 'Lacrosse', 'National Lacrosse League'],
  ['lacrosse/pll', 'Lacrosse', 'Premier Lacrosse League']
];
const cacheOptions = { cacheEverything: true, cacheTtlByStatus: { '200-299': 600, '429': 120, '400-428': 0, '430-599': 0 } };
const minutes = count => count * 60 * 1000;
const staleLimit = minutes(360);
const localDate = new Intl.DateTimeFormat('en-CA', {
  timeZone: defaultTimeZone, year: 'numeric', month: '2-digit', day: '2-digit'
});
const localTime = new Intl.DateTimeFormat('en-CA', {
  timeZone: defaultTimeZone, hour: 'numeric', minute: '2-digit', hourCycle: 'h12', timeZoneName: 'short'
});

function fixtureFrom(row) {
  const timestamp = row.strTimestamp || (row.dateEvent && row.strTime && `${row.dateEvent}T${row.strTime}`);
  const start = Date.parse(timestamp && /(?:Z|[+-]\d{2}:?\d{2})$/i.test(timestamp) ? timestamp : `${timestamp}Z`);
  return {
    id: row.idEvent, start,
    competition: row.strLeague || '', category: row.strSport || '',
    teamA: row.strHomeTeam || '', teamB: row.strAwayTeam || '',
    badgeA: row.strHomeTeamBadge, badgeB: row.strAwayTeamBadge,
    status: row.strStatus || '', postponed: row.strPostponed
  };
}

async function cachedSchedule(path, ttl, { cache, origin, waitUntil, now = Date.now() }, load, canCache = value => value != null) {
  if (!cache || !origin) return load();
  const key = new Request(new URL(`/.sportshub-cache/${path}`, origin));
  try {
    const response = await cache.match(key);
    const snapshot = response && await response.json();
    if (snapshot?.expiresAt > now) return snapshot.value;
  } catch { /* The edge cache is best effort. */ }

  const value = await load();
  if (canCache(value)) {
    const saved = Promise.resolve().then(() => cache.put(key, Response.json({ value, expiresAt: now + ttl * 1000 }, {
      headers: { 'cache-control': `public, max-age=${ttl}` }
    }))).catch(() => {});
    if (waitUntil) waitUntil(saved);
    else await saved;
  }
  return value;
}

export async function postedScheduleFixtures(diagnostics, options = {}) {
  if (diagnostics) return fetchPostedSchedules(diagnostics);
  const result = await cachedSchedule('posted-schedules/v2', 600, options, async () => {
    const sources = [];
    const fixtures = await fetchPostedSchedules(sources);
    return { fixtures, complete: sources.every(source => Number.isInteger(source.fixtures)) };
  }, snapshot => snapshot.complete);
  return result.fixtures;
}

async function fetchPostedSchedules(diagnostics) {
  const sports = [['rugby-union', 'Rugby'], ['volleyball', 'Volleyball'], ['fighting', 'MMA']];
  const pages = await Promise.allSettled(sports.map(async ([slug, category], index) => {
    const response = await fetch(`https://www.whatsportson.com/sport/${slug}-on-tv-today`, {
      signal: AbortSignal.timeout(5000), redirect: 'follow', cf: cacheOptions
    });
    if (diagnostics) diagnostics[index] = { sport: slug, status: response.status };
    if (!response.ok) return [];
    const html = await response.text();
    const fixtures = new Map();
    for (const [, data] of html.matchAll(/<script\b[^>]*\btype=["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi)) {
      let listing;
      try { listing = JSON.parse(data); } catch { continue; }
      for (const event of Array.isArray(listing?.['@graph']) ? listing['@graph'] : []) {
        if (event?.['@type'] !== 'SportsEvent' || typeof event.name !== 'string' || !event.name.trim()
            || typeof event['@id'] !== 'string' || event.eventStatus !== 'https://schema.org/EventScheduled'
            || !/(?:Z|[+-]\d{2}:?\d{2})$/i.test(event.startDate || '')) continue;
        const teams = (Array.isArray(event.performer) ? event.performer : [])
          .filter(performer => performer?.['@type'] === 'SportsTeam' && typeof performer.name === 'string');
        if (category !== 'MMA' && teams.length !== 2) continue;
        const fixture = fixtureFrom({
          idEvent: `whatson:${event['@id']}`, strTimestamp: event.startDate,
          strHomeTeam: category === 'MMA' ? event.name : teams[0].name,
          strAwayTeam: category === 'MMA' ? '' : teams[1].name,
          strLeague: event.organizer?.name, strSport: category
        });
        const end = /(?:Z|[+-]\d{2}:?\d{2})$/i.test(event.endDate || '') ? Date.parse(event.endDate) : undefined;
        if (Number.isFinite(fixture.start)) fixtures.set(fixture.id, { ...fixture, end, title: event.name, provider: 'whatson' });
      }
    }
    if (diagnostics) diagnostics[index].fixtures = fixtures.size;
    return [...fixtures.values()];
  }));
  if (diagnostics) pages.forEach((page, index) => {
    if (page.status === 'rejected') diagnostics[index] = { sport: sports[index][0], status: page.reason?.name || 'fetch failed' };
  });
  return pages.flatMap(page => page.status === 'fulfilled' ? page.value : []);
}

function selectedSoccerLeagues(rows) {
  const ids = new Set(rows.map(row => row.id));
  return [...lowerSoccerLeagues, ...uefaSoccerLeagues]
    .filter(([key]) => ids.has('league_' + key));
}

function scoreboardQueries(date, rows, scoreboardDays, maximum) {
  const day = date.replaceAll('-', '');
  const adjacentDay = offset => new Date(Date.parse(date) + offset * 86400000).toISOString().slice(0, 10).replaceAll('-', '');
  const feeds = [...SCOREBOARDS];
  for (const [, league, , slug] of selectedSoccerLeagues(rows)) if (slug) feeds.push(['soccer/' + slug, 'Soccer', league]);
  if (rows.some(row => row.group === 'arabian_soccer')) feeds.push(['soccer/ksa.1', 'Soccer', 'Saudi Pro League']);
  if (rows.some(row => row.sport === 'lacrosse')) feeds.push(...LACROSSE_SCOREBOARDS);
  const days = scoreboardDays?.map(day => day.replaceAll('-', ''));
  const queries = days ? days.flatMap(day => feeds.map(feed => [...feed.slice(0, 3), feed[3], day]))
    : feeds.map(([path, category, competition, group]) => [path, category, competition, group,
      category === 'Motorsport' ? adjacentDay(-3) + '-' + adjacentDay(1)
        : category === 'MMA' ? day + '-' + adjacentDay(1) : day]);
  return queries.slice(0, maximum);
}

async function scoreboardFixtures(queries, fetchJson) {
  const results = await Promise.allSettled(queries.map(async ([path, category, competition, group, days]) => {
    const params = new URLSearchParams({ dates: days });
    if (group) {
      params.set('groups', group);
      params.set('limit', '500');
    }
    const data = await fetchJson(`https://site.api.espn.com/apis/site/v2/sports/${path}/scoreboard?${params}`, 8000, cacheOptions);
    return (data.events || []).flatMap(event => {
      if (category === 'MMA' || category === 'Motorsport') {
        const sessions = category === 'MMA' ? [event] : (event.competitions || []);
        return sessions.flatMap(session => {
          const status = session.status?.type;
          if (!event.name || /cancel|postpon|abandon/i.test(status?.name)) return [];
          const sessionName = { Qual: 'Qualifying', Sprint: 'Sprint', Race: 'Race' }[session.type?.abbreviation];
          if (category === 'Motorsport' && !sessionName) return [];
          const title = sessionName ? `${event.name} · ${sessionName}` : event.name;
          const fixture = fixtureFrom({
            idEvent: `espn:${path}:${event.id}:${session.id}`, strTimestamp: session.date,
            strLeague: competition, strSport: category, strHomeTeam: title,
            strStatus: status?.completed || status?.state === 'post' ? 'finished' : status?.state === 'in' ? 'live' : ''
          });
          return [{ ...fixture, title }];
        });
      }
      const competitors = event.competitions?.[0]?.competitors;
      const home = competitors?.find(entry => entry.homeAway === 'home')?.team;
      const away = competitors?.find(entry => entry.homeAway === 'away')?.team;
      const status = event.status?.type;
      if (!home?.displayName || !away?.displayName || /cancel|postpon|abandon/i.test(status?.name)) return [];
      return [fixtureFrom({
        idEvent: `espn:${path}:${event.id}`, strTimestamp: event.date, strLeague: competition,
        strSport: category, strHomeTeam: home.displayName, strAwayTeam: away.displayName,
        strHomeTeamBadge: home.logo, strAwayTeamBadge: away.logo,
        strStatus: status?.completed ? 'finished' : status?.state === 'in' ? 'live' : ''
      })];
    });
  }));
  return { fixtures: results.flatMap(result => result.status === 'fulfilled' ? result.value : []),
    failed: results.some(result => result.status === 'rejected') };
}

async function openLigaFixtures(feeds, fetchJson) {
  const results = await Promise.allSettled(feeds.map(async ([slug, competition]) => {
    const matches = await fetchJson('https://api.openligadb.de/getmatchdata/' + slug, 6500, {
      cacheEverything: true, cacheTtlByStatus: { '200-299': 900, '400-599': 0 }
    });
    return matches.flatMap(match => {
      if (!match.matchID || !match.team1?.teamName || !match.team2?.teamName) return [];
      return [fixtureFrom({
        idEvent: 'openligadb:' + match.matchID, strTimestamp: match.matchDateTimeUTC,
        strLeague: competition, strSport: 'Soccer', strHomeTeam: match.team1.teamName,
        strAwayTeam: match.team2.teamName, strStatus: match.matchIsFinished ? 'finished' : ''
      })];
    });
  }));
  return results.flatMap(result => result.status === 'fulfilled' ? result.value : []);
}

async function motoGpFixtures(date, fetchJson, options) {
  const base = 'https://api.motogp.pulselive.com/motogp/v1/results/';
  const year = date.slice(0, 4);
  const calendar = await cachedSchedule(`motogp/v1/calendar/${year}`, 43200, options, async () => {
    const seasons = await fetchJson(base + 'seasons', 6000, cacheOptions);
    const season = seasons.find(entry => entry.year === Number(year));
    if (!season) return null;
    const seasonId = encodeURIComponent(season.id);
    const events = await fetchJson(base + 'events?seasonUuid=' + seasonId, 6000, cacheOptions);
    if (!Array.isArray(events)) throw new Error('Invalid MotoGP calendar');
    return { seasonId, events };
  });
  const event = calendar?.events.find(entry => !entry.test && entry.date_start <= date && entry.date_end >= date);
  if (!event) return [];
  const category = await cachedSchedule(`motogp/v1/category/${calendar.seasonId}`, 43200, options, async () => {
    const categories = await fetchJson(base + 'categories?seasonUuid=' + calendar.seasonId, 6000, cacheOptions);
    return categories.find(entry => /^MotoGP\b/i.test(entry.name));
  });
  if (!category) return [];
  const params = new URLSearchParams({ eventUuid: event.id, categoryUuid: category.id });
  const sessions = await fetchJson(base + 'sessions?' + params, 6000, cacheOptions);
  return sessions.flatMap(session => {
    const name = { Q: 'Qualifying', SPR: 'Sprint', RAC: 'Race' }[session.type];
    if (!name || /cancel|postpon|abandon/i.test(session.status)) return [];
    const venue = event.name.replace(/^grand prix of\s+/i, '').toLowerCase()
      .replace(/\b\p{L}/gu, letter => letter.toUpperCase());
    const title = `MotoGP ${venue} · ${name}${name === 'Qualifying' && session.number ? ' ' + session.number : ''}`;
    const fixture = fixtureFrom({
      idEvent: `motogp:${session.id}`, strTimestamp: session.date, strLeague: 'MotoGP',
      strSport: 'Motorsport', strHomeTeam: title,
      strStatus: /finished|completed/i.test(session.status) ? 'finished'
        : /^(?:live|in progress|running)$/i.test(session.status) ? 'live' : ''
    });
    return [{ ...fixture, title }];
  });
}

async function sportsDbSchedules(queries, fetchJson, { now, cache, origin, waitUntil, settingsHash, requestBudget }) {
  const key = cache && origin && new Request(new URL(`/.sportshub-cache/sportsdb/v1/${settingsHash}`, origin));
  let previous;
  if (key) {
    try {
      const response = await cache.match(key);
      if (response) previous = await response.json();
    } catch { /* The edge cache is best effort. */ }
  }
  const pages = Object.fromEntries(queries.flatMap(({ id }) => {
    const page = previous?.pages?.[id];
    if (page?.fetchedAt > now - staleLimit) return [[id, page]];
    return page?.attemptedAt > now - staleLimit ? [[id, { attemptedAt: page.attemptedAt }]] : [];
  }));
  let retryAt = previous?.retryAt || 0;
  const results = new Map();
  const pending = queries.filter(({ id }) => {
    const page = pages[id];
    if (!(page?.fetchedAt > now - minutes(20))) return true;
    results.set(id, { value: page.value, outcome: 'cached' });
    return false;
  }).sort((a, b) => (pages[a.id]?.attemptedAt || 0) - (pages[b.id]?.attemptedAt || 0));
  // Leave room for the scoreboard, MotoGP, and posted schedule requests.
  const batchBudget = Math.min(pending.length, requestBudget);
  for (let offset = 0; offset < batchBudget && retryAt <= now; offset += 5) {
    const batch = pending.slice(offset, Math.min(offset + 5, batchBudget));
    const settled = await Promise.allSettled(batch.map(async ({ url }) => {
      const value = await fetchJson(url, 8000, cacheOptions);
      if (!value || !(value.events === null || Array.isArray(value.events))) throw new Error('Invalid fixture page');
      return value;
    }));
    for (const [index, result] of settled.entries()) {
      const { id } = batch[index];
      if (result.status === 'fulfilled') {
        pages[id] = { fetchedAt: now, attemptedAt: now, value: result.value };
        results.set(id, { value: result.value, outcome: 'ok' });
      } else {
        const outcome = /^HTTP (\d{3})$/.exec(result.reason?.message)?.[1] || 'failed';
        if (outcome === '429') retryAt = Math.max(retryAt, now + Math.max(minutes(2), result.reason?.retryAfterMs || 0));
        pages[id] = { ...pages[id], attemptedAt: now };
        results.set(id, { outcome, value: pages[id]?.value, staleAt: pages[id]?.fetchedAt });
      }
    }
  }
  if (key && results.size > queries.length - pending.length) {
    const saved = Promise.resolve().then(() => cache.put(key, Response.json({ pages, retryAt }, {
      headers: { 'cache-control': 'public, max-age=21600' }
    }))).catch(() => {});
    if (waitUntil) waitUntil(saved);
    else await saved;
  }
  return queries.map(({ id }) => results.get(id) || {
    outcome: 'deferred', value: pages[id]?.value, staleAt: pages[id]?.fetchedAt
  });
}

async function metadataSnapshot(env, fetchJson, date, now, previous, scheduleCache, quick = false, timeZone = defaultTimeZone, utcDates = null, scoreboardDays = null) {
  const midnight = Date.parse(`${date}T00:00:00Z`);
  const key = encodeURIComponent(env.THESPORTSDB_API_KEY || '123');
  const apiKey = env.API_SPORTS_KEY?.trim();
  const sports = [
    ...FIXTURE_SPORTS,
    ...extraFixtureSports(env)
  ]
    .filter(sport => !apiKey || !['Soccer', 'Ice Hockey'].includes(sport));
  const dates = utcDates ?? [0, 1].map(offset => new Date(midnight + offset * 86400000).toISOString().slice(0, 10));
  const queries = dates.flatMap(utcDate => {
    const base = `https://www.thesportsdb.com/api/v1/json/${key}/eventsday.php?d=${utcDate}`;
    return sports.map(sport => ({
      id: `${utcDate}/${sport}`,
      url: sport ? `${base}&s=${encodeURIComponent(sport)}` : base
    }));
  });
  const selected = enabledCatalogs(env.SPORTHUB_CATALOGS);
  const openLigaFeeds = selectedSoccerLeagues(selected).filter(([, , , , slug]) => slug)
    .map(([, league, , , slug]) => [slug, league]);
  if (selected.some(row => ['sport_soccer', 'league_bundesliga'].includes(row.id))) {
    openLigaFeeds.unshift(['bl1', 'Bundesliga']);
  }
  const feedBudget = (apiKey ? 38 : 42) - openLigaFeeds.length;
  const espnQueries = scoreboardQueries(date, selected, scoreboardDays, feedBudget);
  const sportsDbBudget = feedBudget - espnQueries.length;
  const reuseApi = apiKey && previous?.apiSportsAt > now - minutes(60);
  const deadline = performance.now() + 2800;
  const remaining = () => Math.max(1, Math.ceil(deadline - performance.now()));
  const getJson = quick ? (url, timeout, cf) => fetchJson(url, Math.min(timeout || 8000, remaining()), cf) : fetchJson;
  const get = quick ? (input, options) => fetch(input, { ...options, signal: AbortSignal.timeout(remaining()) }) : fetch;
  const [results, scoreboards, pwhl, api, motoGp, openLiga] = await Promise.all([
    sportsDbSchedules(queries, getJson, { ...scheduleCache, requestBudget: quick ? Math.min(5, sportsDbBudget) : sportsDbBudget }),
    scoreboardFixtures(espnQueries, getJson),
    fetchPwhl(get).then(rows => ({ rows, failed: false }), () => ({ rows: [], failed: true })),
    reuseApi ? null : fetchApiSports(apiKey, date, get, timeZone),
    motoGpFixtures(date, getJson, scheduleCache).then(rows => ({ rows }), () => ({ rows: [], failed: true })),
    openLigaFixtures(openLigaFeeds, getJson)
  ]);
  const fixtures = new Map();
  const add = (fixture, provider, metadataAt = now) => {
    if (!fixture.id || !fixture.teamA || !Number.isFinite(fixture.start) ||
        /cancel|postpon|abandon/i.test(fixture.status) || /^yes$/i.test(fixture.postponed)) return;
    if (Math.abs(fixture.start - midnight) > 3 * 86400000) return;
    if (fixtures.get(fixture.id)?.metadataAt > metadataAt) return;
    fixtures.set(fixture.id, { ...fixture, provider, metadataAt });
  };
  for (const result of results) {
    if (!Array.isArray(result.value?.events)) continue;
    for (const row of result.value.events) {
      if (!row?.idEvent) continue;
      const fixture = fixtureFrom(row);
      if (fixture.teamA || row.strEvent) {
        fixture.title = row.strEvent;
        add({ ...fixture, teamA: fixture.teamA || fixture.title }, 'sportsdb', result.staleAt);
      }
    }
  }
  for (const fixture of scoreboards.fixtures) add(fixture, 'espn');
  for (const fixture of openLiga) add(fixture, 'openligadb');
  for (const fixture of motoGp.rows) add(fixture, 'motogp');
  for (const row of pwhl.rows) add(fixtureFrom(row), 'pwhl');
  for (const row of api?.rows || []) add(fixtureFrom(row), 'apisports');
  const retry = new Set();
  if (results.some(result => !['ok', 'cached'].includes(result.outcome))) retry.add('sportsdb');
  if (scoreboards.failed) retry.add('espn');
  if (openLigaFeeds.length && !openLiga.length) retry.add('openligadb');
  if (pwhl.failed) retry.add('pwhl');
  if (motoGp.failed) retry.add('motogp');
  if (api?.failed || reuseApi) retry.add('apisports');
  for (const fixture of previous?.fixtures || []) {
    if (retry.has(fixture.provider) && !fixtures.has(fixture.id) && fixture.metadataAt > now - staleLimit) {
      fixtures.set(fixture.id, fixture);
    }
  }
  return {
    fixtures: [...fixtures.values()],
    refreshedAt: now,
    ...(quick ? { partial: true } : {}),
    apiSportsAt: apiKey ? (reuseApi ? previous.apiSportsAt : now) : undefined,
    usedStale: [...fixtures.values()].some(fixture => fixture.metadataAt < now),
    requests: results.reduce((counts, { outcome }) => {
      counts[outcome] = (counts[outcome] || 0) + 1;
      return counts;
    }, {})
  };
}

const coldFixtures = new Map();
const pendingFixtureRefreshes = new Set();

export async function loadFixtures(env, fetchJson, {
  now = Date.now(), cache, origin, waitUntil
} = {}) {
  const configuredZone = env.SPORTHUB_TIME_ZONE;
  const timeZone = !configuredZone || configuredZone === defaultTimeZone
    ? defaultTimeZone : validatedTimeZone(configuredZone) || defaultTimeZone;
  const dateFormatter = timeZone === defaultTimeZone ? localDate : new Intl.DateTimeFormat('en-CA', {
    timeZone, year: 'numeric', month: '2-digit', day: '2-digit'
  });
  const use24HourClock = env.SPORTHUB_CLOCK_FORMAT === '24';
  const timeFormatter = timeZone === defaultTimeZone && !use24HourClock ? localTime : new Intl.DateTimeFormat('en-CA', {
    timeZone, hour: use24HourClock ? '2-digit' : 'numeric', minute: '2-digit',
    hourCycle: use24HourClock ? 'h23' : 'h12', timeZoneName: 'short'
  });
  const date = dateFormatter.format(now);
  let cacheKey;
  let settingsHash;
  let previous;
  if (cache && origin) {
    // Profiles with the same upstream feeds can share a fixture snapshot.
    const rows = enabledCatalogs(env.SPORTHUB_CATALOGS);
    const soccerFeeds = [rows.some(row => ['sport_soccer', 'league_bundesliga'].includes(row.id)),
      rows.some(row => row.group === 'arabian_soccer'), ...selectedSoccerLeagues(rows).map(([key]) => key)];
    const settings = JSON.stringify([env.THESPORTSDB_API_KEY || '', env.API_SPORTS_KEY || '', timeZone, soccerFeeds, ...extraFixtureSports(env)]);
    const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(settings)));
    settingsHash = [...digest].map(byte => byte.toString(16).padStart(2, '0')).join('');
    cacheKey = new Request(new URL(`/.sportshub-cache/fixtures/v8/${date}/full/${settingsHash}`, origin));
    try {
      const response = await cache.match(cacheKey);
      if (response) previous = await response.json();
    } catch { /* The edge cache is best effort. */ }
  }
  const fast = env.SPORTHUB_FAST_RESPONSES === 'true' && cacheKey && waitUntil;
  const fresh = previous?.refreshedAt > now - minutes(10) && !previous.partial;
  const canReuse = fast && previous?.refreshedAt > now - minutes(30);
  const build = async (quick, background = false) => {
    let utcDates = null;
    let scoreboardDays = null;
    if (timeZone !== defaultTimeZone) {
      const dayLength = 86400000;
      const midnight = Date.parse(date + 'T00:00:00Z');
      // Find local midnight in UTC, including across daylight saving transitions.
      const boundary = localDay => {
        let low = midnight - 2 * dayLength;
        let high = midnight + 3 * dayLength;
        while (high - low > 1) {
          const middle = Math.floor((low + high) / 2);
          if (dateFormatter.format(middle) < localDay) low = middle;
          else high = middle;
        }
        return high;
      };
      const nextDate = new Date(midnight + dayLength).toISOString().slice(0, 10);
      const start = boundary(date);
      const end = boundary(nextDate) - 1;
      const middle = Math.floor((start + end) / 2);
      const utcDay = time => new Date(time).toISOString().slice(0, 10);
      utcDates = [...new Set([utcDay(now), utcDay(start), utcDay(middle), utcDay(end)])];
      // ESPN scoreboards use Eastern dates. Query the active date first.
      scoreboardDays = [...new Set([localDate.format(now), localDate.format(start),
        localDate.format(middle), localDate.format(end)])];
    }
    const result = await metadataSnapshot(env, fetchJson, date, now, previous, { cache, origin, waitUntil, now, settingsHash }, quick, timeZone, utcDates, scoreboardDays);
    if (cacheKey) {
      const save = cache.put(cacheKey, Response.json(result, {
        headers: { 'cache-control': 'public, max-age=21600' }
      })).catch(() => {});
      if (waitUntil && !quick && !background) waitUntil(save);
      else await save;
    }
    return result;
  };
  let snapshot = previous;
  if (!fresh && canReuse && !pendingFixtureRefreshes.has(cacheKey.url)) {
    pendingFixtureRefreshes.add(cacheKey.url);
    waitUntil(build(false, true).catch(() => {}).finally(() => pendingFixtureRefreshes.delete(cacheKey.url)));
  } else if (!fresh && !canReuse) {
    if (!cacheKey) snapshot = await build(false);
    else {
      const key = cacheKey.url + (fast ? '#quick' : '#full');
      if (!coldFixtures.has(key)) {
        coldFixtures.set(key, build(Boolean(fast)).finally(() => coldFixtures.delete(key)));
      }
      snapshot = await coldFixtures.get(key);
    }
  }
  return {
    ...snapshot, cached: Boolean(fresh || canReuse),
    refreshing: Boolean(!fresh && canReuse),
    formatTime: start => Number.isFinite(start) ? timeFormatter.format(start) : '',
    isUpcoming: fixture => fixture.start > now && dateFormatter.format(fixture.start) === date
      && !/finished|completed|ended|after extra time|after penalties|^ft$|^live$/i.test(fixture.status)
  };
}

const xml = value => String(value).replace(/[&<>"']/g, char => ({
  '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&apos;'
}[char]));

export function publicBadge(value) {
  try {
    const url = new URL(value);
    const sportsDbBadge = ['www.thesportsdb.com', 'r2.thesportsdb.com'].includes(url.hostname) && url.pathname.startsWith('/images/');
    const espnBadge = url.hostname === 'a.espncdn.com' && (url.pathname.startsWith('/i/teamlogos/')
      || /^\/i\/leaguelogos\/soccer\/500\/\d+\.png$/.test(url.pathname));
    const sofaBadge = url.hostname === 'img.sofascore.com' && /^\/api\/v1\/team\/\d+\/image\/?$/.test(url.pathname);
    const pwhlBadge = url.hostname === 'res.cloudinary.com' && url.pathname.startsWith('/pwhl-low/image/upload/');
    const apiBadge = url.hostname === 'media.api-sports.io' && /^\/(?:football|basketball|hockey|rugby)\/teams\/\d+\.png$/.test(url.pathname);
    if (url.protocol !== 'https:' || !(sportsDbBadge || espnBadge || sofaBadge || pwhlBadge || apiBadge) ||
        url.port || url.username || url.password || url.search || url.hash) return '';
    return url.href;
  } catch { return ''; }
}

async function badgeData(value, promotion = false) {
  const url = promotion && PROMOTION_ARTWORK.some(([, , image]) => image === value) ? value : publicBadge(value);
  if (!url) return '';
  try {
    const result = await fetch(url, { redirect: 'manual', signal: AbortSignal.timeout(3500),
      cf: { cacheEverything: true, cacheTtlByStatus: { '200-299': 604800, '400-599': 60 } } });
    const type = result.headers.get('content-type')?.split(';')[0];
    if (!result.ok || !['image/png', 'image/jpeg', 'image/webp'].includes(type)) return '';
    const bytes = new Uint8Array(await result.arrayBuffer());
    if (bytes.length > 512000) return '';
    if (typeof bytes.toBase64 === 'function') return `data:${type};base64,${bytes.toBase64()}`;
    let binary = '';
    for (const byte of bytes) binary += String.fromCharCode(byte);
    return `data:${type};base64,${btoa(binary)}`;
  } catch {
    return '';
  }
}

const SCOREBOARD_THEMES = {
  lacrosse: ['Lacrosse', '#a7ddb4', '<path d="M8 57 40 28m0 0 3-16 13-5 4 12-11 12zM43 12l6 19m-9-3 20-9"/><circle cx="24" cy="22" r="4"/>'],
  snooker: ['Snooker', '#79dfab', '<path d="M5 53 57 11"/><circle cx="24" cy="23" r="8"/><circle cx="43" cy="37" r="7"/><circle cx="53" cy="51" r="7"/><circle cx="34" cy="54" r="7"/>'],
  darts: ['Darts', '#ffb1a9', '<circle cx="29" cy="35" r="24"/><circle cx="29" cy="35" r="16"/><circle cx="29" cy="35" r="7"/><path d="m29 35 25-25m-1 1 1-7 6 1 1 6-8 1"/>'],
  cricket: ['Cricket', '#f1d487', '<path d="M10 57V34m7 23V34m7 23V34M8 34h18M29 52l-7-7 24-30 9 8Zm17-37 6-9 5 4-6 9"/><circle cx="51" cy="55" r="5"/>'],
  bowling: ['Bowling', '#abcaff', '<path d="M21 5c7 0 8 9 4 16-3 6 2 9 5 15 3 8 0 18-4 23H15c-4-5-7-15-4-23 3-6 8-9 5-15C12 14 14 5 21 5ZM16 24h10m-10 5h10"/><circle cx="46" cy="46" r="14"/><path d="M43 40h.1m6 1h.1m-4 5h.1" stroke-width="3.8"/>'],
  golf: ['Golf', '#b5e88e', '<path d="M36 49V8l21 8-21 9M5 54c6-7 14-13 29-13m10 1c7 2 13 6 16 12M5 54c11 5 43 8 55 0"/><circle cx="15" cy="33" r="7"/>'],
  cycling: ['Cycling', '#f8b57e', '<circle cx="15" cy="45" r="12"/><circle cx="51" cy="45" r="12"/><path d="m15 45 13-23 13 23H15m13-23h17m6 23L42 15h9m-27 7-3-7h9"/>'],
  soccer: ['Soccer', '#90e1a5', '<path d="M32 4a28 28 0 1 0 0 56 28 28 0 0 0 0-56ZM32 21l11 8-4 13H25l-4-13Zm0 0V4m11 25 16-5M39 42l9 13M25 42l-9 13m5-26L5 24"/>'],
  football: ['American Football', '#e8b58a', '<path d="M6 48C6 24 28 5 55 7c7 25-13 52-42 51-5 0-7-4-7-10Zm14-4 24-24m-20 13 7 7m0-14 7 7m0-14 7 7M12 27l24 24m-5-40 22 22"/>'],
  basketball: ['Basketball', '#ffbc77', '<circle cx="32" cy="32" r="27"/><path transform="rotate(-27 32 32)" d="M5 32h54M32 5v54M13 13c18 8 18 30 0 38m38-38c-18 8-18 30 0 38"/>'],
  hockey: ['Hockey', '#9fcbff', '<path d="M14 6l11 3 17 38h14c5 0 5 8 0 8H37L14 6Zm-6 42h13v9H8z"/>'],
  baseball: ['Baseball', '#ffc0ad', '<path d="M32 4a28 28 0 1 0 0 56 28 28 0 0 0 0-56ZM14 11c15 13 15 29 0 42m36-42c-15 13-15 29 0 42M17 21l7-4m-5 15h8m-10 11 7 4m23-26-7-4m5 15h-8m10 11-7 4"/>'],
  mma: ['Combat Sports', '#ff9d92', '<path d="M22 5h20l17 17v20L42 59H22L5 42V22Z" stroke-width="3.5"/><path d="M24.5 12.5h15l12 12v15l-12 12h-15l-12-12v-15Zm-2.5-7.5 2.5 7.5M42 5l-2.5 7.5M59 22l-7.5 2.5M59 42l-7.5-2.5M42 59l-2.5-7.5M22 59l2.5-7.5M5 42l7.5-2.5M5 22l7.5 2.5" stroke-width="1.7"/>'],
  boxing: ['Boxing', '#ff765e', '<path d="M11 45V31C8 18 17 7 31 6c15-1 24 7 24 18 0 11-7 18-16 21Zm0 0h28v13H11zm28-10c-6 0-10-3-10-8 0-4 3-7 8-9"/>'],
  tennis: ['Tennis', '#c5e58a', '<g transform="rotate(36 35 37)"><ellipse cx="35" cy="24" rx="17" ry="20"/><ellipse cx="35" cy="24" rx="12.5" ry="15.5"/><clipPath id="strings"><ellipse cx="35" cy="24" rx="12.3" ry="15.3"/></clipPath><path d="M29 7v34m6-34v34m6-34v34M21 16h28m-28 6h28m-28 6h28m-28 6h28" stroke-width="1.2" clip-path="url(#strings)"/><path d="m23 39 10 7m14-7-10 7m-4 0h4v16h-4z"/></g><circle cx="53" cy="47" r="7"/><path d="M47 48c5 1 8-2 8-7" stroke-width="1.5"/>'],
  motorsport: ['Motorsport', '#f6ce78', '<path d="M11 59V8m3 1 9-2 9 2 9 3 9-1 9-2v36l-9 2-9 1-9-3-9-2-9 2Z"/><path d="M14 9l9 -2v9l-9 2ZM14 27l9 -2v9l-9 2ZM23 16l9 2v9l-9 -2ZM23 34l9 2v9l-9 -2ZM32 9l9 3v9l-9 -3ZM32 27l9 3v9l-9 -3ZM41 21l9 -1v9l-9 1ZM41 39l9 -1v9l-9 1ZM50 11l9 -2v9l-9 2ZM50 29l9 -2v9l-9 2Z" fill="#101c2d" stroke="none"/>'],
  rugby: ['Rugby', '#d4eb83', '<path d="M6 39C9 20 25 5 47 6c6 0 11 5 11 12 0 21-15 38-37 40-10 1-17-4-15-19ZM9 49c14-9 27-24 43-40M12 28l23 24m-4-40 22 20"/>'],
  volleyball: ['Volleyball', '#62ddd5', '<circle cx="32" cy="32" r="27"/><clipPath id="volley"><circle cx="32" cy="32" r="26"/></clipPath><g clip-path="url(#volley)" stroke-width="2.3"><path transform="rotate(0 32 32)" d="M32 32C21 28 16 17 18 3m18 22C25 21 25 11 27 3m13 16C34 15 33 8 35 1"/><path transform="rotate(120 32 32)" d="M32 32C21 28 16 17 18 3m18 22C25 21 25 11 27 3m13 16C34 15 33 8 35 1"/><path transform="rotate(240 32 32)" d="M32 32C21 28 16 17 18 3m18 22C25 21 25 11 27 3m13 16C34 15 33 8 35 1"/></g>'],
  other: ['Other Sports', '#b9c7e6', '<path d="M18 7h28v19c0 11-6 16-14 16s-14-5-14-16Zm0 5H7v8c0 8 7 13 14 13m25-21h11v8c0 8-7 13-14 13M32 42v12M19 57h26"/>'],
  winter: ['Winter Sports', '#9acff0', '<path d="M5 40 22 15l11 16L44 10l15 25M12 52l38 9m-35-17 37 9m-19-8 13-11"/>'],
  extreme: ['Extreme Sports', '#c6b2ee', '<path d="M7 28q0 10 10 10h30q10 0 10-10M16 49a5 5 0 1 0 10 0 5 5 0 0 0-10 0Zm22 0a5 5 0 1 0 10 0 5 5 0 0 0-10 0ZM19 38v6m26-6v6"/>']
};

const ADDITIONAL_SCOREBOARD_THEMES = [
  [/\bcricket\b/i, 'Cricket', '#85d1a5', 'M12 53l-5-5 15-15 2-10L45 4l10 10-19 21-9 3Zm31-6a8 8 0 1 0 16 0 8 8 0 0 0-16 0Zm3 5 10-10m-7 12 9-9'],
  [/\bgolf\b|\bthe masters\b/i, 'Golf', '#b7da7b', 'M31 49V7l22 8-22 8M16 48c0-4 7-7 15-7s15 3 15 7-7 7-15 7-15-3-15-7Zm33 4a5 5 0 1 0 10 0 5 5 0 0 0-10 0Z'],
  [/\bdarts\b/i, 'Darts', '#e3a9cf', 'M49 35a23 23 0 1 1-20-25m11 27a13 13 0 1 1-12-17m4 17 21-20m-9 8 2-13 11-4-3 13Zm-18 8a5 5 0 1 0 10 0'],
  [/\bsnooker\b/i, 'Snooker', '#65cbb4', 'M7 53l41-41 4 4-41 41Zm32-1a7 7 0 1 0 14 0 7 7 0 0 0-14 0ZM17 24a7 7 0 1 0 14 0 7 7 0 0 0-14 0ZM45 33a6 6 0 1 0 12 0 6 6 0 0 0-12 0Z'],
  [/\bcycling\b|\btour de france\b/i, 'Cycling', '#f4c77e', 'M4 45a11 11 0 1 0 22 0 11 11 0 0 0-22 0Zm34 0a11 11 0 1 0 22 0 11 11 0 0 0-22 0ZM15 45l10-20 10 20H15m20 0 9-20 5 20m-5-20-3-10h9m-29 10h8'],
  [/\bathletics\b|track and field|diamond league/i, 'Athletics', '#f2a393', 'M36 12a6 6 0 1 0 12 0 6 6 0 0 0-12 0Zm5 10-10 8-10-2m16-3 9 12 10-2M32 31l-5 13L12 53m19-15 12 5-3 13M7 35h10M5 43h12'],
  [/\balpine\b.*\bski|\bdownhill\b|\bslalom\b/i, 'Alpine Skiing', '#9acff0', 'M5 40 22 15l11 16L44 10l15 25M12 52l38 9m-35-17 37 9m-19-8 13-11m-6 1-3-6'],
  [/\bhandball\b/i, 'Handball', '#c6b2ee', 'M43 13a8 8 0 1 0 16 0 8 8 0 0 0-16 0ZM25 13a5 5 0 1 0 10 0 5 5 0 0 0-10 0Zm8 8 9 8 10-7M18 23l11 5 9-7m-8 8-5 15-14 10m16-15 15 3-3 13']
].map(([pattern, label, color, path]) => ({ pattern, header: [label, color, `<path d="${path}"/>`] }));

function staggeredTeamRow(name, badge, index) {
  const top = index === 0;
  const y = top ? 137 : 306;
  const logoX = top ? 48 : 754;
  const x = top ? (badge ? 232 : 55) : (badge ? 728 : 905);
  const words = name.trim().split(/\s+/);
  let lines = [name];
  if (name.length > 15 && words.length > 1) {
    let shortest = name.length;
    for (let split = 1; split < words.length; split++) {
      const pair = [words.slice(0, split).join(' '), words.slice(split).join(' ')];
      const longest = Math.max(...pair.map(line => line.length));
      if (longest < shortest) {
        shortest = longest;
        lines = pair;
      }
    }
  }
  const size = Math.min(55, Math.floor(680 / (.63 * Math.max(...lines.map(line => line.length), 1))));
  const logo = badge ? `<rect x="${logoX}" y="${y}" width="158" height="144" rx="25" fill="#edf3f8"/>
    <image href="${badge}" x="${logoX + 12}" y="${y + 5}" width="134" height="134"/>` : '';
  return `${logo}<text text-anchor="${top ? 'start' : 'end'}" font-size="${size}" fill="#f6f8fd">${lines.map((line, i) =>
    `<tspan x="${x}" y="${y + 72 + size * (.32 + (i - (lines.length - 1) / 2) * 1.06)}">${xml(line)}</tspan>`).join('')}</text>`;
}

export async function scoreboardPoster(event, matchup) {
  const category = [event.category, event.competition, event.name].join(' ');
  const theme = event.sport === 'mma' && /\bboxing\b|\bbkfc\b|bare[ -]knuckle/i.test(category) ? 'boxing'
    : event.sport === 'other' && /\bvolleyball\b/i.test(category) ? 'volleyball' : event.sport;
  const additional = ['other', 'winter'].includes(theme)
    ? ADDITIONAL_SCOREBOARD_THEMES.find(entry => entry.pattern.test(category))?.header : undefined;
  const [sport, color, icon] = additional || (Object.hasOwn(SCOREBOARD_THEMES, theme) ? SCOREBOARD_THEMES[theme] : SCOREBOARD_THEMES.other);
  const title = event.name.trim();
  const fighters = theme === 'boxing' ? title.split(/\s+(?:vs?\.?)\s+/i) : [];
  const names = matchup ? [event.teamA, event.teamB] : fighters.length === 2 ? fighters : [title];
  const graphics = matchup ? await Promise.all([
    badgeData(event.badgeA).then(data => data || badgeData(event.fallbackBadgeA)),
    badgeData(event.badgeB).then(data => data || badgeData(event.fallbackBadgeB))
  ]) : [];
  const staggered = graphics.some(Boolean);
  const rows = names.map((name, i) => {
    if (staggered) return staggeredTeamRow(name, graphics[i], i);
    const y = 235 + 116 * i;
    const size = Math.min(70, Math.floor(840 / (.63 * Math.max(name.length, 1))));
    return `<text x="60" y="${y}" font-size="${size}" fill="#f6f8fd">${xml(name)}</text>`;
  });
  if (names.length === 1) {
    const words = names[0].split(/\s+/);
    const lines = [''];
    for (const word of words) {
      if (lines.at(-1) && lines.at(-1).length + word.length > 30) lines.push(word);
      else lines[lines.length - 1] = [lines.at(-1), word].filter(Boolean).join(' ');
    }
    const titleSize = Math.min(70, Math.floor(840 / (.63 * Math.max(...lines.map(line => line.length), 1))), 196 / lines.length);
    rows[0] = `<text font-size="${titleSize}" fill="#f6f8fd">${lines.map((line, i) =>
      `<tspan x="60" y="${233 + i * titleSize * 1.05}">${xml(line)}</tspan>`).join('')}</text>`;
  }
  const status = event.empty ? '' : event.upcoming ? event.timeLabel || 'UPCOMING' : 'LIVE NOW';
  return new Response(`<svg xmlns="http://www.w3.org/2000/svg" width="960" height="540" viewBox="0 0 960 540">
    <rect width="960" height="540" fill="#132236"/>
    <rect width="960" height="${staggered ? 114 : 136}" fill="${color}"/>
    <g transform="${staggered ? 'translate(43 24) scale(1.03)' : 'translate(55 29) scale(1.17)'}" fill="none" stroke="#101c2d" stroke-width="2.8" stroke-linecap="round" stroke-linejoin="round">${icon}</g>
    <g font-family="Arial, sans-serif" font-weight="700">
      <text x="${staggered ? 130 : 162}" y="${staggered ? 76 : 88}" font-size="${staggered ? 40 : 45}" fill="#101c2d">${xml(sport.toUpperCase())}</text>
      ${rows.join('')}
      ${staggered ? '<path d="M250 294h175m110 0h175" stroke="#43546d" stroke-width="2"/><text x="480" y="304" font-size="26" text-anchor="middle" fill="#aebed6">VS</text>' : ''}
      <path d="${staggered ? 'M50 469h860' : 'M60 400h840'}" stroke="#40516b" stroke-width="2"/>
      <text x="${staggered ? 52 : 60}" y="${staggered ? 512 : 471}" font-size="${staggered ? 32 : 42}" font-weight="400" fill="#aebed6">${xml(status)}</text>
    </g></svg>`, { headers: {
      'content-type': 'image/svg+xml; charset=utf-8',
      'cache-control': matchup && !graphics.every(Boolean) ? 'public, max-age=60' : 'public, max-age=3600',
      'content-security-policy': "default-src 'none'; img-src data:"
  } });
}

export async function matchupPoster(event, wide = false) {
  const width = wide ? 960 : 420;
  const height = wide ? 540 : 630;
  if (event.empty) {
    return new Response(`<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}">
      <rect width="${width}" height="${height}" rx="24" fill="#101a2a"/>
      <g text-anchor="middle" font-family="Arial, sans-serif" font-weight="700">
        <text x="${width / 2}" y="${height / 2 - 32}" font-size="22" fill="#a8c3eb">${xml(event.competition)}</text>
        <text x="${width / 2}" y="${height / 2 + 20}" font-size="34" fill="#f4f7fc">No games today</text>
      </g></svg>`, { headers: { 'content-type': 'image/svg+xml; charset=utf-8', 'cache-control': 'public, max-age=3600' } });
  }
  const [badgeA, badgeB] = await Promise.all([
    badgeData(event.badgeA).then(data => data || badgeData(event.fallbackBadgeA)),
    badgeData(event.badgeB).then(data => data || badgeData(event.fallbackBadgeB))
  ]);
  const label = (name, badge, x, y) => {
    const initials = name.trim().split(/\s+/).slice(0, 3).map(word => [...word][0]).join('').toUpperCase();
    const mark = badge
      ? `<image href="${badge}" x="${x - 76}" y="${y}" width="152" height="152"/>`
      : `<circle cx="${x}" cy="${y + 76}" r="69" fill="#253750"/><text x="${x}" y="${y + 90}" font-size="44">${xml(initials)}</text>`;
    const size = Math.min(40, Math.floor(700 / Math.max(name.length, 1)));
    return `${mark}<text x="${x}" y="${y + 190}" font-size="${Math.max(10, size)}">${xml(name)}</text>`;
  };
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}">
    <rect width="${width}" height="${height}" rx="24" fill="#101a2a"/>
    <g fill="#f4f7fc" font-family="Arial, sans-serif" font-weight="700" text-anchor="middle">
      <text x="${width / 2}" y="51" font-size="22" fill="#a8c3eb">${xml(event.competition.slice(0, wide ? 64 : 32))}</text>
      ${label(event.teamA, badgeA, wide ? 260 : 210, wide ? 127 : 74)}
      ${wide ? '' : '<path d="M50 313h123m74 0h123" stroke="#4a607e"/>'}
      <text x="${width / 2}" y="${wide ? 209 : 320}" font-size="24" fill="#a8c3eb">VS</text>
      ${label(event.teamB, badgeB, wide ? 700 : 210, wide ? 127 : 353)}
      <text x="${width / 2}" y="${height - 34}" font-size="23" fill="#a8c3eb">${xml(event.upcoming ? event.timeLabel : 'LIVE')}</text>
    </g></svg>`;
  return new Response(svg, { headers: {
    'content-type': 'image/svg+xml; charset=utf-8', 'cache-control': badgeA && badgeB ? 'public, max-age=3600' : 'public, max-age=60',
    'content-security-policy': "default-src 'none'; img-src data:"
  } });
}

const PROMOTION_ARTWORK = [
  [/\bufc\b|ultimate fighting championship/i, 'UFC', 'https://upload.wikimedia.org/wikipedia/commons/thumb/9/92/UFC_Logo.svg/500px-UFC_Logo.svg.png'],
  [/\bwwe\b|wrestlemania|smackdown/i, 'WWE', 'https://upload.wikimedia.org/wikipedia/commons/thumb/9/9c/WWE_Official_Logo.svg/500px-WWE_Official_Logo.svg.png'],
  [/\bformula\s*(?:1|one)\b|\bf1\b/i, 'Formula 1', 'https://upload.wikimedia.org/wikipedia/commons/thumb/2/2d/Formula_One_logo.svg/500px-Formula_One_logo.svg.png']
];

export function promotionArtwork({ name, competition, sport }) {
  if (!['mma', 'motorsport'].includes(sport)) return;
  return PROMOTION_ARTWORK.find(([pattern]) => pattern.test([name, competition].join(' ')));
}

const LEAGUE_LOGOS = [
  [/\b(?:pwhl|professional women.s hockey league)\b/i, 'teamlogos/leagues/500/pwhl.png'],
  [/\b(?:nhl|national hockey league)\b/i, 'teamlogos/leagues/500/nhl.png'],
  [/\b(?:wnba|women.s national basketball association)\b/i, 'teamlogos/leagues/500/wnba.png'],
  [/\b(?:nba|national basketball association)\b/i, 'teamlogos/leagues/500/nba.png'],
  [/\b(?:nfl|national football league)\b/i, 'teamlogos/leagues/500/nfl.png'],
  [/\b(?:mlb|major league baseball)\b/i, 'teamlogos/leagues/500/mlb.png'],
  [/^(?:(?:english|england) )?premier league$|^epl$/i, 'leaguelogos/soccer/500/23.png'],
  [/^(?:(?:spanish|spain) )?la ?liga$/i, 'leaguelogos/soccer/500/15.png'],
  [/^(?:(?:italian|italy) )?serie a$/i, 'leaguelogos/soccer/500/12.png'],
  [/^(?:(?:german|germany) )?bundesliga$/i, 'leaguelogos/soccer/500/10.png'],
  [/^(?:(?:french|france) )?ligue 1$/i, 'leaguelogos/soccer/500/9.png'],
  [/^(?:uefa )?champions league$/i, 'leaguelogos/soccer/500/2.png'],
  [/^(?:uefa )?europa league$/i, 'leaguelogos/soccer/500/2310.png'],
  [/^(?:english )?fa cup$/i, 'leaguelogos/soccer/500/40.png'],
  [/^(?:fifa )?world cup(?: 20\d{2})?$/i, 'leaguelogos/soccer/500/4.png']
];

const BACKGROUND_STYLES = {
  hockey: ['#396dc8', '#44a9df', '<path d="M845 -80v880m119-880v880m113-880v880"/><circle cx="1061" cy="360" r="254"/><circle cx="1061" cy="360" r="144"/><path d="M716 143h528a77 77 0 0 1 77 77v280a77 77 0 0 1-77 77H716"/>'],
  basketball: ['#905ac6', '#2c986c', '<path d="M788 89h576v542H788zM944 89v542M1364 249h-202v222h202"/><circle cx="944" cy="360" r="119"/><path d="M1364 158a245 245 0 0 0 0 404M1162 270a90 90 0 0 0 0 180"/>'],
  mma: ['#bf283d', '#e15e42', '<path d="M959 69h213l150 150v248l-150 150H959L809 467V219zM981 130h169l113 113v200l-113 113H981L868 443V243z"/><path opacity=".45" d="M824 431l430-306M857 476l441-312M895 525l447-320M938 568l441-312"/>']
};

export async function detailsBackground(event) {
  const competition = typeof event.competition === 'string' ? event.competition.trim() : '';
  const promotion = promotionArtwork(event);
  const leagueLogo = LEAGUE_LOGOS.find(([pattern]) => pattern.test(competition))?.[1];
  const theme = Object.hasOwn(SCOREBOARD_THEMES, event.sport) ? SCOREBOARD_THEMES[event.sport] : SCOREBOARD_THEMES.other;
  const [first, second, motif] = Object.hasOwn(BACKGROUND_STYLES, event.sport)
    ? BACKGROUND_STYLES[event.sport]
    : [theme[1], '#294564', '<path d="M850 640l390-520m-289 520 390-520"/><circle cx="1050" cy="360" r="245"/>'];
  const teamBadges = [[event.badgeA, event.fallbackBadgeA], [event.badgeB, event.fallbackBadgeB]];
  const logos = !promotion && event.teamA && event.teamB ? await Promise.all(teamBadges.map(async ([badge, fallback]) =>
    await badgeData(badge) || await badgeData(fallback)
  )) : [];
  const [home, away] = logos;
  const single = home || away || (promotion ? await badgeData(promotion[2], true)
    : leagueLogo ? await badgeData(`https://a.espncdn.com/i/${leagueLogo}`) : '');
  const medallion = (logo, x, color) => `<circle cx="${x}" cy="358" r="96" fill="#edf3fb" fill-opacity=".97"/>
    <circle cx="${x}" cy="358" r="100" fill="none" stroke="${color}" stroke-width="3"/>
    <image href="${logo}" x="${x - 75}" y="283" width="150" height="150"/>`;
  const artwork = home && away ? medallion(home, 900, first) + medallion(away, 1120, second)
    : single && promotion ? `<path d="M931 292h250l32 33v66l-32 33H931l-32-33v-66z" fill="#f8edef" stroke="${first}" stroke-width="3"/>
        <image href="${single}" x="944" y="316" width="224" height="83"/>`
    : single ? medallion(single, 1050, first)
    : `<g transform="translate(942 243) scale(3.4)" fill="none" stroke="${theme[1]}" opacity=".52"
          stroke-width="2.8" stroke-linecap="round" stroke-linejoin="round">${theme[2]}</g>`;
  const retryLogo = (promotion || leagueLogo) && !single
    || (logos.length && teamBadges.some((badges, index) => badges.some(Boolean) && !logos[index]));
  return new Response(`<svg xmlns="http://www.w3.org/2000/svg" width="1280" height="720" viewBox="0 0 1280 720">
    <defs>
      <radialGradient id="first" cx="66%" cy="38%" r="48%"><stop stop-color="${first}" stop-opacity=".69"/><stop offset="1" stop-color="${first}" stop-opacity="0"/></radialGradient>
      <radialGradient id="second" cx="100%" cy="68%" r="47%"><stop stop-color="${second}" stop-opacity=".65"/><stop offset="1" stop-color="${second}" stop-opacity="0"/></radialGradient>
      <linearGradient id="shade"><stop stop-color="#070c15"/><stop offset=".37" stop-color="#080e19" stop-opacity=".98"/><stop offset=".68" stop-color="#080e19" stop-opacity=".22"/><stop offset="1" stop-color="#080e19" stop-opacity=".04"/></linearGradient>
      <linearGradient id="edge" x2="0%" y2="100%"><stop stop-color="#080d17" stop-opacity=".23"/><stop offset=".58" stop-color="#080d17" stop-opacity="0"/><stop offset="1" stop-color="#080d17" stop-opacity=".54"/></linearGradient>
    </defs>
    <rect width="1280" height="720" fill="#101a2a"/><rect width="1280" height="720" fill="url(#first)"/><rect width="1280" height="720" fill="url(#second)"/>
    <g fill="none" stroke="#e9f4ff" opacity=".13" stroke-width="3">${motif}</g>
    <path d="M493 720L869 0h175L672 720z" fill="#e6f1ff" opacity=".035"/>
    <rect width="1280" height="720" fill="url(#shade)"/><rect width="1280" height="720" fill="url(#edge)"/>${artwork}
  </svg>`, { headers: {
    'content-type': 'image/svg+xml; charset=utf-8',
    'cache-control': retryLogo ? 'public, max-age=60' : 'public, max-age=3600',
    'content-security-policy': "default-src 'none'; img-src data:"
  } });
}

export async function eventPoster(event, promotion, wide = false) {
  const width = wide ? 960 : 420;
  const height = wide ? 540 : 630;
  const logo = promotion && await badgeData(promotion[2], true);
  const left = width / 2;
  const title = event.name.trim().slice(0, 108);
  const maxTitleSize = wide ? 64 : 42;
  const lineLength = Math.floor((width - 64) / (maxTitleSize * .6));
  const lines = [];
  for (const word of title.split(/\s+/)) {
    if (lines.length && lines.at(-1).length + word.length + 1 <= lineLength) lines[lines.length - 1] += ' ' + word;
    else lines.push(word);
  }
  const titleLines = lines.slice(0, wide ? 2 : 4);
  if (lines.length > titleLines.length) {
    const last = titleLines.length - 1;
    titleLines[last] = titleLines[last].slice(0, lineLength - 1) + '…';
  }
  const fontSize = Math.min(maxTitleSize, Math.floor((width - 64) / (.6 * Math.max(...titleLines.map(line => line.length), 1))));
  const series = promotion?.[1] || event.competition || '';
  const label = event.upcoming ? event.timeLabel || 'UPCOMING' : 'LIVE';
  const boxing = !logo && /\bboxing\b|\bbkfc\b|bare[ -]knuckle/i.test(`${series} ${title}`);
  const gloves = boxing ? `<g transform="translate(${left} ${height * .45}) scale(${wide ? 2.5 : 1.8})" opacity=".29"
      fill="#dc5265" stroke="#ff9ca8" stroke-width="3.5" stroke-linejoin="round">
      <g transform="translate(-8 0) rotate(-24)">
        <path d="M-45 9c-13-7-18-20-12-31 4-7 11-9 16-5-1-17 10-28 25-28 16 0 26 12 26 27V0C10 15 1 25-10 29l-4 15h-28l-3-15z"/>
        <path d="M-44 28h32l-3 16h-26z" fill="#91394d"/>
      </g>
      <g transform="translate(8 0) scale(-1 1) rotate(-24)">
        <path d="M-45 9c-13-7-18-20-12-31 4-7 11-9 16-5-1-17 10-28 25-28 16 0 26 12 26 27V0C10 15 1 25-10 29l-4 15h-28l-3-15z"/>
        <path d="M-44 28h32l-3 16h-26z" fill="#91394d"/>
      </g>
    </g>` : '';
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}">
    <rect width="${width}" height="${height}" rx="24" fill="#101a2a"/>
    <path d="M0 ${height * .75} L${width} ${height * .55} V${height} H0Z" fill="#172942"/>
    <g fill="#f4f7fc" font-family="Arial, sans-serif" font-weight="700" text-anchor="middle">
      <text x="${left}" y="56" font-size="26" fill="#a8c3eb">${xml(series.slice(0, wide ? 64 : 25))}</text>
      ${logo ? `<rect x="${left - 128}" y="105" width="256" height="158" rx="16" fill="#f4f7fc"/>
        <image href="${logo}" x="${left - 108}" y="120" width="216" height="128"/>` : ''}
      ${gloves}
      <text font-size="${fontSize}">${titleLines.map((line, i) =>
        `<tspan x="${left}" y="${height * .66 + (i - (titleLines.length - 1) / 2) * fontSize * 1.1}">${xml(line)}</tspan>`).join('')}</text>
      <text x="${left}" y="${height - 40}" font-size="25" fill="#a8c3eb">${xml(label)}</text>
    </g></svg>`;
  return new Response(svg, { headers: {
    'content-type': 'image/svg+xml; charset=utf-8', 'cache-control': promotion && !logo ? 'public, max-age=60' : 'public, max-age=3600',
    'content-security-policy': "default-src 'none'; img-src data:"
  } });
}
