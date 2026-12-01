import { fetchApiSports, fetchPwhl } from './metadata-sources.js';

const TIME_ZONE = 'America/Toronto';
const FIXTURE_SPORTS = [
  '', 'Soccer', 'Ice Hockey', 'Fighting', 'Boxing', 'Tennis', 'Motorsport', 'Rugby', 'Volleyball', 'Darts'
];
const LIVE_CHECK_SPORTS = ['', 'Soccer', 'Rugby', 'Volleyball', 'Darts'];
const SCOREBOARDS = [
  ['football/nfl', 'American Football', 'NFL'], ['basketball/nba', 'Basketball', 'NBA'],
  ['football/college-football', 'American Football', 'NCAA Football', '80'],
  ['basketball/mens-college-basketball', 'Basketball', 'NCAA Basketball', '50'],
  ['basketball/wnba', 'Basketball', 'WNBA'], ['hockey/nhl', 'Ice Hockey', 'NHL'],
  ['baseball/mlb', 'Baseball', 'MLB'], ['soccer/eng.1', 'Soccer', 'Premier League'],
  ['soccer/esp.1', 'Soccer', 'La Liga'], ['soccer/ita.1', 'Soccer', 'Serie A'],
  ['soccer/ger.1', 'Soccer', 'Bundesliga'], ['soccer/fra.1', 'Soccer', 'Ligue 1'],
  ['soccer/uefa.champions', 'Soccer', 'UEFA Champions League']
];
const cacheOptions = { cacheEverything: true, cacheTtlByStatus: { '200-299': 600, '429': 120, '400-428': 0, '430-599': 0 } };
const minutes = count => count * 60 * 1000;
const staleLimit = minutes(360);
const localDate = new Intl.DateTimeFormat('en-CA', {
  timeZone: TIME_ZONE, year: 'numeric', month: '2-digit', day: '2-digit'
});
const localTime = new Intl.DateTimeFormat('en-CA', {
  timeZone: TIME_ZONE, hour: 'numeric', minute: '2-digit', timeZoneName: 'short'
});

function fixtureFrom(row) {
  const timestamp = row.strTimestamp || (row.dateEvent && row.strTime && `${row.dateEvent}T${row.strTime}`);
  const start = Date.parse(timestamp && /(?:Z|[+-]\d{2}:?\d{2})$/i.test(timestamp) ? timestamp : `${timestamp}Z`);
  return {
    id: row.idEvent, start, timeLabel: Number.isFinite(start) ? localTime.format(start) : '',
    competition: row.strLeague || '', category: row.strSport || '',
    teamA: row.strHomeTeam || '', teamB: row.strAwayTeam || '',
    badgeA: row.strHomeTeamBadge, badgeB: row.strAwayTeamBadge,
    status: row.strStatus || '', postponed: row.strPostponed
  };
}

