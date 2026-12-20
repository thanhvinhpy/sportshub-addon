const PLAYLIST_HOSTS = new Set([
  'nuviosports.xyz', 'stream.nuviosports.xyz',
  'live-pull.aisports.mobi', 'sonyeventsglobal.akamaized.net', 'sports.nebulapro.xyz'
]);
const PROBE_BATCH_SIZE = 6;
const MAX_PROBES = 24;
const MAX_PLAYLIST_BYTES = 65536;

function resolution(value) {
  const label = String(value ?? '').trim();
  return Number(label.match(/\b\d{3,5}\s*[x×]\s*(\d{3,4})\b/i)?.[1])
    || Number(label.match(/\b(4320|2160|1440|1080|900|720|576|540|480|432|360|288|240)[pi](?:[ .]?(?:24|25|30|50|60)(?:fps)?)?\b/i)?.[1])
    || (/^\d{3,4}$/.test(label) ? Number(label) : 0)
    || (/\b(?:4k|uhd)\b/i.test(label) ? 2160 : 0)
    || (/\b(?:fhd|full hd)\b/i.test(label) ? 1080 : 0);
}

export function advertisedQuality(stream) {
  const file = stream.behaviorHints?.filename;
  const label = [stream.name, stream.title, stream.description, typeof file === 'string' ? file.replaceAll('_', ' ') : ''].filter(Boolean).join(' ');
  const bitrate = label.match(/\b(\d+(?:\.\d+)?)\s*(mbps|kbps)\b/i);
  return {
    height: [stream.height, stream.resolution?.height, stream.video?.height, stream.behaviorHints?.videoHeight]
      .map(Number).find(height => Number.isInteger(height) && height >= 144 && height <= 8640)
      || resolution(stream.resolution) || resolution(stream.video?.resolution) || resolution(stream.quality) || resolution(label),
    bitrate: Number(stream.bitrate) || (bitrate ? Number(bitrate[1]) * (bitrate[2].toLowerCase() === 'mbps' ? 1e6 : 1e3) : 0),
    bitrateType: 'reported'
  };
}

