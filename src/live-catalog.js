import { snapshotSeconds, playableGraceMs, recentSnapshot, retainOnOutage } from './cache-policy.js';
import { allowedLeague, cleanEventDescription, teamWords, mergeEvents, OPTIONAL_SPORT_IDS, norm, isLeagueChannel, fixtureComparator, sameFixture, fixtureEvent, isLiveFixture, scheduledEvents, findFixture } from './event-matching.js';
import { sourceStreams } from './stream-selection.js';
import { discoverLiveEvents } from './provider-discovery.js';
import { postedScheduleFixtures } from './fixtures.js';
import { eligibleHeight } from './stream-quality.js';
import { classifyLanguage, streamLanguageAllowed } from './stream-language.js';

function indexKnownFixtures(fixtures, matchesFixture) {
  const bySport = new Map();
  const byTeamWord = new Map();
  for (const fixture of fixtures) {
    const sport = fixture.sport;
    if (!bySport.has(sport)) bySport.set(sport, []);
    bySport.get(sport).push(fixture);
    if (!fixture.teamA || !fixture.teamB) continue;
    if (!byTeamWord.has(sport)) byTeamWord.set(sport, new Map());
    const words = byTeamWord.get(sport);
    for (const word of new Set([...teamWords(fixture.teamA).words, ...teamWords(fixture.teamB).words])) {
      if (!words.has(word)) words.set(word, []);
      words.get(word).push(fixture);
    }
  }
  return event => {
    // These sports can match a title or card number without matching both team names.
    if (['mma', 'motorsport', 'winter', 'extreme'].includes(event.sport) || OPTIONAL_SPORT_IDS.has(event.sport)) {
      return bySport.get(event.sport)?.some(fixture => matchesFixture(event, fixture)) ?? false;
    }
    if (!event.teamA || !event.teamB) return false;
    const words = byTeamWord.get(event.sport);
    if (!words) return false;
    // Both teams must share a word in either orientation. Search the smaller candidate list.
    const candidates = team => [...teamWords(team).words].flatMap(word => words.get(word) || []);
    const home = candidates(event.teamA);
    if (!home.length) return false;
    const away = candidates(event.teamB);
    return (home.length <= away.length ? home : away).some(fixture => matchesFixture(event, fixture));
  };
}

const easternBroadcastTime = new Intl.DateTimeFormat('en-US', {
  timeZone: 'America/New_York', weekday: 'short', hour: '2-digit', minute: '2-digit', hourCycle: 'h23'
});
const isTnaImpact = event => /^(?:tna (?:thursday night )?impact|thursday night impact)(?: wrestling)?$/.test(norm(event.name));

function isChannelFeed(stream) {
  if (stream.isChannel === true || stream.channelName || stream.behaviorHints?.isChannel === true) return true;
  const details = [stream.name, stream.title, stream.description].join('\n');
  return /(?:^|\n)\s*📡\s*[^\n]+|(?:^|\n)\s*(?:tv channel|linear tv|channel feed|channel\s*:)\b|📺[^\n]+\bfeed\s*\d/i.test(details);
}

function broadcastWindow(event, now, posted, matchesFixture) {
  if (isTnaImpact(event)) {
    // AMC publishes Thursday 9–11 p.m. Eastern as its recurring Impact window.
    const parts = Object.fromEntries(easternBroadcastTime.formatToParts(now).map(({ type, value }) => [type, value]));
    const minutes = Number(parts.hour) * 60 + Number(parts.minute);
    if (parts.weekday === 'Thu' && minutes >= 1260 && minutes < 1380) {
      const minuteStart = now - now % 60_000;
      return { start: minuteStart - (minutes - 1260) * 60_000, end: minuteStart + (1380 - minutes) * 60_000 };
    }
    return null;
  }
  return posted.find(fixture => fixture.start <= now && now < fixture.end
    && (norm(fixture.name) === norm(event.name) || matchesFixture(fixture, event)));
}

