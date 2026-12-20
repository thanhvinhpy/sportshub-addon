import { publicBadge } from './fixtures.js';
import { lowerSoccerLeagues, uefaSoccerLeagues, optionalSports, sports } from '../docs/catalogs.js';

const SPORTS = sports.map(([id, name]) => [id, name]);
const OPTIONAL_SPORT_IDS = new Set(optionalSports.map(([id]) => id));
const OPTIONAL_SPORT_LABELS = [
  ['lacrosse', /\b(?:lacrosse|nll|pll)\b/],
  ['snooker', /\b(?:snooker|wst)\b/],
  ['darts', /\b(?:darts|pdc world (?:championship|cup)|world matchplay)\b/],
  ['cricket', /\b(?:cricket|big bash league|sydney thunder|adelaide strikers|melbourne renegades|brisbane heat|hobart hurricanes|perth scorchers|sydney sixers|melbourne stars|ipl|t20i?|odi|the ashes|ranji trophy|the hundred)\b/],
  ['bowling', /\b(?:bowling(?! green\b)|pba tour|pwba)\b/],
  ['volleyball', /\b(?:volley ball|volleyball|volleys|vnl|cev champions league)\b/],
  ['golf', /\b(?:golf|pga|lpga|ryder cup|dp world tour)\b/],
  ['cycling', /\b(?:cycling|tour de france|giro d italia|vuelta a espana|uci world ?tour)\b/],
  ['boxing', /\b(?:boxing(?! day\b)|bare knuckle|bkfc|matchroom boxing)\b/]
];
function optionalSportFrom(label) {
  const normalized = norm(label);
  return OPTIONAL_SPORT_LABELS.find(([, pattern]) => pattern.test(normalized))?.[0];
}
const norm = s => String(s ?? '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/&/g, ' and ').replace(/\b(fc|cf|sc|ac|bc|wfc|afc|club)\b/g, ' ').replace(/[^a-z0-9]+/g, ' ').trim().replace(/\s+/g, ' ');
const cleanName = s => String(s ?? '').replace(/^\s*(?:🔴|🟢|🔜|✅|🏆)+\s*/, '').replace(/^LIVE\s*:\s*/i, '').trim();
const query = url => { if (!url) return new URLSearchParams(); try { return new URL(url).searchParams; } catch { return new URLSearchParams(); } };
const arr = v => Array.isArray(v) ? v : [];
const decodeCnc = id => {
  if (!String(id).startsWith('cnc:')) return null;
  try { const raw = id.slice(4).replace(/-/g, '+').replace(/_/g, '/'); const padded = raw + '='.repeat((4 - raw.length % 4) % 4); return JSON.parse(atob(padded)); } catch { return null; }
};
// Preserve the sport label even when several sports share a catalog.
const detailSports = [
  ['Floorball', /\b(?:floorball|innebandy|unihockey)\b/i],
  ['Pro Wrestling', /\b(?:pro wrestling|professional wrestling|wwe|aew|eve 158|a night on the naughty list)\b/i],
  ['Handball', /\b(?:handball|handbold|ehf)\b/i],
  ['Table Tennis', /\b(?:table tennis|ping pong|wtt contenders?)\b/i],
  ['Badminton', /\b(?:badminton|bwf)\b/i],
  ['Squash', /\b(?:squash|psa world tour)\b/i],
  ['Futsal', /\bfutsal\b/i],
  ['Water Polo', /\bwater polo\b/i],
  ['Swimming', /\b(?:swimming|world aquatics swimming)\b/i],
  ['Diving', /\b(?:springboard diving|platform diving|diving championships)\b/i],
  ['Athletics', /\b(?:athletics|track and field|diamond league)\b/i],
  ['Gymnastics', /\bgymnastics\b/i],
  ['Softball', /\bsoftball\b/i],
  ['Field Hockey', /\b(?:field hockey|fih pro league)\b/i],
  ['Bandy', /\bbandy\b/i],
  ['Billiards', /\b(?:billiards|nine ball|9 ball|mosconi cup)\b/i],
  ['Padel', /\bpadel\b/i], ['Pickleball', /\bpickleball\b/i],
  ['Surfing', /\bsurfing\b/i], ['Sailing', /\b(?:sailing|sailgp)\b/i],
  ['Rowing', /\browing\b/i], ['Triathlon', /\btriathlon\b/i],
  ['Esports', /\b(?:esports?|counter strike|league of legends|dota 2|valorant)\b/i]
];
function eventSportLabel(label) {
  return detailSports.find(([, pattern]) => pattern.test(label))?.[0];
}

const teamAliases = new Map([
  ['norge', 'norway'], ['norwegen', 'norway'], ['norwegia', 'norway'],
  ['danmark', 'denmark'], ['czarnogora', 'montenegro'], ['mailand', 'milan'],
  ['lillestrm sk', 'lillestrom sk'], ['nordsjlland', 'nordsjaelland']
]);
function classifiedTeam(name) {
  const key = norm(name);
  return teamAliases.get(key) || key;
}
function eventPair(a, b) {
  return [classifiedTeam(a), classifiedTeam(b)].sort().join('|');
}

function sportFrom(item, provider, cnc) {
  const artwork = item.poster || item.background;
  const posterCat = artwork ? query(artwork).get('cat') || '' : '';
  const category = [posterCat, query(artwork).get('sport'), item.sport, item.sportName, item.sportType, item.category, item.eventCat, cnc?.eventInfo?.eventCat, ...arr(item.genres)].join(' ').toLowerCase();
  const namedCompetition = [item.league, item.competition, item.tournament, cnc?.eventInfo?.league,
    cnc?.eventInfo?.competition, cnc?.eventInfo?.eventName, item.name, item.title].join(' ');
  const specialized = optionalSportFrom(category) || optionalSportFrom(namedCompetition);
  if (specialized) return specialized;
  const details = [namedCompetition, item.description].join(' ').toLowerCase();
  const all = `${category} ${details}`;
  const sportLabel = eventSportLabel(all);
  if (sportLabel === 'Pro Wrestling') return 'mma';
  if (sportLabel) return 'other';
  const rugbyLabel = [category, item.league, item.competition, item.tournament, item.name, item.title,
    cnc?.eventInfo?.league, cnc?.eventInfo?.competition].join(' ').toLowerCase();
  if (!/\bhandball\b/.test(category) && /\b(?:rugby|six nations|urc|top 14|gallagher premiership|nrl)\b/.test(rugbyLabel + ' ' + (item.description || '').toLowerCase())) return 'rugby';
  // Specific American football clues override ambiguous provider category 'football'.
  if (/american[ -]football|national football league|\bnfl\b|\bncaa\s*(?:football|fb|cfb)\b|college football|\bcfl\b|\b(xfl|ufl|usfl)\b/.test(all)) return 'football';
  if (/\bwnba\b|\bnba\b|basketball|\bncaab\b|college hoops|march madness|euroleague|\bfiba\b/.test(all)) return 'basketball';
  if (/\bpwhl\b|\bnhl\b|ice hockey|hockey|\bkhl\b|\bahl\b/.test(all)) return 'hockey';
  if (/\b(?:extreme sports?|action sports?|skateboard(?:ing)?|bmx|x games|freestyle motocross|fmx|mountain bik(?:e|ing))\b/.test(all)) return 'extreme';
  if (/\b(?:winter\s?sports?|ski(?:ing| jumping)?|snowboard(?:ing| cross)?|biathlon|bobsleigh|bobsled|curling|luge|figure skating|speed skating|nordic combined|giant slalom)\b/.test(all)) return 'winter';
  if (/\bmlb\b|baseball|world baseball classic|\bnpb\b|\bkbo\b/.test(all)) return 'baseball';
  if (/\bufc\b|\bmma\b|kickboxing|wrestling|\bwwe\b|\baew\b|fight night|budo[ -]+sento(?:[ -]+championship)?|\bone championship\b|\bpfl\b/.test(all)) return 'mma';
  if (/tennis|\batp\b|\bwta\b|wimbledon/.test(all)) return 'tennis';
  if (/motorsport|formula ?1|\bf1\b|moto\s?gp|nascar/.test(all)) return 'motorsport';
  if (/\buefa\b|\b(?:europa(?:[ -]+conference)?|conference)[ -]+league\b/.test(all)) return 'soccer';
  if (/soccer|football|premier league|champions league|bundesliga|la liga|serie a|ligue 1|\b(?:copa del rey|coppa italia|efl cup|league two|league one|fa cup|dfb pokal|coupe de france|mamelodi sundowns)\b/.test(all)) return 'soccer';
  return optionalSportFrom(item.description) || 'other';
}
const MAJOR_BASKETBALL = /\bnba\b|\bwnba\b|national basketball association|\bncaa\b|\bncaab\b|college basketball|march madness|\bacc\b|\bbig (?:ten|12|east)\b|\bsec\b|\bpac[- ]?12\b/;
const MAJOR_FOOTBALL = /\bnfl\b|national football league|\bncaa\b|college football|\bcfb\b|\bfbs\b|college football playoff|\bcfp\b|\bbig (?:ten|12)\b|\bsec\b|\bacc\b|\bpac[- ]?12\b/;
const EXCLUDED_BASKETBALL = /euroleague|eurocup|\bfiba\b|\bacb\b|liga endesa|\bnbl\b|\bcba\b|\bbl\b|\blnb\b|\bleg[a]? basket\b|\bgleague\b|g league|development league|high school|\bu\s?1[6789]\b|under[- ]?1[6789]/;
const EXCLUDED_FOOTBALL = /\bcfl\b|canadian football|\b(xfl|ufl|usfl)\b|european league of football|\belf\b|arena football|indoor football|high school|\bfcs\b|division ii|division iii/;
const TOP_SOCCER = /^(?:(?:english |england )?premier league|epl|(?:spanish |spain )?la ?liga|(?:italian |italy )?serie a|(?:german |germany )?bundesliga|(?:french |france )?ligue 1|(?:english )?fa cup|copa del rey|dfb pokal|coppa italia|coupe de france|(?:uefa )?(?:champions league|europa league|european championship|euro(?: 20\d{2})?)|(?:fifa )?(?:world cup|club world cup)(?: 20\d{2})?|(?:conmebol )?(?:copa america|copa libertadores))$/;
const soccerCompetition = competition => String(competition || '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
const ARABIAN_SOCCER = /^(?:saudi (?:arabian )?(?:pro(?:fessional)? league|premier league|first division(?: league)?|division 1)|roshn (?:saudi )?league|yelo league|(?:qatar(?:i)? )?(?:qatar stars league|stars league|doha bank stars league|qsl)|uae (?:pro league|arabian gulf league|adnoc pro league|first division league)|adnoc pro league|arabian gulf league|kuwait(?:i)? (?:premier league|pro league)|omani? (?:professional league|professional league football|league)|bahrain(?:i)? (?:premier league|first division league)|yemen(?:i)? (?:league|first division(?: league)?))$/;
const isArabianSoccer = event => event.sport === 'soccer' && ARABIAN_SOCCER.test(soccerCompetition(event.competition));
const lowerSoccerLeague = competition => lowerSoccerLeagues.find(([, , pattern]) => pattern.test(competition));
const isLowerSoccer = event => event.sport === 'soccer' && !!lowerSoccerLeague(soccerCompetition(event.competition));
const isUefaSoccer = competition => uefaSoccerLeagues.some(([, , pattern]) => pattern.test(competition));
function eligibleEvent(sport, item, cnc, competition) {
  const info = cnc?.eventInfo || {};
  const label = [competition,item.category,item.league,item.tournament,item.competition,item.eventCat,info.eventCat,info.eventName,item.name,item.title,item.description].join(' ').toLowerCase();
  if (sport === 'soccer') {
    const league = soccerCompetition(competition);
    return TOP_SOCCER.test(league) || lowerSoccerLeague(league) || isUefaSoccer(league) || ARABIAN_SOCCER.test(league);
  }
  if (sport === 'basketball') return !EXCLUDED_BASKETBALL.test(label) && MAJOR_BASKETBALL.test(label);
  if (sport === 'football') return !EXCLUDED_FOOTBALL.test(label) && MAJOR_FOOTBALL.test(label);
  if (sport === 'tennis') return /grand slam|australian open|roland garros|french open|wimbledon|us open|\batp\b|\bwta\b|masters|davis cup|billie jean king cup|olympic/.test(label);
  if (sport === 'motorsport') return /formula ?1|\bf1\b|moto\s?gp|nascar|grand prix/.test(label) && !/formula ?2|formula ?3|\bf2\b|\bf3\b/.test(label);
  if (sport === 'other') return Boolean(eventSportLabel(label)) || !optionalSportFrom(label) && !/test match|soccer|football/.test(label);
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
function cleanEventDescription(sport, competition, teamA, teamB, sportLabel) {
  const sportName = sportLabel || SPORTS.find(x => x[0] === sport)?.[1] || 'Other Sports';
  const lines = ['🔴 LIVE NOW', `Sport: ${sportName}`];
  if (competition) lines.push(`Competition: ${competition}`);
  if (teamA && teamB) lines.push(`Match: ${teamA} vs ${teamB}`);
  return lines.join('\n');
}
function isLeagueChannel(title, teamB) {
  return !teamB && /^(?:nba(?: (?:tv|live|game starting soon))?|nfl football|national football league|mlb network(?: presents(?: .*)?)?)(?: (?:hd|fhd|uhd|4k))?$/.test(norm(title));
}
// Some merged StremVerse cards carry the competition only in a provider label.
function mergedCompetition(id) {
  const prefix = 'stremevent_merged_';
  if (!id.startsWith(prefix) || id.length > 16384) return '';
  const decode = value => atob(value.replace(/-/g, '+').replace(/_/g, '/'));
  try {
    const pairs = JSON.parse(decode(id.slice(prefix.length)));
    if (!Array.isArray(pairs)) return '';
    for (const pair of pairs.slice(0, 24)) {
      if (typeof pair?.[1] !== 'string' || !pair[1].startsWith('pro/')) continue;
      const label = decode(pair[1].slice(4)).split('-')[0].trim();
      if (isUefaSoccer(soccerCompetition(label)) || TOP_SOCCER.test(norm(label)) || /^(?:efl cup|league one|league two)$/i.test(label)) return label;
    }
  } catch { /* Opaque provider IDs are also valid. */ }
  return '';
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
  if (isLeagueChannel(title, teamB)) return null;
  const providerCompetition = competitionFrom(item, cnc) || (provider === 'STREMVERSE' ? mergedCompetition(id) : '');
  const detectedSport = sportFrom(providerCompetition ? { ...item, competition: providerCompetition } : item, provider, cnc);
  const sportLabel = eventSportLabel([title, providerCompetition, item.category, item.eventCat, info.eventCat, ...arr(item.genres), item.description].join(' '));
  const sport = detectedSport === 'other' && !sportLabel && sportHint ? sportHint : detectedSport;
  const competition = providerCompetition || (provider === 'NEBULA'
    ? String(item.description || '').match(/^([^\r\n]+?)\s*·\s*Live now\b/i)?.[1]?.trim() || ''
    : '');
  if (filter && !(sport === 'other' && sportLabel) && !eligibleEvent(sport, item, cnc, competition)) return null;
  const eventKey = [sport, norm(teamA), norm(teamB)].sort().join('|');
  return {
    id, provider, type: 'tv', name: ['mma', 'motorsport', 'boxing'].includes(sport) ? title || displayEventName('', teamA, teamB) : displayEventName(title, teamA, teamB),
    poster: item.poster || item.background, background: item.background || item.poster,
    landscapePoster: item.landscapePoster || (item.posterShape === 'landscape' ? item.poster : undefined),
    description: cleanEventDescription(sport, competition, teamA, teamB, sportLabel),
    competition, releaseInfo: 'LIVE', sport, sportLabel, teamA, teamB, eventKey,
    badgeA: publicBadge(poster?.get('teamAImg') || item.team1?.logo),
    badgeB: publicBadge(poster?.get('teamBImg') || item.team2?.logo),
    sourceIds: [{ provider, id }], raw: item
  };
}
function teamWords(label) {
  const name = norm(label);
  return { name, words: new Set(name ? name.split(' ') : []) };
}

function wordSimilarity(a, b) {
  if (!a.name || !b.name) return 0;
  if (a.name === b.name) return 1;
  const aIsSmaller = a.words.size <= b.words.size;
  const smaller = aIsSmaller ? a.words : b.words;
  const larger = aIsSmaller ? b.words : a.words;
  let overlap = 0;
  for (const word of smaller) if (larger.has(word)) overlap++;
  return overlap / smaller.size;
}

function similarity(a, b) {
  return wordSimilarity(teamWords(a), teamWords(b));
}

function fixtureComparator() {
  const labels = new Map();
  const wordsFor = label => {
    let words = labels.get(label);
    if (!words) {
      words = teamWords(label);
      labels.set(label, words);
    }
    return words;
  };
  const compare = (a, b) => wordSimilarity(wordsFor(a), wordsFor(b));
  return (a, b) => sameFixture(a, b, compare);
}

function matchesUfcReplacement(fixture, listing) {
  // UFC confirmed Kopylov replaced Magomedov on the December 5 Riyadh card.
  const eventDay = Date.UTC(2026, 11, 5);
  return fixture.start >= eventDay && fixture.start < eventDay + 86_400_000
    && /^(?:ufc fight night )?(?:israel )?adesanya vs (?:roman )?kopylov$/.test(norm(fixture.name))
    && /^(?:ufc fight night )?(?:israel )?adesanya vs (?:shara )?magomedov(?: main card)?$/.test(norm(listing.name));
}
function ufcCardNumber(event) {
  const name = norm(event.name || event.title || event.teamA);
  return /^(ufc(?: fight night)? \d{2,3})\b/.exec(name)?.[1];
}

function sameFixture(a, b, compare = similarity) {
  if (a.sport !== b.sport || (a.sportLabel && b.sportLabel && a.sportLabel !== b.sportLabel)) return false;
  if ((['winter', 'extreme'].includes(a.sport) || OPTIONAL_SPORT_IDS.has(a.sport)) && (!a.teamB || !b.teamB)) {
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
  if (a.sport === 'mma') {
    if (matchesUfcReplacement(a, b) || matchesUfcReplacement(b, a)) return true;
    const firstCard = ufcCardNumber(a), secondCard = ufcCardNumber(b);
    if (firstCard && secondCard) {
      if (firstCard !== secondCard) return false;
      const prelims = event => /\bprelim(?:s|inary|inaries)?\b/.test(norm(event.name || event.title || event.teamA));
      if (prelims(a) !== prelims(b)) return false;
      // A scheduled card represents the broadcast as a whole, even if its headliner changes.
      if ((!a.teamB && Number.isFinite(a.start)) || (!b.teamB && Number.isFinite(b.start))) {
        if (!prelims(a)) return true;
      }
    }
  }
  if (a.sport === 'mma' && (!a.teamB || !b.teamB)) {
    const eventName = event => norm(event.name || event.title || event.teamA);
    const first = eventName(a), second = eventName(b);
    return Boolean(first && second) && (first === second
      || (/\bvs\b/.test(first) && /\bvs\b/.test(second) && similarity(first, second) === 1));
  }
  if (a.teamA && a.teamB && b.teamA && b.teamB && eventPair(a.teamA, a.teamB) === eventPair(b.teamA, b.teamB)) return true;
  if (!a.teamA || !a.teamB || !b.teamA || !b.teamB) return false;
  // Each team can contribute at most one point to a match.
  const direct = compare(a.teamA, b.teamA);
  if (direct + 1 >= 1.7 && direct + compare(a.teamB, b.teamB) >= 1.7) return true;
  const reverse = compare(a.teamA, b.teamB);
  return reverse + 1 >= 1.7 && reverse + compare(a.teamB, b.teamA) >= 1.7;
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
function mergeEvents(events, matchesFixture = fixtureComparator()) {
  const out = [];
  for (const e of events) {
    const match = out.find(x => matchesFixture(x, e));
    if (!match) out.push({ ...e, sourceIds: [...e.sourceIds] });
    else {
      for (const src of e.sourceIds) if (!match.sourceIds.some(x => x.provider === src.provider && x.id === src.id
          && Boolean(x.viaAio) === Boolean(src.viaAio))) match.sourceIds.push(src);
      if (!match.poster && e.poster) match.poster = e.poster;
      if (!match.background && e.background) match.background = e.background;
      if (!match.landscapePoster && e.landscapePoster) match.landscapePoster = e.landscapePoster;
      mergeBadges(match, e);
      if (!match.competition && e.competition) match.competition = e.competition;
      if (!match.sportLabel && e.sportLabel) match.sportLabel = e.sportLabel;
      if (e.description && e.description.length > match.description.length) match.description = e.description;
    }
  }
  for (const event of out) event.description = cleanEventDescription(event.sport, event.competition, event.teamA, event.teamB, event.sportLabel);
  return out;
}
function fixtureEvent(fixture) {
  const sport = sportFrom({ category: fixture.category, competition: fixture.competition, title: fixture.title });
  const sportLabel = eventSportLabel([fixture.category, fixture.competition, fixture.title].join(' '));
  return { ...fixture, sport, sportLabel, name: displayEventName(fixture.title || fixture.teamA, fixture.teamA, fixture.teamB) };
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
  return (aliases[leagueId] || [norm(leagueId).toUpperCase()]).includes(league);
}
const leagueLabels = {
  'Premier League': /^(?:(?:english |england )?premier league|epl)$/i,
  'La Liga': /^(?:spanish |spain )?la ?liga$/i,
  'Serie A': /^(?:italian |italy )?serie a$/i,
  Bundesliga: /^(?:german |germany )?bundesliga$/i,
  'Ligue 1': /^(?:french |france )?ligue 1$/i,
  'UEFA Champions League': /^(?:uefa )?champions league$/i,
  'UEFA Europa League': /^(?:uefa )?europa league$/i,
  'UEFA Conference League': /^(?:uefa )?(?:europa )?conference league$/i,
  'NCAA Football': /\b(?:ncaa football|college football|cfb|fbs|fcs)\b/i,
  'NCAA Basketball': /\b(?:ncaa basketball|college basketball|ncaab|march madness)\b/i,
  UFC: /\b(?:ufc|ultimate fighting championship)\b/i,
  PFL: /\b(?:pfl|professional fighters league)\b/i,
  'ATP Tour': /\batp\b/i,
  'WTA Tour': /\bwta\b/i,
  'Grand Slam Tennis': /\b(?:grand slam|australian open|roland garros|french open|wimbledon|us open)\b/i,
  'Formula 1': /\b(?:formula ?1|f1)\b/i,
  MotoGP: /\bmoto ?gp\b/i,
  NASCAR: /\bnascar\b/i,
  'Six Nations': /\bsix nations\b/i,
  'Autumn Nations': /\bautumn nations\b/i,
  'United Rugby Championship': /\b(?:united rugby championship|urc)\b/i,
  'X Games': /\bx games\b/i
};
function matchesCatalog(event, catalog) {
  if (catalog.sport && event.sport !== catalog.sport) return false;
  if (catalog.sport === 'soccer' && catalog.league) {
    const tagged = [...lowerSoccerLeagues, ...uefaSoccerLeagues].find(([key]) => catalog.id === 'league_' + key);
    if (tagged) return tagged[2].test(soccerCompetition(event.competition));
  }
  if (catalog.group === 'arabian_soccer') return isArabianSoccer(event);
  if (catalog.id === 'sport_soccer' && (isLowerSoccer(event) || isArabianSoccer(event))) return false;
  if (!catalog.league || matchesLeague(event.competition, catalog.league)) return true;
  const label = catalog.sport === 'soccer'
    ? norm(event.competition) : [event.competition, event.category, event.name].map(norm).join(' ');
  return Boolean(leagueLabels[catalog.league]?.test(label));
}
function collegeGame(event) {
  const label = [event.competition, event.category, event.name, event.raw?.category,
    event.raw?.league, event.raw?.competition, event.raw?.description].join(' ').toLowerCase();
  if (/\b(?:ncaa(?:b|fb)?|college (?:football|basketball|baseball|hockey|soccer|volleyball|softball|lacrosse|wrestling|tennis)|fbs|fcs)\b/.test(label)) return true;
  if (event.sport !== 'football' && event.sport !== 'basketball') return false;
  if (/\b(?:nfl|nba|wnba)\b|national football league/.test(label)) return false;
  return (event.sport === 'football' ? MAJOR_FOOTBALL : MAJOR_BASKETBALL).test(label);
}
const LIVE_START_GRACE_MS = 20 * 60_000;

function fixtureStatus(event) {
  return String(event.status || '').trim().replace(/[-_]/g, ' ');
}
function isLiveFixture(event) {
  return /^(?:live(?: now)?|in progress|in play|playing|halftime|half time|ht|1h|2h|et|bt|p[1-3]|ot|int|break|[1-4](?:st|nd|rd|th)(?: half| quarter| period)?)$/i
    .test(fixtureStatus(event));
}
function isAwaitingLiveStatus(event, now) {
  const elapsed = now - event.start;
  return elapsed >= 0 && elapsed < LIVE_START_GRACE_MS
    && /^(?:scheduled|not started|ns|pre|)$/i.test(fixtureStatus(event));
}
export function allowedLeague(event, rows) {
  return (!isLowerSoccer(event) || rows.some(row => row.id === 'league_' + lowerSoccerLeague(soccerCompetition(event.competition))[0]))
    && (!isArabianSoccer(event) || rows.some(row => row.group === 'arabian_soccer'));
}
function scheduledEvents({ fixtures, isUpcoming, formatTime }, catalog, env, availableCatalogs, now = Date.now()) {
  const priority = ['pwhl', 'espn', 'motogp', 'sportsdb', 'apisports', 'whatson'];
  const enabled = new Set(availableCatalogs.map(row => row.sport));
  const candidates = fixtures.filter(fixture => fixture.provider !== 'whatson' || isUpcoming(fixture)).map(fixtureEvent)
    .filter(event => allowedLeague(event, availableCatalogs) && matchesCatalog(event, catalog) && eligibleEvent(event.sport, event, null, event.competition)
      && (!['winter', 'extreme'].includes(event.sport) || enabled.has(event.sport))
      && (env.SPORTHUB_HIDE_COLLEGE_GAMES !== 'true' || !collegeGame(event)))
    .sort((a, b) => priority.indexOf(a.provider) - priority.indexOf(b.provider) || a.start - b.start);
  const events = [];
  const bySport = new Map();
  const matchesFixture = fixtureComparator();
  for (const event of candidates) {
    let sportEvents = bySport.get(event.sport);
    if (!sportEvents) {
      sportEvents = [];
      bySport.set(event.sport, sportEvents);
    }
    const match = sportEvents.find(previous => (
      Math.abs(previous.start - event.start) < 20 * 60000
      || (event.sport === 'mma' && event.provider === 'whatson' && previous.provider === 'whatson')
    ) && matchesFixture(previous, event));
    if (match) {
      mergeBadges(match, event);
      if (!match.status) match.status = event.status;
    }
    else {
      sportEvents.push(event);
      events.push(event);
    }
  }
  const liveOnly = catalog.id === 'live_now';
  const upcomingOnly = catalog.id === 'upcoming_today';
  return events.sort((a, b) => a.start - b.start)
    .filter(event => (!upcomingOnly && isLiveFixture(event) && event.start <= now)
      || (liveOnly && isAwaitingLiveStatus(event, now))
      || (!liveOnly && !isLiveFixture(event) && isUpcoming(event)))
    .map(event => {
      const upcoming = !isLiveFixture(event);
      const timeLabel = formatTime(event.start);
      return {
        ...event, timeLabel, upcoming, sourceIds: [],
        description: upcoming
          ? [`Starts: ${timeLabel}`, event.sportLabel && `Sport: ${event.sportLabel}`, event.competition, event.name].filter(Boolean).join('\n')
          : cleanEventDescription(event.sport, event.competition, event.teamA, event.teamB, event.sportLabel)
      };
    });
}
function findFixture(event, fixtures, allowUnclassified = false, matchesFixture = sameFixture) {
  const matches = fixtures.filter(fixture => matchesFixture(
    event.sport === 'other' && !event.sportLabel && (allowUnclassified || ['CNC', 'STREMVERSE'].includes(event.provider)
      || (fixture.sport === 'football' && fixture.competition === 'NCAA Football'))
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

export { teamWords, OPTIONAL_SPORT_IDS, arr, isPromo, norm, cleanName, query, decodeCnc, eligibleEvent, cleanEventDescription, eventFrom, sameFixture, mergeBadges, mergeEvents, collegeGame, findFixture, isLeagueChannel, fixtureComparator, fixtureEvent, isLiveFixture, scheduledEvents, SPORTS, sportFrom, displayEventName, matchesCatalog };
