function b64url(text) { return btoa(unescape(encodeURIComponent(text))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, ''); }
function unb64url(text) { const s = text.replace(/-/g, '+').replace(/_/g, '/'); return decodeURIComponent(escape(atob(s + '='.repeat((4 - s.length % 4) % 4)))); }

// Only include fields used to reconstruct a card. Provider artwork URLs can be long
// and the Worker renders its own posters. Keep the original v1 decoder for saved links.
const fields = {
  n: 'name', d: 'description', c: 'competition', g: 'category', s: 'sport', l: 'sportLabel',
  a: 'teamA', b: 'teamB', x: 'badgeA', y: 'badgeB', f: 'fallbackBadgeA', h: 'fallbackBadgeB',
  t: 'start', z: 'timeLabel', u: 'upcoming'
};

export function makeId(event) {
  const data = { v: 2 };
  data.r = event.sourceIds?.slice(0, 128).map(({ provider, id, viaAio }) => viaAio ? [provider, id, true] : [provider, id]);
  for (const [key, field] of Object.entries(fields)) data[key] = event[field];
  return 'sh_' + b64url(JSON.stringify(data));
}

function expand(data) {
  if (data.v === 1) return data;
  if (data.v !== 2) return null;
  const event = { v: 2 };
  if (data.r != null) {
    if (!Array.isArray(data.r) || data.r.length > 128 || data.r.some(row => !Array.isArray(row) || row.length < 2 || row.length > 3 || (row.length === 3 && typeof row[2] !== 'boolean'))) return null;
    event.sources = data.r.map(([provider, id, viaAio]) => viaAio ? { provider, id, viaAio } : { provider, id });
  }
  for (const [key, field] of Object.entries(fields)) {
    if (data[key] != null) event[field] = data[key];
  }
  return event;
}

export function parseId(id) {
  if (typeof id !== 'string' || !id.startsWith('sh_') || id.length > 65536) return null;
  try {
    const event = expand(JSON.parse(unb64url(id.slice(3))));
    if (!event || (event.start != null && !Number.isFinite(event.start))
        || (event.upcoming != null && typeof event.upcoming !== 'boolean')) return null;
    for (const field of Object.values(fields)) {
      if (field === 'start' || field === 'upcoming' || event[field] == null) continue;
      if (typeof event[field] !== 'string' || event[field].length > 8192) return null;
    }
    if (event.sources != null) {
      if (!Array.isArray(event.sources) || event.sources.length > 128) return null;
      for (const source of event.sources) {
        if (typeof source?.provider !== 'string' || source.provider.length > 32
            || typeof source.id !== 'string' || !source.id || source.id.length > 16384
            || (source.viaAio != null && typeof source.viaAio !== 'boolean')) return null;
      }
    }
    return event;
  } catch {
    return null;
  }
}