function playlistQuality(text) {
  const variants = [...text.matchAll(/^#EXT-X-STREAM-INF:([^\r\n]+)/gm)].map(([, attributes]) => {
    const height = Number(attributes.match(/(?:^|,)\s*RESOLUTION\s*=\s*(?:")?\d+\s*x\s*(\d+)/i)?.[1]) || 0;
    const average = Number(attributes.match(/(?:^|,)AVERAGE-BANDWIDTH=(\d+)/)?.[1]) || 0;
    const peak = Number(attributes.match(/(?:^|,)BANDWIDTH=(\d+)/)?.[1]) || 0;
    return { height, bitrate: average || peak, bitrateType: average ? 'avg' : 'peak' };
  }).sort((a, b) => b.height - a.height || b.bitrate - a.bitrate);
  return variants.length ? { ...variants[0], adaptive: variants.length > 1 } : null;
}

function playlistUrl(value) {
  try {
    const url = new URL(value);
    if (url.protocol === 'https:' && !url.username && !url.password && !url.port
        && PLAYLIST_HOSTS.has(url.hostname)
        && (/\.m3u8$/i.test(url.pathname) || !/\.[^/]+$/.test(url.pathname))) return url.href;
  } catch {
    return null;
  }
  return null;
}

const playlistHealth = new Map();
const pendingChecks = new Map();
const PLAYLIST_HEALTH_TTL = 30_000;
const RESOLUTION_TTL = 120_000;
const recentResolutions = new Map();
const PLAYLIST_HEALTH_CACHE_SIZE = 128;
const PLAYBACK_HEADER_NAMES = new Set(['accept', 'origin', 'referer', 'user-agent']);

async function checkPlaylist(url, headers, timeout) {
  const explicitPlaylist = /\.m3u8$/i.test(new URL(url).pathname);
  let reader;
  try {
    const response = await fetch(url, { headers, redirect: 'manual', signal: AbortSignal.timeout(timeout) });
    if (response.status === 404 || response.status === 410) {
      await response.body?.cancel();
      return explicitPlaylist ? { state: 'dead' } : undefined;
    }
    const contentType = response.headers.get('content-type') || '';
    if (!response.ok || !response.body || Number(response.headers.get('content-length')) > MAX_PLAYLIST_BYTES
        || (!explicitPlaylist && !/mpegurl|^text\//i.test(contentType))) {
      await response.body?.cancel();
      return;
    }

    reader = response.body.getReader();
    const decoder = new TextDecoder();
    let size = 0;
    let text = '';
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > MAX_PLAYLIST_BYTES) return;
      text += decoder.decode(value, { stream: true });
    }
    text = (text + decoder.decode()).trimStart();
    if (!/^#EXTM3U(?:\r?\n|$)/.test(text)) return explicitPlaylist ? { state: 'dead' } : undefined;
    if (/^#EXT(?:INF:|-X-STREAM-INF:)[^\r\n]*\r?\n(?:#[^\r\n]*\r?\n)*[^#\s]/m.test(text)) {
      return { state: 'verified', quality: playlistQuality(text) };
    }
  } catch {
    // Network errors and client-specific access rules are inconclusive.
  } finally {
    if (reader) await reader.cancel().catch(() => {});
  }
}

function playlistRequest(stream) {
  const url = playlistUrl(stream.url);
  if (!url) return;
  const headers = Object.entries({
    ...stream.proxyHeaders?.request,
    ...stream.behaviorHints?.proxyHeaders?.request
  })
    .map(([name, value]) => [name.toLowerCase(), value])
    .sort(([a], [b]) => a.localeCompare(b));
  if (headers.some(([name, value]) =>
    !PLAYBACK_HEADER_NAMES.has(name) || typeof value !== 'string' || /[\r\n]/.test(value))) return;
  return { url, headers, key: JSON.stringify([url, headers]) };
}

function probePlaylist({ key, url, headers }, timeout) {
  if (pendingChecks.has(key)) return pendingChecks.get(key);
  const probe = checkPlaylist(url, Object.fromEntries(headers), timeout).then(result => {
    if (result) {
      if (result.quality?.height) {
        if (recentResolutions.size >= PLAYLIST_HEALTH_CACHE_SIZE) recentResolutions.delete(recentResolutions.keys().next().value);
        recentResolutions.set(key, { height: result.quality.height, expires: Date.now() + RESOLUTION_TTL });
      } else if (result.state === 'dead') recentResolutions.delete(key);
      playlistHealth.delete(key);
      if (playlistHealth.size >= PLAYLIST_HEALTH_CACHE_SIZE) {
        playlistHealth.delete(playlistHealth.keys().next().value);
      }
      playlistHealth.set(key, { result, expires: Date.now() + PLAYLIST_HEALTH_TTL });
    }
    return result;
  }).finally(() => pendingChecks.delete(key));
  pendingChecks.set(key, probe);
  return probe;
}

export function streamIdentity({ stream, provider }) {
  return JSON.stringify([provider, stream.url, stream.infoHash, stream.fileIdx, stream.ytId,
    stream.behaviorHints, stream.proxyHeaders]);
}

export function eligibleHeight(stream, minimum, keepUnknown = true) {
  const request = playlistRequest(stream);
  const cached = request && playlistHealth.get(request.key);
  const result = cached?.expires > Date.now() ? cached.result : null;
  const fallback = request && recentResolutions.get(request.key);
  const height = result?.quality?.height || advertisedQuality(stream).height
    || (fallback?.expires > Date.now() && fallback.height);
  return result?.state !== 'dead' && (height ? height >= minimum : keepUnknown);
}

function compareQuality(a, b) {
  return b.languageRank - a.languageRank
    || b.quality.height - a.quality.height
    || b.quality.bitrate - a.quality.bitrate;
}

function firstPerProvider(entries) {
  const seen = new Set();
  const first = [], remaining = [];
  for (const entry of entries) {
    (seen.has(entry.provider) ? remaining : first).push(entry);
    seen.add(entry.provider);
  }
  return [...first, ...remaining];
}

export async function rankStreams(candidates, { preferEnglish = true, quick = false, qualityFirst = false, minimumHeight = 0, keepUnknown = true, maximumPerAddon = Infinity, deduplicate = false, metrics, waitUntil } = {}) {
  const entries = candidates.map(candidate => ({
    ...candidate,
    languageRank: Number(candidate.language === 'english' || candidate.language === 'other')
      + Number(preferEnglish && Boolean(candidate.language === 'english' || candidate.codes?.includes('en'))),
    quality: advertisedQuality(candidate.stream),
    request: playlistRequest(candidate.stream)
  }));
  const byQuality = [...entries].sort(compareQuality);
  const checks = new Map();
  const queue = new Map();
  for (const { request } of firstPerProvider(byQuality.filter(entry => entry.request))) {
    if (!request || checks.has(request.key) || queue.has(request.key)) continue;
    const cached = playlistHealth.get(request.key);
    if (cached?.expires > Date.now()) {
      checks.set(request.key, cached.result);
      if (cached.result.state === 'dead') continue;
    }
    queue.set(request.key, request);
  }

  const requests = quick ? [...queue.values()].filter(request => !checks.has(request.key)).slice(0, PROBE_BATCH_SIZE)
    : [...queue.values()];
  let started = 0;
  for (let offset = 0; offset < requests.length; offset += PROBE_BATCH_SIZE) {
    const batch = requests.slice(offset, offset + PROBE_BATCH_SIZE);
    await Promise.all(batch.map(async request => {
      if (checks.has(request.key)) return checks.get(request.key);
      if (!pendingChecks.has(request.key)) {
        if (started >= MAX_PROBES) return;
        started++;
      }
      const result = await probePlaylist(request, quick ? 550 : 1200);
      checks.set(request.key, result);
      return result;
    }));
    if (started >= MAX_PROBES) break;
  }

  if (quick && waitUntil) {
    // Spend at most four more playlist requests on previously unmeasured feeds.
    const unknown = new Set(entries.filter(entry => !entry.quality.height).map(entry => entry.request?.key));
    const extra = [...queue.values()].filter(request => unknown.has(request.key) && !checks.has(request.key)).slice(0, 4);
    if (extra.length) waitUntil(Promise.allSettled(extra.map(request => probePlaylist(request, 1200))));
  }
  for (const entry of entries) {
    const fallback = recentResolutions.get(entry.request?.key);
    if (!entry.quality.height && fallback?.expires > Date.now()) entry.quality.height = fallback.height;
    const result = checks.get(entry.request?.key);
    entry.state = result?.state;
    const measured = result?.quality;
    if (measured) {
      entry.quality = { ...entry.quality, adaptive: measured.adaptive, height: measured.height || entry.quality.height,
        ...(measured.bitrate && { bitrate: measured.bitrate, bitrateType: measured.bitrateType }) };
    }
  }

  if (metrics) {
    metrics.playlistsChecked = started;
    metrics.dead = entries.filter(entry => entry.state === 'dead').length;
    metrics.resolutionExcluded = entries.filter(entry => entry.state !== 'dead'
      && entry.quality.height && entry.quality.height < minimumHeight).length;
    metrics.duplicates = 0;
  }
  const verifiedOrder = (a, b) => Number(b.state === 'verified') - Number(a.state === 'verified');
  const ranked = entries.filter(entry => entry.state !== 'dead'
      && (entry.quality.height ? entry.quality.height >= minimumHeight : keepUnknown))
    .sort(qualityFirst
      ? (a, b) => b.languageRank - a.languageRank
        || b.quality.height - a.quality.height
        || verifiedOrder(a, b)
        || b.quality.bitrate - a.quality.bitrate
      : (a, b) => verifiedOrder(a, b) || compareQuality(a, b));
  const seen = new Set();
  const counts = new Map();
  const ordered = [];
  for (let start = 0; qualityFirst && start < ranked.length;) {
    const a = ranked[start];
    let end = start + 1;
    while (end < ranked.length) {
      const b = ranked[end];
      if (a.languageRank !== b.languageRank || a.quality.height !== b.quality.height ||
          verifiedOrder(a, b) || a.quality.bitrate !== b.quality.bitrate) break;
      end++;
    }
    ordered.push(...firstPerProvider(ranked.slice(start, end)));
    start = end;
  }
  return (qualityFirst ? ordered : firstPerProvider(ranked))
    .filter(entry => {
      const { provider } = entry;
      if (deduplicate) {
        const key = streamIdentity(entry);
        if (seen.has(key)) {
          if (metrics) metrics.duplicates++;
          return false;
        }
        seen.add(key);
      }
      const count = counts.get(provider) ?? 0;
      if (count >= maximumPerAddon) return false;
      counts.set(provider, count + 1);
      return true;
    })
    .map(({ stream, provider, language, languageLabel, quality, state, codes }) => {
      if (metrics && quality.height >= 720 && codes?.includes('en')) metrics.englishHD++;
      const { name, title, description, ...playback } = stream;
      const resolutionLabel = quality.height ? `${quality.adaptive ? 'Up to ' : ''}${quality.height}p` : 'Quality unknown';
      const bitrateLabel = quality.bitrate ? `${Number((quality.bitrate / 1e6).toFixed(2))} Mbps ${quality.bitrateType}` : 'Bitrate unknown';
      const details = [...new Set([name, title, description].filter(Boolean)), `Addon: ${provider}`].join('\n');
      const labels = [resolutionLabel, bitrateLabel, languageLabel || (language === 'english' ? 'English' : 'Language unverified')];
      if (state === 'verified') labels.push('⚡ Verified');
      return { ...playback, name: labels.join(' · '), description: details };
    });
}
