import { arr, isPromo } from './event-matching.js';
import { PROVIDER_LABELS, AIO_PROVIDERS, fetchJson, appendPath } from './providers.js';
import { rankStreams, eligibleHeight, advertisedQuality, streamIdentity } from './stream-quality.js';
import { classifyLanguage, streamLanguageAllowed } from './stream-language.js';

function streamUrl(base, type, id) { return appendPath(base, `stream/${type}/${encodeURIComponent(id)}.json`); }

function isEnglishStream(stream) {
  return classifyLanguage(stream).language === 'english';
}
function isUsableStream(stream, preference) {
  return !!stream && !isPromo(stream) && !stream.externalUrl && !!(stream.url || stream.infoHash || stream.ytId)
    && streamLanguageAllowed(classifyLanguage(stream), preference);
}
function externalMediaStream(stream) {
  if (typeof stream?.externalUrl !== 'string') return null;
  try {
    const url = new URL(stream.externalUrl);
    if (url.protocol !== 'https:' || url.username || url.password
        || !/\.(?:m3u8|mpd|mp4|webm)$/i.test(url.pathname)) return null;
    const { externalUrl, ...playback } = stream;
    return { ...playback, url: externalUrl };
  } catch {
    return null;
  }
}
const providerHealth = new Map();
async function sourceStreams(src, env, timeout, diagnostic) {
  const started = performance.now();
  const provider = AIO_PROVIDERS.find(p => p.key === src.provider);
  if (!provider) return [];
  const base = src.viaAio ? env.AIOSTREAMS_MANIFEST_URL : env[provider.env];
  if (!base) return [];
  try {
    const data = await fetchJson(streamUrl(base, provider.type, src.id), timeout, undefined, env.FETCH_AIOSTREAMS);
    if (!env.SPORTHUB_HOSTED && timeout >= 12000) providerHealth.delete(src.provider);
    const raw = arr(data.streams);
    const externalMedia = raw.map(externalMediaStream).filter(stream => isUsableStream(stream, 'any'));
    const playable = [...raw.filter(stream => isUsableStream(stream, 'any')), ...externalMedia];
    const usable = playable.filter(stream => streamLanguageAllowed(classifyLanguage(stream), env.SPORTHUB_STREAM_LANGUAGES));
    if (diagnostic) {
      const notices = raw.filter(stream => stream?.externalUrl).map(stream =>
        [stream.name, stream.title, stream.description].join(' '));
      Object.assign(diagnostic, {
        received: raw.length, urls: raw.filter(stream => stream?.url).length,
        external: notices.length, externalMedia: externalMedia.length, usable: usable.length, languageExcluded: playable.length - usable.length,
        badGateway: notices.some(text => /\b502\b|bad gateway/i.test(text)),
        timeout: notices.some(text => /time(?:d out|out)/i.test(text))
      });
    }
    return playable;
  } catch (error) {
    if (!env.SPORTHUB_HOSTED && timeout >= 12000 && (error.name === 'AbortError' || /^HTTP (429|5\d\d)$/.test(error.message))) {
      const last = providerHealth.get(src.provider);
      const failures = last?.until > Date.now() ? last.failures + 1 : 1;
      providerHealth.set(src.provider, { failures, until: Date.now() + 60000 });
    }
    if (diagnostic) diagnostic.error = /^HTTP \d{3}$/.test(error.message) ? error.message
      : error.name === 'AbortError' ? 'timeout' : 'request failed';
    throw error;
  } finally {
    if (diagnostic) diagnostic.elapsedMs = Math.round(performance.now() - started);
  }
}
const streamSourceKey = ({ provider, id, viaAio }) => JSON.stringify([provider, id, Boolean(viaAio)]);

