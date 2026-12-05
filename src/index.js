import { loadFixtures, postedScheduleFixtures, detailsBackground, eventPoster, matchupPoster, promotionArtwork, publicBadge, scoreboardPoster } from './fixtures.js';
import { rankStreams } from './stream-quality.js';
import { classifyLanguage, streamLanguageAllowed } from './stream-language.js';
import { catalogs, enabledCatalogs, sports } from '../docs/catalogs.js';

const SPORTS = sports.map(([id, name]) => [id, name]);
const SPORT_ICONS = Object.fromEntries(sports.map(([id, , icon]) => [id, icon]));
const PROVIDER_LABELS = {
  NUVIO: 'Nuvio', CNC: 'CNCVerse', PP: 'PenguPlay',
  STREMVERSE: 'StremVerse', NEBULA: 'Nebula Sports'
};
const PROVIDERS = [
  { key: 'NUVIO', env: 'NUVIO_MANIFEST_URL', catalog: 'nuvio_sports_live', type: 'tv' },
  { key: 'CNC', env: 'CNC_MANIFEST_URL', catalog: 'cnc_SportzXLiveEvents_tv', type: 'tv' }
];
const CNC_SD_CATALOG = /(?:^|\.)cnc_LIVEEVENTSSD_tv$/i;
const PENGUPLAY_SPORTS = {
  football: 'soccer', american_football: 'football', basketball: 'basketball',
  hockey: 'hockey', baseball: 'baseball', mma: 'mma', tennis: 'tennis',
  motorsport: 'motorsport', rugby: 'rugby', other: 'other'
};
function penguPlaySport(id) {
  const slug = /(?:^|\.)pp-live-([a-z_]+)$/.exec(id)?.[1];
  return slug && Object.hasOwn(PENGUPLAY_SPORTS, slug) ? PENGUPLAY_SPORTS[slug] : undefined;
}
const AIO_PROVIDERS = [
  ...PROVIDERS,
  { key: 'PP', catalog: 'pp-live-now', type: 'tv' },
  { key: 'STREMVERSE', catalog: 'stremverse_live_events', type: 'tv' },
  { key: 'NEBULA', catalog: 'streamed-events-live-now', type: 'sports' }
];
const JSON_HEADERS = { 'content-type': 'application/json; charset=utf-8', 'access-control-allow-origin': '*', 'access-control-allow-methods': 'GET, OPTIONS', 'access-control-allow-headers': 'Content-Type' };
const norm = s => String(s ?? '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/&/g, ' and ').replace(/\b(fc|cf|sc|ac|bc|wfc|afc|club)\b/g, ' ').replace(/[^a-z0-9]+/g, ' ').trim().replace(/\s+/g, ' ');
const cleanName = s => String(s ?? '').replace(/^\s*(?:🔴|🟢|🔜|✅|🏆)+\s*/, '').replace(/^LIVE\s*:\s*/i, '').trim();
const query = url => { try { return new URL(url).searchParams; } catch { return new URLSearchParams(); } };
const arr = v => Array.isArray(v) ? v : [];
const decodeCnc = id => {
  if (!String(id).startsWith('cnc:')) return null;
  try { const raw = id.slice(4).replace(/-/g, '+').replace(/_/g, '/'); const padded = raw + '='.repeat((4 - raw.length % 4) % 4); return JSON.parse(atob(padded)); } catch { return null; }
};
function sportFrom(item, provider, cnc) {
  const posterCat = query(item.poster || item.background || '').get('cat') || '';
  const category = [posterCat, item.category, item.eventCat, cnc?.eventInfo?.eventCat, ...arr(item.genres)].join(' ').toLowerCase();
  const details = [item.league,item.competition,item.tournament,cnc?.eventInfo?.league,cnc?.eventInfo?.competition,cnc?.eventInfo?.eventName,item.name,item.title,item.description].join(' ').toLowerCase();
  const all = `${category} ${details}`;
  const rugbyLabel = [category, item.league, item.competition, item.tournament, item.name, item.title,
    cnc?.eventInfo?.league, cnc?.eventInfo?.competition].join(' ').toLowerCase();
  if (!/\bhandball\b/.test(category) && /\brugby\b|\bsix nations\b/.test(rugbyLabel)) return 'rugby';
  // Specific American football clues override ambiguous provider category 'football'.
  if (/american[ -]football|national football league|\bnfl\b|\bncaa\s*(?:football|fb|cfb)\b|college football|\bcfl\b|\b(xfl|ufl|usfl)\b/.test(all)) return 'football';
  if (/\bwnba\b|\bnba\b|basketball|\bncaab\b|college hoops|march madness|euroleague|\bfiba\b/.test(all)) return 'basketball';
  if (/\bpwhl\b|\bnhl\b|ice hockey|hockey|\bkhl\b|\bahl\b/.test(all)) return 'hockey';
  if (/\b(?:extreme sports?|action sports?|skateboard(?:ing)?|bmx|x games|freestyle motocross|fmx|mountain bik(?:e|ing))\b/.test(all)) return 'extreme';
  if (/\b(?:winter\s?sports?|ski(?:ing| jumping)?|snowboard(?:ing| cross)?|biathlon|bobsleigh|bobsled|curling|luge|figure skating|speed skating|nordic combined|giant slalom)\b/.test(all)) return 'winter';
  if (/\bmlb\b|baseball|world baseball classic|\bnpb\b|\bkbo\b/.test(all)) return 'baseball';
  if (/\bufc\b|\bmma\b|boxing|wrestling|\bwwe\b|\baew\b|fight night|\bone championship\b|\bpfl\b/.test(all)) return 'mma';
  if (/tennis|\batp\b|\bwta\b|wimbledon/.test(all)) return 'tennis';
  if (/motorsport|formula ?1|\bf1\b|moto\s?gp|nascar/.test(all)) return 'motorsport';
  if (/\b(?:cricket|ipl|t20|test match)\b/.test(all)) return 'cricket';
  if (/soccer|football|premier league|champions league|bundesliga|la liga|serie a|ligue 1/.test(all)) return 'soccer';
  return 'other';
}
const MAJOR_BASKETBALL = /\bnba\b|\bwnba\b|national basketball association|\bncaa\b|\bncaab\b|college basketball|march madness|\bacc\b|\bbig (?:ten|12|east)\b|\bsec\b|\bpac[- ]?12\b/;
const MAJOR_FOOTBALL = /\bnfl\b|national football league|\bncaa\b|college football|\bcfb\b|\bfbs\b|college football playoff|\bcfp\b|\bbig (?:ten|12)\b|\bsec\b|\bacc\b|\bpac[- ]?12\b/;
const EXCLUDED_BASKETBALL = /euroleague|eurocup|\bfiba\b|\bacb\b|liga endesa|\bnbl\b|\bcba\b|\bbl\b|\blnb\b|\bleg[a]? basket\b|\bgleague\b|g league|development league|high school|\bu\s?1[6789]\b|under[- ]?1[6789]/;
const EXCLUDED_FOOTBALL = /\bcfl\b|canadian football|\b(xfl|ufl|usfl)\b|european league of football|\belf\b|arena football|indoor football|high school|\bfcs\b|division ii|division iii/;
const TOP_SOCCER = /^(?:(?:english |england )?premier league|epl|(?:spanish |spain )?la ?liga|(?:italian |italy )?serie a|(?:german |germany )?bundesliga|(?:french |france )?ligue 1|(?:english )?fa cup|copa del rey|dfb pokal|coppa italia|coupe de france|(?:uefa )?(?:champions league|europa league|european championship|euro(?: 20\d{2})?)|(?:fifa )?(?:world cup|club world cup)(?: 20\d{2})?|(?:conmebol )?(?:copa america|copa libertadores))$/;
const LOWER_SOCCER = /^(?:(?:english |england |efl |sky bet )*(?:league (?:one|two|1|2)|(?:league )?championship|national league(?: north| south)?)|(?:german |germany )?(?:2 bundesliga|bundesliga 2|3 liga)|(?:italian |italy )?serie [bc]|(?:spanish |spain )?(?:la liga 2|laliga 2|segunda division)|(?:french |france )?ligue 2|(?:dutch |netherlands )?eerste divisie|(?:portuguese |portugal )?liga portugal 2|scottish championship)$/;
const soccerCompetition = competition => String(competition || '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
const isLowerSoccer = event => event.sport === 'soccer' && LOWER_SOCCER.test(soccerCompetition(event.competition));
function eligibleEvent(sport, item, cnc, competition) {
  const info = cnc?.eventInfo || {};
  const label = [competition,item.category,item.league,item.tournament,item.competition,item.eventCat,info.eventCat,info.eventName,item.name,item.title,item.description].join(' ').toLowerCase();
  if (sport === 'soccer') {
    const league = soccerCompetition(competition);
    return TOP_SOCCER.test(league) || LOWER_SOCCER.test(league);
  }
  if (sport === 'basketball') return !EXCLUDED_BASKETBALL.test(label) && MAJOR_BASKETBALL.test(label);
  if (sport === 'football') return !EXCLUDED_FOOTBALL.test(label) && MAJOR_FOOTBALL.test(label);
  if (sport === 'tennis') return /grand slam|australian open|roland garros|french open|wimbledon|us open|\batp\b|\bwta\b|masters|davis cup|billie jean king cup|olympic/.test(label);
  if (sport === 'motorsport') return /formula ?1|\bf1\b|moto\s?gp|nascar|grand prix/.test(label) && !/formula ?2|formula ?3|\bf2\b|\bf3\b/.test(label);
  if (sport === 'other') return !/cricket|\bipl\b|\bt20\b|test match|soccer|football/.test(label);
  return true;
}
function isPromo(item) {
  if (/\b(?:highlights?|full (?:match|game) replay)\b/i.test(`${item?.name || ''} ${item?.title || ''}`)) return true;
  const s = `${item?.name || ''} ${item?.title || ''} ${item?.description || ''} ${item?.externalUrl || ''}`.toLowerCase();
  const nonSportProgramming = /\b(game show|quiz show|reality show|talk show|soap opera|news bulletin|weather forecast)\b|kaun banega crorepati/i;
  return !!item?.externalUrl || nonSportProgramming.test(s) || /donat|support us|upgrade|subscribe now|premium access|subscription expired|how to watch|instructions|health check|google\.com/.test(s);
}
function competitionFrom(item, cnc) {
  const info = cnc?.eventInfo || {};
  const direct = [info.competition, info.competitionName, info.tournament, info.league, item.competition, item.tournament, item.league]
    .find(v => typeof v === 'string' && v.trim());
  if (direct) return direct.trim();
  const description = String(item.description || '');
  const match = description.match(/(?:^|\n)\s*(?:league|competition|tournament)\s*:\s*([^\n]+)/i);
  return match?.[1]?.trim() || '';
}
function displayEventName(title, teamA, teamB) {
  if (teamA && teamB) return `${cleanName(teamA)} vs ${cleanName(teamB)}`;
  return cleanName(title) || 'Live sports event';
}
function cleanEventDescription(sport, competition, teamA, teamB) {
  const sportName = SPORTS.find(x => x[0] === sport)?.[1] || 'Other Sports';
  const lines = ['🔴 LIVE NOW', `Sport: ${sportName}`];
  if (competition) lines.push(`Competition: ${competition}`);
  if (teamA && teamB) lines.push(`Match: ${teamA} vs ${teamB}`);
  return lines.join('\n');
}
function eventFrom(item, provider, filter = true, sportHint) {
  if (!item || isPromo(item)) return null;
  const id = String(item.id || '');
  let cnc = null;
  let live = false;
  let channel = false;
  if (provider === 'NUVIO') {
    channel = id.includes('_ch_') || arr(item.genres).some(x => String(x).toUpperCase() === 'NETWORKS');
    const poster = query(item.poster || '');
    const status = `${item.releaseInfo || ''} ${item.name || ''} ${item.description || ''}`.toLowerCase();
    live = /live/.test(status) && !/subscription expired|not live/.test(status) || poster.get('st') === 'live';
  } else if (provider === 'CNC') {
    cnc = decodeCnc(id);
    const p = query(item.poster || cnc?.poster || '');
    live = p.get('isLive') === 'true' && p.get('isEnded') !== 'true';
    channel = !id.startsWith('cnc:');
  } else if (provider === 'PP') {
    live = id.startsWith('pp-live:') && /^\s*(?:🔴\s*)?live\s*:/i.test(item.name);
    channel = Boolean(sportHint) && /^(?:[A-Z0-9+.-]+ )+(?:network|channel)(?:\s+(?:HD|FHD|UHD|4K))?$/i.test(cleanName(item.name));
  } else if (provider === 'STREMVERSE') {
    live = id.startsWith('stremevent_');
  } else if (provider === 'NEBULA') {
    live = id.startsWith('streamed:') && (item.isLive === true || /\blive\b/i.test(item.releaseInfo || ''));
  }
  if (!live || channel) return null;
  const title = cleanName(item.name || item.title || cnc?.title || cnc?.eventInfo?.eventName);
  const info = cnc?.eventInfo || {};
  const poster = provider === 'CNC' ? query(item.poster || cnc?.poster) : null;
  const teams = provider === 'CNC' ? [info.teamA || poster.get('teamA'), info.teamB || poster.get('teamB')] : arr(item.cast).filter(Boolean).slice(0, 2);
  const parsed = title.split(/\s+(?:vs\.?|v\.?|@)\s+/i).map(x => x.trim());
  const teamA = teams[0] || item.team1?.name || parsed[0] || '';
  const teamB = teams[1] || item.team2?.name || parsed[1] || '';
  if (!teamA && !teamB) return null;
  const detectedSport = sportFrom(item, provider, cnc);
  const sport = detectedSport === 'other' && sportHint ? sportHint : detectedSport;
  const competition = competitionFrom(item, cnc) || (provider === 'NEBULA'
    ? String(item.description || '').match(/^([^\r\n]+?)\s*·\s*Live now\b/i)?.[1]?.trim() || ''
    : '');
  if (filter && !eligibleEvent(sport, item, cnc, competition)) return null;
  const eventKey = [sport, norm(teamA), norm(teamB)].sort().join('|');
  return {
    id, provider, type: 'tv', name: ['mma', 'motorsport'].includes(sport) ? title || displayEventName('', teamA, teamB) : displayEventName(title, teamA, teamB),
    poster: item.poster || item.background, background: item.background || item.poster,
    landscapePoster: item.landscapePoster || (item.posterShape === 'landscape' ? item.poster : undefined),
    description: cleanEventDescription(sport, competition, teamA, teamB),
    competition, releaseInfo: 'LIVE', sport, teamA, teamB, eventKey,
    badgeA: publicBadge(poster?.get('teamAImg') || item.team1?.logo),
    badgeB: publicBadge(poster?.get('teamBImg') || item.team2?.logo),
    sourceIds: [{ provider, id }], raw: item
  };
}
function similarity(a, b) {
  const x = norm(a), y = norm(b);
  if (!x || !y) return 0;
  if (x === y) return 1;
  const xt = new Set(x.split(' ')), yt = new Set(y.split(' '));
  const overlap = [...xt].filter(t => yt.has(t)).length;
  return overlap / Math.min(xt.size, yt.size);
}
function sameFixture(a, b) {
  if (a.sport !== b.sport) return false;
  if (['winter', 'extreme'].includes(a.sport) && (!a.teamB || !b.teamB)) {
    const name = norm(a.name || a.title || a.teamA);
    return Boolean(name) && name === norm(b.name || b.title || b.teamA);
  }
  if (a.sport === 'motorsport' && (!a.teamB || !b.teamB)) {
    const race = event => {
      const name = event.name || event.title || event.teamA || '';
      const session = /\bsprint\b/i.test(name) ? 'sprint'
        : /\bqual(?:ifying)?\b|\bq[12]\b/i.test(name) ? 'qualifying' : 'race';
      const round = name.match(/\b(?:qualifying\s+|q)([12])\b/i)?.[1];
      const series = /\bmoto\s?gp\b/i.test(name + ' ' + event.competition) ? 'moto'
        : /\b(?:f1|formula 1)\b/i.test(name + ' ' + event.competition) ? 'f1' : '';
      const venue = norm(name).replace(/\b(?:formula 1|f1|moto\s?gp|grand prix|gp|the|sprint|race|qualifying(?: [12])?|qual|q[12])\b/g, ' ').trim();
      return { session, venue, series, round };
    };
    const first = race(a), second = race(b);
    return first.session === second.session && first.round === second.round
      && (!first.series || !second.series || first.series === second.series)
      && similarity(first.venue, second.venue) === 1;
  }
  if (a.sport === 'mma' && (!a.teamB || !b.teamB)) {
    const eventName = event => norm(event.name || event.title || event.teamA);
    const first = eventName(a), second = eventName(b);
    return Boolean(first && second) && (first === second
      || (/\bvs\b/.test(first) && /\bvs\b/.test(second) && similarity(first, second) === 1));
  }
  if (!a.teamA || !a.teamB || !b.teamA || !b.teamB) return false;
  const direct = similarity(a.teamA, b.teamA) + similarity(a.teamB, b.teamB);
  const reverse = similarity(a.teamA, b.teamB) + similarity(a.teamB, b.teamA);
  return Math.max(direct, reverse) >= 1.7;
}
function mergeBadges(event, source) {
  const direct = similarity(event.teamA, source.teamA) + similarity(event.teamB, source.teamB);
  const reverse = similarity(event.teamA, source.teamB) + similarity(event.teamB, source.teamA);
  const from = direct >= reverse ? ['A', 'B'] : ['B', 'A'];
  for (const [index, side] of ['A', 'B'].entries()) {
    const primary = `badge${side}`;
    const fallback = `fallbackBadge${side}`;
    const candidates = [event[primary], event[fallback], source[`badge${from[index]}`], source[`fallbackBadge${from[index]}`]];
    [event[primary], event[fallback]] = [...new Set(candidates.map(publicBadge).filter(Boolean))];
  }
}
function mergeEvents(events) {
  const out = [];
  for (const e of events) {
    const match = out.find(x => sameFixture(x, e));
    if (!match) out.push({ ...e, sourceIds: [...e.sourceIds] });
    else {
      for (const src of e.sourceIds) if (!match.sourceIds.some(x => x.provider === src.provider && x.id === src.id)) match.sourceIds.push(src);
      if (!match.poster && e.poster) match.poster = e.poster;
      if (!match.background && e.background) match.background = e.background;
      if (!match.landscapePoster && e.landscapePoster) match.landscapePoster = e.landscapePoster;
      mergeBadges(match, e);
      if (!match.competition && e.competition) match.competition = e.competition;
      if (e.description && e.description.length > match.description.length) match.description = e.description;
    }
  }
  for (const event of out) event.description = cleanEventDescription(event.sport, event.competition, event.teamA, event.teamB);
  return out;
}
function b64url(text) { return btoa(unescape(encodeURIComponent(text))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, ''); }
function unb64url(text) { const s = text.replace(/-/g, '+').replace(/_/g, '/'); return decodeURIComponent(escape(atob(s + '='.repeat((4 - s.length % 4) % 4)))); }
function makeId(event) { return `sh_${b64url(JSON.stringify({ v: 1, sources: event.sourceIds, name: event.name, poster: event.poster, background: event.background, landscapePoster: event.landscapePoster, description: event.description, competition: event.competition, category: event.category, sport: event.sport, teamA: event.teamA, teamB: event.teamB, badgeA: event.badgeA, badgeB: event.badgeB, fallbackBadgeA: event.fallbackBadgeA, fallbackBadgeB: event.fallbackBadgeB, start: event.start, timeLabel: event.timeLabel, upcoming: event.upcoming }))}`; }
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
function parseId(id) { if (!String(id).startsWith('sh_')) return null; try { return JSON.parse(unb64url(id.slice(3))); } catch { return null; } }
function json(data, status = 200, extra = {}) { return new Response(JSON.stringify(data), { status, headers: { ...JSON_HEADERS, ...extra } }); }
async function fetchJson(url, timeout = 9000, cf) {
  if (!url) throw new Error('Provider URL not configured');
  const controller = new AbortController(); const timer = setTimeout(() => controller.abort(), timeout);
  try {
    const res = await fetch(url, { signal: controller.signal, headers: { accept: 'application/json' }, cf });
    if (!res.ok) {
      const error = new Error(`HTTP ${res.status}`);
      const retryAfter = res.status === 429 && res.headers.get('retry-after');
      if (retryAfter) {
        error.retryAfterMs = /^\d+$/.test(retryAfter) ? Number(retryAfter) * 1000 : Date.parse(retryAfter) - Date.now();
      }
      throw error;
    }
    return await res.json();
  }
  finally { clearTimeout(timer); }
}
function appendPath(base, path) { const u = new URL(base); const prefix = u.pathname.replace(/\/manifest\.json$/i, '').replace(/\/$/, ''); u.pathname = `${prefix}/${path.replace(/^\//, '')}`; u.search = ''; u.hash = ''; return u.toString(); }
async function providerCatalog(p, env, filter = true, aioCatalog) {
  const path = `catalog/${p.type}/${encodeURIComponent(aioCatalog || p.catalog)}.json`;
  const base = aioCatalog ? env.AIOSTREAMS_MANIFEST_URL : env[p.env];
  const data = await fetchJson(appendPath(base, path));
  if (!Array.isArray(data?.metas)) throw new Error('Invalid catalog response');
  const sportHint = p.key === 'PP' ? penguPlaySport(aioCatalog || '') : undefined;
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
      (provider.key === 'CNC' && (CNC_SD_CATALOG.test(entry.id) || /(?:^|\.)cnc_[a-z]+LiveEvents_tv$/i.test(entry.id)))));
}
async function aioManifest(env) {
  return fetchJson(env.AIOSTREAMS_MANIFEST_URL, 6000, {
    cacheEverything: true, cacheTtlByStatus: { '200-299': 90, '400-599': 0 }
  });
}
async function catalogForProvider(provider, env, manifest, filter = true, sport) {
  const catalogs = aioCatalogs(manifest, provider, sport);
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
  return env[provider.env] ? providerCatalog(provider, env, filter) : { events: [], catalogEntries: 0 };
}
async function probeProvider(provider, url, inspect) {
  if (!url) return { provider, status: 'unconfigured' };
  try {
    return { provider, status: 'ok', ...await inspect() };
  } catch (error) {
    const upstreamStatus = /^HTTP (\d{3})$/.exec(error?.message);
    return { provider, status: 'failed', ...(upstreamStatus && { upstreamStatus: Number(upstreamStatus[1]) }) };
  }
}
async function providerDiagnostics(env) {
  const direct = PROVIDERS.map(p => {
    const provider = PROVIDER_LABELS[p.key];
    return probeProvider(provider, env[p.env], async () => {
      const { events, catalogEntries } = await providerCatalog(p, env);
      return { catalogEntries, eligibleEvents: new Set(events.map(event => event.id)).size };
    });
  });
  const aio = probeProvider('AIOStreams', env.AIOSTREAMS_MANIFEST_URL, async () => {
    const data = await aioManifest(env);
    if (!Array.isArray(data?.resources)) throw new Error('Invalid manifest response');
    const active = AIO_PROVIDERS.filter(p => aioCatalogs(data, p).length);
    const addonCatalogs = await Promise.all(active.map(p => probeProvider(PROVIDER_LABELS[p.key], env.AIOSTREAMS_MANIFEST_URL, async () => {
      const { catalogEntries, events, transport } = await catalogForProvider(p, env, data, false);
      return { catalogEntries, liveEvents: new Set(events.map(event => event.id)).size, transport: transport || 'direct fallback' };
    })));
    return {
      advertisedCatalogs: arr(data.catalogs).length,
      advertisesStreams: data.resources.some(resource => resource === 'stream' || resource?.name === 'stream'),
      ...(addonCatalogs.length && { addonCatalogs })
    };
  });
  const [providers, aiostreams] = await Promise.all([Promise.all(direct), aio]);
  return { providers, aiostreams };
}
function fixtureEvent(fixture) {
  const sport = sportFrom({ category: fixture.category, competition: fixture.competition, title: fixture.title });
  return { ...fixture, sport, name: displayEventName(fixture.title || fixture.teamA, fixture.teamA, fixture.teamB) };
}
function matchesLeague(competition, leagueId) {
  const league = String(competition || '').toUpperCase().replace(/[^A-Z0-9]+/g, ' ').trim()
    .replace(/ (?:PRESEASON|REGULAR SEASON|PLAYOFFS|FINALS|CUP|POSTSEASON)$/, '');
  const aliases = {
    NBA: ['NBA', 'NATIONAL BASKETBALL ASSOCIATION'],
    WNBA: ['WNBA', 'WOMEN S NATIONAL BASKETBALL ASSOCIATION'],
    NHL: ['NHL', 'NATIONAL HOCKEY LEAGUE'],
    PWHL: ['PWHL', 'PROFESSIONAL WOMEN S HOCKEY LEAGUE'],
    NFL: ['NFL', 'NATIONAL FOOTBALL LEAGUE'],
    MLB: ['MLB', 'MAJOR LEAGUE BASEBALL']
  };
  return aliases[leagueId].includes(league);
}
function matchesCatalog(event, catalog) {
  if (catalog.sport && event.sport !== catalog.sport) return false;
  if (catalog.group === 'lower_soccer') return isLowerSoccer(event);
  if (catalog.id === 'sport_soccer' && isLowerSoccer(event)) return false;
  return !catalog.league || matchesLeague(event.competition, catalog.league);
}
function collegeGame(event) {
  if (event.sport !== 'football' && event.sport !== 'basketball') return false;
  const label = [event.competition, event.category, event.name, event.raw?.category,
    event.raw?.league, event.raw?.competition, event.raw?.description].join(' ').toLowerCase();
  if (/\b(?:nfl|nba|wnba)\b|national football league/.test(label)) return false;
  return (event.sport === 'football' ? MAJOR_FOOTBALL : MAJOR_BASKETBALL).test(label);
}
function isLiveFixture(event) {
  return /^(?:live(?: now)?|in progress|in play|playing|halftime|half time|ht|1h|2h|et|bt|p[1-3]|ot|int|break|innings break|[1-4](?:st|nd|rd|th)(?: half| quarter| period| innings?)?)$/i
    .test(String(event.status || '').trim().replace(/[-_]/g, ' '));
}
function scheduledEvents({ fixtures, isUpcoming }, catalog, env, availableCatalogs) {
  const priority = ['pwhl', 'espn', 'motogp', 'sportsdb', 'apisports', 'whatson'];
  const extraRows = new Set(availableCatalogs.filter(row => row.extraSport).map(row => row.id));
  const candidates = fixtures.filter(fixture => fixture.provider !== 'whatson' || isUpcoming(fixture)).map(fixtureEvent)
    .filter(event => matchesCatalog(event, catalog) && eligibleEvent(event.sport, event, null, event.competition)
      && (!isLowerSoccer(event) || extraRows.has('sport_soccer_lower'))
      && (!['winter', 'extreme'].includes(event.sport) || extraRows.has(`sport_${event.sport}`))
      && (env.SPORTHUB_HIDE_COLLEGE_GAMES !== 'true' || !collegeGame(event)))
    .sort((a, b) => priority.indexOf(a.provider) - priority.indexOf(b.provider) || a.start - b.start);
  const events = [];
  for (const event of candidates) {
    const match = events.find(previous => sameFixture(previous, event)
      && (Math.abs(previous.start - event.start) < 20 * 60000
        || (event.sport === 'mma' && event.provider === 'whatson' && previous.provider === 'whatson')));
    if (match) {
      mergeBadges(match, event);
      if (!match.status) match.status = event.status;
    }
    else events.push(event);
  }
  const liveOnly = catalog.id === 'live_now';
  const upcomingOnly = catalog.id === 'upcoming_today';
  return events.sort((a, b) => a.start - b.start)
    .filter(event => (!upcomingOnly && isLiveFixture(event) && event.start <= Date.now())
      || (!liveOnly && !isLiveFixture(event) && isUpcoming(event)))
    .map(event => ({
      ...event, upcoming: !isLiveFixture(event), sourceIds: [],
      description: isLiveFixture(event)
        ? cleanEventDescription(event.sport, event.competition, event.teamA, event.teamB)
        : [`Starts: ${event.timeLabel}`, event.competition, event.name].filter(Boolean).join('\n')
    }));
}
function findFixture(event, fixtures) {
  const matches = fixtures.filter(fixture => sameFixture(
    ['CNC', 'STREMVERSE'].includes(event.provider) && event.sport === 'other'
      ? { ...event, sport: fixture.sport } : event,
    fixture
  ));
  if (matches.length === 1) return matches[0];
  const scoreboard = matches.find(fixture => fixture.provider === 'pwhl')
    || matches.find(fixture => fixture.provider === 'espn')
    || matches.find(fixture => fixture.provider === 'apisports');
  if (scoreboard && matches.every(fixture => Math.abs(fixture.start - scoreboard.start) < 20 * 60000
      && sameFixture(fixture, scoreboard))) return scoreboard;
  if (!event.competition) return undefined;
  const exactLeague = matches.filter(fixture => norm(fixture.competition) === norm(event.competition));
  return exactLeague.length === 1 ? exactLeague[0] : undefined;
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
  const [results, fixtures] = await Promise.all([
    Promise.allSettled(configured.map(p => catalogForProvider(p, env, manifest, false, sport))),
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
function metaOf(e, origin, extension = 'svg') {
  const sportName = SPORTS.find(x => x[0] === e.sport)?.[1] || 'Other Sports';
  const id = makeId(e);
  const empty = isEmptySport(e);
  const wideArtwork = origin && `${origin}/artwork/wide/${id}.${extension}?style=scoreboard-v5`;
  const poster = wideArtwork || e.landscapePoster || e.poster || e.background;
  const description = e.description || cleanEventDescription(e.sport, e.competition, e.teamA, e.teamB);
  const subtitle = [sportName, e.upcoming ? e.timeLabel : 'LIVE NOW'].filter(Boolean).join(' · ');
  return {
    id, type: 'tv', name: e.name || displayEventName('', e.teamA, e.teamB),
    poster, posterShape: 'landscape', landscapePoster: poster,
    background: !empty && origin ? `${origin}/artwork/background/${id}.${extension}` : poster,
    description: !e.upcoming && e.timeLabel ? `${description}\nScheduled start: ${e.timeLabel}` : description,
    releaseInfo: empty ? 'No games today' : subtitle, genres: [sportName],
    cast: [e.teamA, e.teamB].filter(Boolean),
    behaviorHints: { defaultVideoId: id }
  };
}
function isPosterMatchup(event) {
  if (['mma', 'motorsport'].includes(event?.sport)) return false;
  if (event?.sport === 'other' && /\b(?:golf|cycling|athletics|track and field|darts|snooker|skiing|skating|surfing|sailing)\b/i
    .test([event.competition, event.name].join(' '))) return false;
  return [event?.teamA, event?.teamB].every(name => typeof name === 'string' && name.trim() && name.length <= 160);
}
function streamUrl(base, type, id) { return appendPath(base, `stream/${type}/${encodeURIComponent(id)}.json`); }

function isEnglishStream(stream) {
  return classifyLanguage(stream).language === 'english';
}
function isUsableStream(stream, preference) {
  return !!stream && !isPromo(stream) && !stream.externalUrl && !!(stream.url || stream.infoHash || stream.ytId)
    && streamLanguageAllowed(classifyLanguage(stream), preference);
}
async function sourceStreams(src, env, timeout, diagnostic) {
  const provider = AIO_PROVIDERS.find(p => p.key === src.provider);
  if (!provider) return [];
  const base = src.viaAio ? env.AIOSTREAMS_MANIFEST_URL : env[provider.env];
  if (!base) return [];
  try {
    const data = await fetchJson(streamUrl(base, provider.type, src.id), timeout);
    const raw = arr(data.streams);
    const usable = raw.filter(stream => isUsableStream(stream, env.SPORTHUB_STREAM_LANGUAGES));
    if (diagnostic) {
      const notices = raw.filter(stream => stream?.externalUrl).map(stream =>
        [stream.name, stream.title, stream.description].join(' '));
      Object.assign(diagnostic, {
        received: raw.length, urls: raw.filter(stream => stream?.url).length,
        external: notices.length, usable: usable.length,
        badGateway: notices.some(text => /\b502\b|bad gateway/i.test(text)),
        timeout: notices.some(text => /time(?:d out|out)/i.test(text))
      });
    }
    return usable;
  } catch (error) {
    if (diagnostic) diagnostic.error = /^HTTP \d{3}$/.test(error.message) ? error.message
      : error.name === 'AbortError' ? 'timeout' : 'request failed';
    throw error;
  }
}
async function fetchStreams(sourceIds, env, diagnostics) {
  const tasks = sourceIds.map(async (src, index) => {
    const streams = await sourceStreams(src, env, 12000, diagnostics?.[index]);
    return streams.map(stream => ({ stream, provider: PROVIDER_LABELS[src.provider], ...classifyLanguage(stream) }));
  });
  const settled = await Promise.allSettled(tasks);
  const candidates = settled.flatMap(r => r.status === 'fulfilled' ? r.value : []);
  return rankStreams(candidates);
}
function manifest(env = {}) {
  return {
    id: 'community.sportshub.live', version: '0.4.1', name: 'SportsHub',
    description: 'Live sports and today’s upcoming games, with configurable stream languages.',
    resources: ['catalog', 'meta', 'stream'], types: ['tv'], idPrefixes: ['sh_'],
    catalogs: enabledCatalogs(env.SPORTHUB_CATALOGS).map(({ id, name, extra }) => ({ type: 'tv', id, name, extra })),
    behaviorHints: { configurable: false, configurationRequired: false }
  };
}
export default {
  async fetch(request, env, { artworkExtension, metadataCache, waitUntil } = {}) {
    const url = new URL(request.url);
    const cacheOptions = { cache: metadataCache, origin: url.origin, waitUntil };
    if (request.method === 'OPTIONS') return new Response(null, { headers: JSON_HEADERS });
    if (request.method !== 'GET') return json({ error: 'Method not allowed' }, 405);
    if (url.pathname === '/manifest.json') return json(manifest(env), 200, { 'cache-control': 'public, max-age=300' });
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
        const sportName = SPORTS.find(([id]) => id === event.sport)?.[1] || 'Other Sports';
        return detailsBackground(event, sportName);
      }
      if (isEmptySport(event)) {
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
    const catalogMatch = url.pathname.match(/^\/catalog\/tv\/([^/]+)\.json$/);
    if (catalogMatch) {
      const catalogId = decodeURIComponent(catalogMatch[1]);
      const availableCatalogs = enabledCatalogs(env.SPORTHUB_CATALOGS);
      const catalog = availableCatalogs.find(candidate => candidate.id === catalogId);
      if (!catalog) return json({ error: 'Catalog not found' }, 404);
      const sport = catalog.sport;
      const [fixtureData, broadcasts] = await Promise.all([
        loadFixtures(env, fetchJson, cacheOptions),
        catalogId === 'upcoming_today' && String(env.SPORTHUB_POSTED_SCHEDULES) !== 'false'
          ? postedScheduleFixtures(undefined, cacheOptions) : []
      ]);
      const events = scheduledEvents({ ...fixtureData, fixtures: [...fixtureData.fixtures, ...broadcasts] }, catalog, env, availableCatalogs);
      const empty = !events.length && sport && emptySport(catalog.league ? catalog.id : sport);
      if (empty) events.push(empty);
      const metas = events.map(event => metaOf(event, url.origin, artworkExtension));
      return json({ metas, cacheMaxAge: 15, staleRevalidate: 10, staleError: 30 }, 200, { 'cache-control': 'public, max-age=15' });
    }
    const metaMatch = url.pathname.match(/^\/meta\/tv\/(sh_[^/]+)\.json$/);
    if (metaMatch) {
      const payload = parseId(decodeURIComponent(metaMatch[1])); if (!payload) return json({ meta: null }, 400);
      const fallback = { ...payload, sourceIds: arr(payload.sources), name: payload.name || 'Sports event', competition: payload.competition || '', sport: payload.sport || 'other' };
      return json({ meta: metaOf(fallback, url.origin, artworkExtension), cacheMaxAge: 5 });
    }
    const streamMatch = url.pathname.match(/^\/stream\/tv\/(sh_[^/]+)\.json$/);
    if (streamMatch) {
      const payload = parseId(decodeURIComponent(streamMatch[1])); if (!payload) return json({ streams: [] }, 400);
      let sources = arr(payload.sources);
      if (!sources.length && Number.isFinite(payload.start) && payload.start <= Date.now()) {
        const fixture = { ...payload, status: payload.upcoming ? '' : 'live' };
        const matches = (await allEvents(env, [fixture], fixture.sport)).filter(event => sameFixture(event, fixture));
        if (matches.length === 1) sources = matches[0].sourceIds;
      }
      const diagnostics = url.searchParams.has('diagnostics')
        ? sources.map(source => ({ provider: PROVIDER_LABELS[source.provider] || 'Unavailable' })) : undefined;
      const streams = await fetchStreams(sources, env, diagnostics);
      return json({ streams, diagnostics, cacheMaxAge: 2, staleRevalidate: 0, staleError: 0 }, 200, { 'cache-control': 'no-store' });
    }
    return json({ error: 'Not found' }, 404);
  }
};
export { SPORTS, SPORT_ICONS, PROVIDERS, eventFrom, sameFixture, mergeEvents, makeId, parseId, manifest, metaOf, sportFrom, appendPath, isUsableStream, isEnglishStream };