// Match only exact team pairs with one unambiguous sport across catalogs.
function reconcileSports(events) {
  const key = event => event.teamB && JSON.stringify([norm(event.teamA), norm(event.teamB)].sort());
  const byPair = new Map();
  for (const event of events) {
    if (event.sport === 'other' || !key(event)) continue;
    const id = key(event);
    const prior = byPair.get(id);
    if (!prior) byPair.set(id, { ...event });
    else if (prior.sport !== event.sport) prior.conflict = true;
    else if (event.eligible && !prior.eligible) Object.assign(prior, { competition: event.competition, eligible: true });
  }
  return events.map(event => {
    if (event.sport !== 'other' || event.sportLabel || event.onlyScoreboard) return event;
    const match = byPair.get(key(event));
    if (!match || match.conflict) return event;
    return { ...event, sport: match.sport, competition: match.competition, eligible: match.eligible, college: match.college };
  });
}

function channelSport(streams) {
  const labels = streams.map(s => [s.name, s.title, s.description, s.behaviorHints?.filename].join(' ')).join(' ');
  const hits = ['cricket', 'rugby', 'soccer'].filter(sport => new RegExp('\\b' + sport + '\\b', 'i').test(labels));
  return hits.length === 1 ? hits[0] : undefined;
}

async function checkAddOnCards(events, known, env, previous, now, liveScoreboard, quick, cacheOptions) {
  const covered = [], supplement = [];
  const scoreboard = new Map();
  const matchesFixture = fixtureComparator();
  let matchesKnown;
  const collegeFootball = known.filter(fixture => fixture.sport === 'football' && fixture.competition === 'NCAA Football');
  for (const event of events) {
    if (liveScoreboard) {
      const fixture = findFixture(event, liveScoreboard, true, matchesFixture);
      if (fixture) {
        const card = scoreboard.get(fixture) || { ...fixture, sourceIds: [], scoreboard: true };
        for (const source of event.sourceIds) {
          if (!card.sourceIds.some(existing => existing.id === source.id && existing.provider === source.provider
              && Boolean(existing.viaAio) === Boolean(source.viaAio))) card.sourceIds.push(source);
        }
        scoreboard.set(fixture, card);
        continue;
      }
      if (event.onlyScoreboard || !event.eligible) continue;
    }
    const backedBySchedule = event.sport === 'other' ? findFixture(event, collegeFootball, false, matchesFixture)
      : (matchesKnown ??= indexKnownFixtures(known, matchesFixture))(event);
    (backedBySchedule ? covered : supplement).push(event);
  }
  const checks = new Map(previous?.checks || []);
  const sourceKey = source => JSON.stringify([source.provider, source.id, Boolean(source.viaAio)]);
  const gameKey = event => JSON.stringify(event.scoreboard ? ['fixture', event.id, event.start]
    : [event.sport, norm(event.name)]);
  const stillPlayable = record => record.playableAt > now - playableGraceMs;
  // A live fixture can keep a verified source even when it temporarily drops out of a provider catalog.
  for (const fixture of liveScoreboard || []) {
    const card = { ...fixture, scoreboard: true };
    if (!scoreboard.has(fixture) && checks.has(gameKey(card))) scoreboard.set(fixture, card);
  }
  const candidates = [...scoreboard.values(), ...mergeEvents(supplement, matchesFixture)].map(event => {
    const key = gameKey(event);
    const prior = checks.get(key);
    const sources = new Map(prior?.sources?.filter(([, record]) => stillPlayable(record)) || []);
    const previousSources = new Map(prior?.sources);
    for (const source of event.sourceIds) {
      const id = sourceKey(source);
      sources.set(id, { ...previousSources.get(id), source });
    }
    const due = [...sources.values()].filter(record =>
      !record.attemptedAt || now - record.attemptedAt >= (stillPlayable(record) ? 45_000 : 20_000))
      .sort((a, b) => Number(stillPlayable(b)) - Number(stillPlayable(a))
        || (a.attemptedAt || 0) - (b.attemptedAt || 0));
    return { event, key, sources, due, attemptedAt: prior?.attemptedAt };
  });
  // Give new kickoffs a head start without starving older unchecked games.
  const priority = candidate => {
    if (candidate.attemptedAt) return candidate.attemptedAt;
    const recentStart = candidate.event.start >= now - 15 * 60_000;
    return now - (recentStart ? 150_000 : 90_000);
  };
  const pending = candidates.filter(candidate => candidate.due.length).sort((a, b) => priority(a) - priority(b));
  // Reserve room for both fixture and add-on cards, then use spare capacity on the oldest checks.
  const batch = new Set([
    ...pending.filter(candidate => candidate.event.scoreboard).slice(0, 18),
    ...pending.filter(candidate => !candidate.event.scoreboard).slice(0, 6)
  ]);
  for (const candidate of pending) {
    if (batch.size >= 24) break;
    batch.add(candidate);
  }
  const preference = String(env.SPORTHUB_STREAM_LANGUAGES || '').trim().toLowerCase();
  let failedChecks = 0;
  async function checkSource(candidate, record) {
    record.attemptedAt = candidate.attemptedAt = now;
    try {
      const key = sourceKey(record.source);
      const requests = cacheOptions.streamRequests;
      if (!requests.has(key)) requests.set(key, sourceStreams(record.source, env, 3000));
      const streams = await requests.get(key);
      const playable = streams.filter(stream => streamLanguageAllowed(classifyLanguage(stream), preference)
        && eligibleHeight(stream, parseInt(env.SPORTHUB_MIN_STREAM_RESOLUTION, 10) || 0, !parseInt(env.SPORTHUB_MIN_STREAM_RESOLUTION, 10) || env.SPORTHUB_MIN_STREAM_RESOLUTION.endsWith(",unknown")));
      if (candidate.event.sport === 'other' && !candidate.event.sportLabel) record.sport = channelSport(streams);
      record.playableAt = playable.length ? now : 0;
      record.channelOnly = playable.length > 0 && playable.every(isChannelFeed);
    } catch {
      failedChecks++;
      // A timeout is inconclusive. Keep the previous confirmation until it expires.
    }
  }
  const queue = [...batch].slice(0, quick ? 6 : batch.size);
  for (let offset = 0; offset < queue.length; offset += 6) {
    await Promise.all(queue.slice(offset, offset + 6).map(candidate => checkSource(candidate, candidate.due[0])));
    if (!offset && cacheOptions.preview && queue.length > 6) {
      const partial = await buildSnapshot(true);
      if (partial?.events.length) cacheOptions.preview.events = partial.events;
    }
  }
  const retries = quick ? [] : queue.filter(candidate => candidate.due.length > 1
    && ![...candidate.sources.values()].some(record => stillPlayable(record) && !record.channelOnly)).slice(0, 6);
  await Promise.all(retries.map(candidate => checkSource(candidate, candidate.due[1])));

  return buildSnapshot();
  async function buildSnapshot(partial = false) {
    let posted;
    const currentChecks = [];
    const verified = [];
    for (const { key, event, sources, attemptedAt } of candidates) {
      if (attemptedAt) currentChecks.push([key, { attemptedAt, sources: [...sources] }]);
      const records = [...sources.values()];
      const working = records.filter(stillPlayable);
      if (!working.length) continue;
      const hints = new Set(working.map(record => record.sport).filter(Boolean));
      const sport = event.sport === 'other' && hints.size === 1 ? [...hints][0] : event.sport;
      if (sport === 'soccer' && event.sport === 'other') continue;
      const scheduledShow = isTnaImpact(event);
      const needsWindow = scheduledShow || (working.every(record => record.channelOnly)
        && !(event.scoreboard && isLiveFixture(event)));
      if (needsWindow && !scheduledShow) {
        posted ??= (await postedScheduleFixtures(undefined, cacheOptions).catch(() => [])).map(fixtureEvent);
      }
      const window = needsWindow ? broadcastWindow(event, now, posted || [], matchesFixture) : null;
      if (needsWindow && !window) continue;
      verified.push({
        ...event, sport,
        ...(sport !== event.sport ? { description: cleanEventDescription(sport, event.competition, event.teamA, event.teamB) } : {}),
        ...(window ? { broadcastStart: window.start, broadcastEnd: window.end } : {}),
        sourceIds: [...working, ...records.filter(record => !stillPlayable(record))].map(record => record.source)
      });
    }
    if (!partial && retainOnOutage(queue.length + retries.length, failedChecks,
      verified.length + (liveScoreboard ? 0 : covered.length), previous)) return null;
    return { events: liveScoreboard ? verified : [...covered, ...verified], checks: currentChecks };
  }
}

