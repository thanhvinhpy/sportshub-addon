import { OPTIONAL_SPORT_IDS } from './event-matching.js';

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
  motorsport: 'motorsport', rugby: 'rugby', other: 'other',
  snooker: 'snooker', darts: 'darts', cricket: 'cricket', bowling: 'bowling',
  volleyball: 'volleyball', lacrosse: 'lacrosse', golf: 'golf', cycling: 'cycling', boxing: 'boxing'
};
function penguPlaySport(id) {
  const slug = /(?:^|\.)pp-live-([a-z_]+)$/.exec(id)?.[1];
  return slug && Object.hasOwn(PENGUPLAY_SPORTS, slug) ? PENGUPLAY_SPORTS[slug] : undefined;
}
function nuvioCatalogSport(id) {
  const slug = /(?:^|\.)nuvio_sports_([a-z]+)$/.exec(id)?.[1];
  return slug === 'mma' || OPTIONAL_SPORT_IDS.has(slug) ? slug : undefined;
}
const AIO_PROVIDERS = [
  ...PROVIDERS,
  { key: 'PP', catalog: 'pp-live-now', type: 'tv' },
  { key: 'STREMVERSE', catalog: 'stremverse_live_events', type: 'tv' },
  { key: 'NEBULA', catalog: 'streamed-events-live-now', type: 'sports' }
];
async function fetchJson(url, timeout = 9000, cf, fetchUpstream = fetch) {
  if (!url) throw new Error('Provider URL not configured');
  const controller = new AbortController(); const timer = setTimeout(() => controller.abort(), timeout);
  try {
    const res = await fetchUpstream(url, { signal: controller.signal, headers: { accept: 'application/json' }, cf });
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

export { PROVIDER_LABELS, AIO_PROVIDERS, fetchJson, appendPath, PROVIDERS, CNC_SD_CATALOG, penguPlaySport, nuvioCatalogSport };