async function fetchStreams(sourceIds, env, diagnostics, timeout = 12000, preloaded, options = {}) {
  const { waitUntil, selection, started = performance.now() } = options;
  const enough = new Set();
  const completed = new Map();
  const slow = new Set(sourceIds.filter(src => {
    const recent = providerHealth.get(src.provider);
    return recent?.failures >= 2 && recent.until > Date.now();
  }));
  let signalReady;
  const ready = new Promise(resolve => { signalReady = resolve; });
  const tasks = sourceIds.map(async (src, index) => {
    const early = preloaded?.get(streamSourceKey(src));
    const streams = early ? await early.streams : await sourceStreams(src, env, timeout, diagnostics?.[index]);
    if (early && diagnostics?.[index]) Object.assign(diagnostics[index], early.diagnostic);
    const group = streams.map(stream => ({ stream, provider: PROVIDER_LABELS[src.provider], ...classifyLanguage(stream) }));
    completed.set(index, group);
    for (const candidate of group) {
      if (candidate.codes.includes('en') && streamLanguageAllowed(candidate, env.SPORTHUB_STREAM_LANGUAGES)
          && advertisedQuality(candidate.stream).height >= Math.max(720, parseInt(env.SPORTHUB_MIN_STREAM_RESOLUTION, 10) || 0)
          && eligibleHeight(candidate.stream, 720)) enough.add(streamIdentity(candidate));
    }
    if (enough.size >= 3) signalReady();
  });
  const all = Promise.allSettled(tasks);
  if (waitUntil && env.SPORTHUB_FAST_RESPONSES === 'true') {
    await Promise.race([all, ready]);
    if (enough.size >= 3 && completed.size < tasks.length) {
      const onlySlow = sourceIds.every((src, i) => completed.has(i) || slow.has(src));
      const grace = onlySlow ? 350 : 1200;
      const remaining = Math.max(grace, (onlySlow ? 2200 : 3500) - (performance.now() - started));
      let timer;
      await Promise.race([all, new Promise(resolve => { timer = setTimeout(resolve, remaining); })]);
      clearTimeout(timer);
      waitUntil(all);
    }
  } else await all;
  const returned = completed.size;
  if (selection) {
    selection.sources = sourceIds.length;
    selection.returnedSources = completed.size;
    selection.discoveryMs = Math.round(performance.now() - started);
  }
  const preference = String(env.SPORTHUB_STREAM_LANGUAGES || '').trim().toLowerCase();

  // The preferred mode ranks English first without filtering other languages.
  const preferEnglish = !preference || preference.split(',').some(code => ['preferred','english','en'].includes(code));
  const metrics = selection || {};
  const rank = () => {
    metrics.englishHD = 0;
    const candidates = sourceIds.flatMap((_, i) => completed.get(i) || []);
    const preferred = candidates.filter(candidate => streamLanguageAllowed(candidate, preference));
    metrics.languageExcluded = candidates.length - preferred.length;
    return rankStreams(preferred, {
      preferEnglish, qualityFirst: true, metrics, waitUntil: env.SPORTHUB_HOSTED ? undefined : waitUntil, deduplicate: true, quick: env.SPORTHUB_FAST_RESPONSES === 'true',
      minimumHeight: parseInt(env.SPORTHUB_MIN_STREAM_RESOLUTION, 10) || 0,
      keepUnknown: !parseInt(env.SPORTHUB_MIN_STREAM_RESOLUTION, 10) || env.SPORTHUB_MIN_STREAM_RESOLUTION.endsWith(",unknown"),
      maximumPerAddon: Number(env.SPORTHUB_MAX_STREAMS_PER_ADDON) || Infinity
    });
  };
  const ranked = await rank();
  if (returned === tasks.length || metrics.englishHD >= 3) return ranked;
  // A playlist can invalidate advertised quality. Give late alternatives their full window.
  await all;
  if (selection) selection.returnedSources = completed.size;
  return completed.size === returned ? ranked : rank();
}

export { fetchStreams, sourceStreams, isEnglishStream, isUsableStream, streamSourceKey };
