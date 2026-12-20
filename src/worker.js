import { initWasm, Resvg } from '@resvg/resvg-wasm';
import wasm from '@resvg/resvg-wasm/index_bg.wasm';
import font from '../assets/AtkinsonHyperlegibleNext.ttf';
import addon, { parseId } from './index.js';

let init;

export default {
  async fetch(request, env, context, { publicBase } = {}) {
    const url = new URL(request.url);
    const png = /^\/artwork\/(?:(wide|background)\/)?(sh_[\w-]+)\.png$/.exec(url.pathname);
    if (request.method !== 'GET' || !png) {
      return addon.fetch(request, env, {
        artworkExtension: 'png', metadataCache: globalThis.caches?.default, publicBase,
        waitUntil: context?.waitUntil.bind(context)
      });
    }

    const cache = globalThis.caches?.default;
    const event = !publicBase && cache && context?.waitUntil ? parseId(png[2]) : null;
    let cacheKey;
    if (event && typeof event === 'object') {
      const { sport, category, competition, name, teamA, teamB, badgeA, badgeB, fallbackBadgeA, fallbackBadgeB } = event;
      // Only artwork inputs affect the PNG. Provider lists can change without changing the card.
      const key = JSON.stringify([
        png[1], sport, category, competition, name, teamA, teamB, badgeA, badgeB,
        fallbackBadgeA, fallbackBadgeB, Boolean(event.upcoming), event.upcoming ? event.timeLabel : null
      ]);
      const hash = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(key));
      const fingerprint = Array.from(new Uint8Array(hash), byte => byte.toString(16).padStart(2, '0')).join('');
      cacheKey = new URL((png[1] === 'background' ? '/_artwork-cache/background-v2/' : '/_artwork-cache/png-v1/') + fingerprint, url.origin).href;
      const hit = await cache.match(cacheKey).catch(() => undefined);
      if (hit) {
        const headers = new Headers(hit.headers);
        headers.set('x-sporthub-artwork-cache', 'HIT');
        return new Response(hit.body, { headers });
      }
    }

    url.pathname = url.pathname.replace(/\.png$/, '.svg');
    const artwork = await addon.fetch(new Request(url), env);
    if (!artwork.ok) return artwork;

    init ??= initWasm(wasm);
    await init;
    const svg = await artwork.text();
    const renderer = new Resvg(svg.replace('Arial, sans-serif', 'Atkinson Hyperlegible Next'), {
      font: {
        fontBuffers: [new Uint8Array(font)],
        loadSystemFonts: false,
        defaultFontFamily: 'Atkinson Hyperlegible Next'
      }
    });
    const rendered = renderer.render();
    try {
      const response = new Response(rendered.asPng().slice(), {
        headers: {
          'content-type': 'image/png',
          'cache-control': artwork.headers.get('cache-control')
        }
      });
      if (cacheKey) {
        context.waitUntil(cache.put(cacheKey, response.clone()).catch(() => {}));
        response.headers.set('x-sporthub-artwork-cache', 'MISS');
      }
      return response;
    } finally {
      rendered.free();
      renderer.free();
    }
  }
};
