const PLAYLIST_HOSTS = new Set([
  'nuviosports.xyz', 'stream.nuviosports.xyz',
  'live-pull.aisports.mobi', 'sonyeventsglobal.akamaized.net', 'sports.nebulapro.xyz'
]);
const PROBE_BATCH_SIZE = 6;
const MAX_PROBES = 24;
const MAX_PLAYLIST_BYTES = 65536;

function resolution(value) {
  return Number(String(value ?? '').match(/\b(2160|1440|1080|720|576|540|480|360|240)p\b/i)?.[1])
    || (/\b(?:4k|uhd)\b/i.test(value) ? 2160 : 0);
}

function advertisedQuality(stream) {
  const label = [stream.resolution, stream.name, stream.title, stream.description].filter(Boolean).join(' ');
  const bitrate = label.match(/\b(\d+(?:\.\d+)?)\s*(mbps|kbps)\b/i);
  return {
    height: Number(stream.height) || resolution(label),
    bitrate: Number(stream.bitrate) || (bitrate ? Number(bitrate[1]) * (bitrate[2].toLowerCase() === 'mbps' ? 1e6 : 1e3) : 0),
    bitrateType: 'reported'
  };
}

function playlistQuality(text) {
  const variants = [...text.matchAll(/^#EXT-X-STREAM-INF:([^\r\n]+)/gm)].map(([, attributes]) => {
    const height = Number(attributes.match(/(?:^|,)RESOLUTION=\d+x(\d+)/)?.[1]) || 0;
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
        && PLAYLIST_HOSTS.has(url.hostname) && /\.m3u8$/i.test(url.pathname)) return url.href;
  } catch {
    return null;
  }
  return null;
}

const playlistHealth = new Map();
const pendingChecks = new Map();
const PLAYLIST_HEALTH_TTL = 30_000;
const PLAYLIST_HEALTH_CACHE_SIZE = 128;
const PLAYBACK_HEADER_NAMES = new Set(['accept', 'origin', 'referer', 'user-agent']);

async function checkPlaylist(url, headers) {
  let reader;
  try {
    const response = await fetch(url, { headers, redirect: 'manual', signal: AbortSignal.timeout(1200) });
    if (response.status === 404 || response.status === 410) {
      await response.body?.cancel();
      return { state: 'dead' };
    }
    if (!response.ok || !response.body || Number(response.headers.get('content-length')) > MAX_PLAYLIST_BYTES) {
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
    if (!/^#EXTM3U(?:\r?\n|$)/.test(text)) return { state: 'dead' };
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
  const headers = Object.entries(stream.behaviorHints?.proxyHeaders?.request || {})
    .map(([name, value]) => [name.toLowerCase(), value])
    .sort(([a], [b]) => a.localeCompare(b));
  if (headers.some(([name, value]) =>
    !PLAYBACK_HEADER_NAMES.has(name) || typeof value !== 'string' || /[\r\n]/.test(value))) return;
  return { url, headers, key: JSON.stringify([url, headers]) };
}

function probePlaylist({ key, url, headers }) {
  if (pendingChecks.has(key)) return pendingChecks.get(key);
  const probe = checkPlaylist(url, Object.fromEntries(headers)).then(result => {
    if (result) {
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

export async function rankStreams(candidates) {
  const entries = candidates.map(candidate => ({
    ...candidate, quality: advertisedQuality(candidate.stream), request: playlistRequest(candidate.stream)
  }));
  const byQuality = [...entries].sort((a, b) => b.quality.height - a.quality.height
    || b.quality.bitrate - a.quality.bitrate);
  const checks = new Map();
  const queue = new Map();
  for (const { request } of byQuality) {
    if (!request || checks.has(request.key) || queue.has(request.key)) continue;
    const cached = playlistHealth.get(request.key);
    if (cached?.expires > Date.now()) {
      checks.set(request.key, cached.result);
      if (cached.result.state === 'dead') continue;
    }
    queue.set(request.key, request);
  }

  const requests = [...queue.values()];
  let started = 0;
  for (let offset = 0; offset < requests.length; offset += PROBE_BATCH_SIZE) {
    const batch = requests.slice(offset, offset + PROBE_BATCH_SIZE);
    const results = await Promise.all(batch.map(async request => {
      if (checks.has(request.key)) return checks.get(request.key);
      if (!pendingChecks.has(request.key)) {
        if (started >= MAX_PROBES) return;
        started++;
      }
      const result = await probePlaylist(request);
      checks.set(request.key, result);
      return result;
    }));
    if (results.some(result => result?.state === 'verified') || started >= MAX_PROBES) break;
  }

  for (const entry of entries) {
    const result = checks.get(entry.request?.key);
    entry.state = result?.state;
    const measured = result?.quality;
    if (measured) {
      entry.quality = { ...entry.quality, adaptive: measured.adaptive, height: measured.height || entry.quality.height,
        ...(measured.bitrate && { bitrate: measured.bitrate, bitrateType: measured.bitrateType }) };
    }
  }

  return entries.filter(entry => entry.state !== 'dead')
    .sort((a, b) => Number(b.state === 'verified') - Number(a.state === 'verified')
      || b.quality.height - a.quality.height
      || Number(b.language === 'english') - Number(a.language === 'english')
      || b.quality.bitrate - a.quality.bitrate)
    .map(({ stream, provider, language, languageLabel, quality, state }) => {
      const { name, title, description, ...playback } = stream;
      const resolutionLabel = quality.height ? `${quality.adaptive ? 'Up to ' : ''}${quality.height}p` : 'Quality unknown';
      const bitrateLabel = quality.bitrate ? `${Number((quality.bitrate / 1e6).toFixed(2))} Mbps ${quality.bitrateType}` : 'Bitrate unknown';
      const details = [...new Set([name, title, description].filter(Boolean)), `Addon: ${provider}`].join('\n');
      const labels = [resolutionLabel, bitrateLabel, languageLabel || (language === 'english' ? 'English' : 'Language unverified')];
      if (state === 'verified') labels.push('⚡ Verified');
      return { ...playback, name: labels.join(' · '), description: details };
    });
}
