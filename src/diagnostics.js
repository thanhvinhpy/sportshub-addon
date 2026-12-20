import { arr } from './event-matching.js';
import { PROVIDER_LABELS, PROVIDERS, AIO_PROVIDERS } from './providers.js';
import { providerCatalog, aioCatalogs, aioManifest, catalogForProvider } from './provider-discovery.js';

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

export { providerDiagnostics };