async function scoreboardFixtures(date, fetchJson) {
  const day = date.replaceAll('-', '');
  const results = await Promise.allSettled(SCOREBOARDS.map(async ([path, category, competition, group]) => {
    const params = new URLSearchParams({ dates: day });
    if (group) {
      params.set('groups', group);
      params.set('limit', '500');
    }
    const data = await fetchJson(`https://site.api.espn.com/apis/site/v2/sports/${path}/scoreboard?${params}`, 8000, cacheOptions);
    return (data.events || []).flatMap(event => {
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

async function metadataSnapshot(env, fetchJson, date, compact, now, previous) {
  const midnight = Date.parse(`${date}T00:00:00Z`);
  const key = encodeURIComponent(env.THESPORTSDB_API_KEY || '123');
  const apiKey = env.API_SPORTS_KEY?.trim();
  const sports = (compact ? LIVE_CHECK_SPORTS : FIXTURE_SPORTS)
    .filter(sport => !apiKey || !['Soccer', 'Ice Hockey'].includes(sport));
  const urls = [0, 1].flatMap(offset => {
    const utcDate = new Date(midnight + offset * 86400000).toISOString().slice(0, 10);
    const base = `https://www.thesportsdb.com/api/v1/json/${key}/eventsday.php?d=${utcDate}`;
    return sports.map(sport => sport ? `${base}&s=${encodeURIComponent(sport)}` : base);
  });
  const reuseApi = apiKey && previous?.apiSportsAt > now - minutes(60);
  const [results, scoreboards, pwhl, api] = await Promise.all([
    Promise.allSettled(urls.map(url => fetchJson(url, 8000, cacheOptions))),
    scoreboardFixtures(date, fetchJson),
    fetchPwhl().then(rows => ({ rows, failed: false }), () => ({ rows: [], failed: true })),
    reuseApi ? null : fetchApiSports(apiKey, date)
  ]);
  const fixtures = new Map();
  const add = (fixture, provider) => {
    if (!fixture.id || !fixture.teamA || !Number.isFinite(fixture.start) ||
        /cancel|postpon|abandon/i.test(fixture.status) || /^yes$/i.test(fixture.postponed)) return;
    if (Math.abs(fixture.start - midnight) > 3 * 86400000) return;
    fixtures.set(fixture.id, { ...fixture, provider, metadataAt: now });
  };
  for (const result of results) {
    if (result.status !== 'fulfilled' || !Array.isArray(result.value?.events)) continue;
    for (const row of result.value.events) {
      if (!row?.idEvent) continue;
      const fixture = fixtureFrom(row);
      if (fixture.teamA || row.strEvent) {
        fixture.title = row.strEvent;
        add({ ...fixture, teamA: fixture.teamA || fixture.title }, 'sportsdb');
      }
    }
  }
  for (const fixture of scoreboards.fixtures) add(fixture, 'espn');
  for (const row of pwhl.rows) add(fixtureFrom(row), 'pwhl');
  for (const row of api?.rows || []) add(fixtureFrom(row), 'apisports');
  const retry = new Set();
  if (results.some(result => result.status === 'rejected')) retry.add('sportsdb');
  if (scoreboards.failed) retry.add('espn');
  if (pwhl.failed) retry.add('pwhl');
  if (api?.failed || reuseApi) retry.add('apisports');
  for (const fixture of previous?.fixtures || []) {
    if (retry.has(fixture.provider) && !fixtures.has(fixture.id) && fixture.metadataAt > now - staleLimit) {
      fixtures.set(fixture.id, fixture);
    }
  }
  return {
    fixtures: [...fixtures.values()],
    refreshedAt: now,
    apiSportsAt: apiKey ? (reuseApi ? previous.apiSportsAt : now) : undefined,
    usedStale: [...fixtures.values()].some(fixture => fixture.metadataAt < now),
    requests: results.reduce((counts, result) => {
      const status = result.status === 'fulfilled' ? 'ok'
        : /^HTTP (\d{3})$/.exec(result.reason?.message)?.[1] || 'failed';
      counts[status] = (counts[status] || 0) + 1;
      return counts;
    }, {})
  };
}

export async function loadFixtures(env, fetchJson, {
  compact = false, now = Date.now(), cache, origin, waitUntil
} = {}) {
  const date = localDate.format(now);
  let cacheKey;
  let previous;
  if (cache && origin) {
    const settings = JSON.stringify([env.THESPORTSDB_API_KEY || '', env.API_SPORTS_KEY || '']);
    const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(settings)));
    const hash = [...digest].map(byte => byte.toString(16).padStart(2, '0')).join('');
    cacheKey = new Request(new URL(`/.sportshub-cache/fixtures/v3/${date}/${compact ? 'compact' : 'full'}/${hash}`, origin));
    try {
      const response = await cache.match(cacheKey);
      if (response) previous = await response.json();
    } catch { /* The edge cache is best effort. */ }
  }
  const cached = previous?.refreshedAt > now - minutes(10);
  const snapshot = cached ? previous : await metadataSnapshot(env, fetchJson, date, compact, now, previous);
  if (!cached && cacheKey) {
    const saved = cache.put(cacheKey, Response.json(snapshot, {
      headers: { 'cache-control': 'public, max-age=21600' }
    })).catch(() => {});
    if (waitUntil) waitUntil(saved);
    else await saved;
  }
  return {
    ...snapshot, cached,
    isUpcoming: fixture => fixture.start > now && localDate.format(fixture.start) === date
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
    const size = Math.min(29, Math.floor(620 / Math.max(name.length, 1)));
    return `${mark}<text x="${x}" y="${y + 190}" font-size="${Math.max(10, size)}">${xml(name)}</text>`;
  };
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}">
    <rect width="${width}" height="${height}" rx="24" fill="#101a2a"/>
    <g fill="#f4f7fc" font-family="Arial, sans-serif" font-weight="700" text-anchor="middle">
      <text x="${width / 2}" y="51" font-size="16" fill="#a8c3eb">${xml(event.competition.slice(0, 42))}</text>
      ${label(event.teamA, badgeA, wide ? 260 : 210, wide ? 127 : 74)}
      ${wide ? '' : '<path d="M50 313h123m74 0h123" stroke="#4a607e"/>'}
      <text x="${width / 2}" y="${wide ? 209 : 320}" font-size="19" fill="#a8c3eb">VS</text>
      ${label(event.teamB, badgeB, wide ? 700 : 210, wide ? 127 : 353)}
      <text x="${width / 2}" y="${height - 34}" font-size="16" fill="#a8c3eb">${xml(event.upcoming ? event.timeLabel : 'LIVE')}</text>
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

export async function detailsBackground(event, sportName) {
  const competition = typeof event.competition === 'string' ? event.competition.trim() : '';
  const promotion = promotionArtwork(event);
  const path = LEAGUE_LOGOS.find(([pattern]) => pattern.test(competition))?.[1];
  const logo = promotion ? await badgeData(promotion[2], true)
    : path ? await badgeData(`https://a.espncdn.com/i/${path}`) : '';
  const label = (promotion?.[1] || competition || sportName).slice(0, 64);
  const size = Math.min(46, Math.floor(326 / Math.max(1, label.length) * 1.5));
  const centerpiece = logo
    ? `<circle cx="480" cy="270" r="105" fill="#f4f7fc"/>
       <image href="${logo}" x="396" y="186" width="168" height="168"/>`
    : `<text x="480" y="270" dominant-baseline="middle" text-anchor="middle" font-family="Arial, sans-serif"
         font-size="${Math.max(8, size)}" font-weight="700" fill="#f4f7fc">${xml(label)}</text>`;
  return new Response(`<svg xmlns="http://www.w3.org/2000/svg" width="960" height="540" viewBox="0 0 960 540">
    <rect width="960" height="540" fill="#101a2a"/>${centerpiece}</svg>`, { headers: {
    'content-type': 'image/svg+xml; charset=utf-8',
    'cache-control': !logo && (path || promotion) ? 'public, max-age=60' : 'public, max-age=3600',
    'content-security-policy': "default-src 'none'; img-src data:"
  } });
}

export async function eventPoster(event, promotion, wide = false) {
  const width = wide ? 960 : 420;
  const height = wide ? 540 : 630;
  const logo = promotion && await badgeData(promotion[2], true);
  const left = width / 2;
  const title = event.name.trim().slice(0, 108);
  const fontSize = Math.min(wide ? 47 : 34, Math.floor((width - 64) * 1.45 / Math.max(title.length, 1)));
  const series = promotion?.[1] || event.competition || '';
  const label = event.upcoming ? event.timeLabel || 'UPCOMING' : 'LIVE';
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}">
    <rect width="${width}" height="${height}" rx="24" fill="#101a2a"/>
    <path d="M0 ${height * .75} L${width} ${height * .55} V${height} H0Z" fill="#172942"/>
    <g fill="#f4f7fc" font-family="Arial, sans-serif" font-weight="700" text-anchor="middle">
      <text x="${left}" y="53" font-size="20" fill="#a8c3eb">${xml(series.slice(0, 64))}</text>
      ${logo ? `<rect x="${left - 128}" y="105" width="256" height="158" rx="16" fill="#f4f7fc"/>
        <image href="${logo}" x="${left - 108}" y="120" width="216" height="128"/>` : ''}
      <text x="${left}" y="${height * .65}" font-size="${Math.max(10, fontSize)}">${xml(title)}</text>
      <text x="${left}" y="${height - 40}" font-size="17" fill="#a8c3eb">${xml(label)}</text>
    </g></svg>`;
  return new Response(svg, { headers: {
    'content-type': 'image/svg+xml; charset=utf-8', 'cache-control': promotion && !logo ? 'public, max-age=60' : 'public, max-age=3600',
    'content-security-policy': "default-src 'none'; img-src data:"
  } });
}