const pendingLiveRefreshes = new Map();

async function discoveredLiveEvents(env, cacheOptions, scheduleCached, knownFixtures, liveScoreboard, coldSchedule) {
  const { cache, origin, waitUntil, waitForLiveChecks } = cacheOptions;
  if (!cache || !(env.AIOSTREAMS_MANIFEST_URL || env.NUVIO_MANIFEST_URL || env.CNC_MANIFEST_URL)) return [];
  const checkAllAddOnCards = Boolean(liveScoreboard) || env.SPORTHUB_CHECK_LIVE_ADDON_STREAMS === 'true';
  const settings = JSON.stringify(['sports-v11', env.SPORTHUB_TIME_ZONE, env.SPORTHUB_CLOCK_FORMAT, env.AIOSTREAMS_MANIFEST_URL, env.NUVIO_MANIFEST_URL, env.CNC_MANIFEST_URL,
    env.SPORTHUB_STREAM_LANGUAGES, env.SPORTHUB_MIN_STREAM_RESOLUTION, env.SPORTHUB_HIDE_COLLEGE_GAMES, checkAllAddOnCards, Boolean(liveScoreboard),
    ...(env.FETCH_AIOSTREAMS ? [env.SPORTHUB_CATALOGS?.split(",").sort()] : []),
    ...(waitForLiveChecks ? ['full-live'] : [])]);
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(settings)));
  const hash = [...digest].map(byte => byte.toString(16).padStart(2, '0')).join('');
  const key = new Request(new URL('/.sportshub-cache/live-addons/v11/' + hash, origin));
  let previous = await Promise.resolve().then(() => cache.match(key))
    .then(response => response?.json()).catch(() => null);
  const now = Date.now();
  previous = recentSnapshot(previous, now);
  const shared = waitForLiveChecks && env.SPORTSHUB_LIVE_SNAPSHOT;
  const { scheduledRefresh } = cacheOptions;
  if (shared && (!previous || previous.refreshedAt < now - 60_000)) {
    const saved = await shared.get(hash, 'json').catch(() => undefined);
    if (recentSnapshot(saved, now) && (!previous || saved.refreshedAt > previous.refreshedAt)) {
      previous = saved;
    }
  }
  const freshFor = waitForLiveChecks && !previous?.events?.length ? 5_000 : liveScoreboard ? 20_000 : 60_000;
  if (!scheduledRefresh && previous?.refreshedAt > now - freshFor) return previous.events;
  if (!scheduleCached && !coldSchedule && !waitForLiveChecks) return previous?.refreshedAt > now - 180_000 ? previous.events : [];

  const refreshKey = scheduledRefresh ? key.url + '#scheduled' : key.url;
  let job = pendingLiveRefreshes.get(refreshKey);
  if (!job) {
    const preview = waitForLiveChecks && waitUntil && !scheduledRefresh && !previous?.events?.length ? { events: [] } : null;
    const options = { ...cacheOptions, preview, streamRequests: new Map() };
    const refresh = (async () => {
      const quick = env.SPORTHUB_FAST_RESPONSES === 'true' && Boolean(liveScoreboard) && (!previous || coldSchedule);
      const discoveryEnv = quick ? { ...env, SPORTHUB_CATALOG_TIMEOUT_MS: 3000 } : env;
      const progress = { cards: [], failed: new Set() };
      // Start verifying the fast catalogs while waiting for the slow ones.
      // Only the complete pass may write either cache.
      let early;
      const timer = preview && setTimeout(() => {
        const cards = reconcileSports(progress.cards);
        if (!cards.length) return;
        early = checkAddOnCards(cards, knownFixtures(), env, previous, now, liveScoreboard, true, options)
          .then(result => { if (result?.events.length) preview.events = result.events; }).catch(() => {});
      }, 1800);
      const listings = await discoverLiveEvents(discoveryEnv, checkAllAddOnCards, Boolean(liveScoreboard), progress)
        .finally(() => { if (timer) clearTimeout(timer); });
      if (!listings) return previous?.events || [];
      const discovered = reconcileSports(listings);
      // A missing provider cannot confirm that its previously verified games ended.
      // Recheck those sources, keeping the original grace deadline on errors.
      for (const event of previous?.events || []) {
        if (event.scoreboard || !progress.failed.has(event.catalogKey) || !event.eligible) continue;
        if (discovered.some(card => card.provider === event.provider && card.id === event.id)) continue;
        const missingSince = event.missingSince ?? now;
        if (now - missingSince < playableGraceMs) discovered.push({ ...event, missingSince });
      }
      const snapshot = checkAllAddOnCards ? await checkAddOnCards(discovered, knownFixtures(), env, previous, now, liveScoreboard, quick, options)
        : { events: discovered };
      if (early) await early;
      if (!snapshot) return previous?.events || [];
      const result = { ...snapshot, refreshedAt: now };
      await cache.put(key, Response.json(result, {
        headers: { 'cache-control': 'public, max-age=' + snapshotSeconds }
      })).catch(() => {});
      // Only the four-minute cron writes KV. Catalog opens refresh the edge cache.
      if (scheduledRefresh && shared) {
        await shared.put(hash, JSON.stringify(result), { expirationTtl: snapshotSeconds });
      }
      return snapshot.events;
    })().finally(() => pendingLiveRefreshes.delete(refreshKey));
    job = { refresh, preview };
    pendingLiveRefreshes.set(refreshKey, job);
  }
  const { refresh } = job;
  if (liveScoreboard && previous && waitUntil && !waitForLiveChecks) {
    waitUntil(refresh.catch(() => {}));
    return previous.events;
  }
  if (waitForLiveChecks && waitUntil && !scheduledRefresh && cacheOptions.deadline) {
    // NuvioTVOS gives Home eight seconds, including the fixture lookup.
    waitUntil(refresh.catch(() => {}));
    const recent = previous?.events || [];
    if (recent.length) return recent;
    let timer;
    try {
      return await Promise.race([
        refresh,
        new Promise(resolve => {
          timer = setTimeout(() => resolve(job.preview?.events || []), Math.max(1, cacheOptions.deadline - performance.now()));
        })
      ]);
    } finally {
      clearTimeout(timer);
    }
  }
  return refresh;
}
async function liveCatalogEvents(schedule, env, availableCatalogs, cacheOptions, now) {
  const live = scheduledEvents(schedule, { id: 'live_now' }, env, availableCatalogs, now)
    .filter(event => event.sport !== 'other');
  let known;
  const knownFixtures = () => known ??= schedule.fixtures.map(fixtureEvent);
  const checkScoreboard = env.SPORTHUB_CHECK_SCOREBOARD_STREAMS === 'true';
  const coldSchedule = env.SPORTHUB_FAST_RESPONSES === 'true' && schedule.partial && !schedule.cached;
  const listings = await discoveredLiveEvents(env, cacheOptions, schedule.cached && !schedule.refreshing,
    knownFixtures, checkScoreboard ? live : undefined, coldSchedule);
  const checkedAt = Date.now();
  const discovered = listings.filter(event => allowedLeague(event, availableCatalogs) && !isLeagueChannel(event.name, event.teamB)
    && (!event.broadcastEnd || (event.broadcastStart <= checkedAt && checkedAt < event.broadcastEnd)));
  const enabled = new Set(availableCatalogs.map(row => row.sport));
  if (checkScoreboard) {
    return discovered.flatMap(event => {
      if (event.scoreboard) {
        const current = live.find(card => card.id === event.id);
        return current ? [{ ...current, sourceIds: event.sourceIds, broadcastEnd: event.broadcastEnd }] : [];
      }
      return (env.SPORTHUB_HIDE_COLLEGE_GAMES !== 'true' || !event.college)
        && (!['winter', 'extreme'].includes(event.sport) || enabled.has(event.sport)) ? [event] : [];
    });
  }
  if (!discovered.length) return live;
  const fixtures = knownFixtures();
  const collegeFootball = fixtures.filter(fixture => fixture.sport === 'football' && fixture.competition === 'NCAA Football');
  const supplements = [];
  for (const event of discovered) {
    const fixture = findFixture(event, collegeFootball);
    if (fixture) {
      const card = live.find(candidate => !candidate.upcoming && sameFixture(candidate, fixture));
      if (card) card.sourceIds.push(...event.sourceIds);
      continue;
    }
    if ((env.SPORTHUB_HIDE_COLLEGE_GAMES !== 'true' || !event.college)
        && (!['winter', 'extreme'].includes(event.sport) || enabled.has(event.sport))
        && (event.sport === 'other' || !fixtures.some(candidate => sameFixture(event, candidate)))) {
      supplements.push(event);
    }
  }
  return [...live, ...mergeEvents(supplements)];
}

export { liveCatalogEvents };
