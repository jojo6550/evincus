import { createLogger } from './lib/log.js';
import { logSink } from './lib/log-store.js';
import { secureResponse } from './lib/security.js';
import { liveCatalog } from './lib/catalog.js';
import { loadSales } from './lib/sales.js';
import { loadStock } from './lib/stock.js';
import { MEDIA_NAME } from './lib/media.js';
import { applySales, applyStock, publicView } from '../data/catalog.js';
import { robotsTxt, sitemapXml, productHead, productBody, crawlable } from './lib/seo.js';
import { siteStatus } from './lib/http.js';

// The public site: root .html pages, /assets/, /data/ and catalog photos under /media/ (from env.MEDIA). Nothing
// else in the repo (server code, docs, .env, package files) is ever served. Missing pages get 404.html with a real 404 status.
export const ERROR_CODES = [403, 404, 500, 502, 503, 504];

const TYPES = {
  '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8', '.txt': 'text/plain; charset=utf-8', '.xml': 'application/xml; charset=utf-8',
  '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp', '.gif': 'image/gif',
  '.svg': 'image/svg+xml', '.ico': 'image/x-icon', '.mp4': 'video/mp4', '.avif': 'image/avif',
  '.woff2': 'font/woff2', '.woff': 'font/woff', '.ttf': 'font/ttf',
};
const PAGE = /^\/[a-z0-9-]+\.html$/;
// Pages and the modules they load revalidate (ETag, 304) on every load: their URLs are not versioned, so a cached
// module could pair an old file with a newly deployed one and break the page for up to the cache time.
const CODE = new Set(['.html', '.js', '.mjs', '.css', '.json']);
const DIRS = ['/assets/', '/data/'];
const MISSING = new Set(['ENOENT', 'EISDIR', 'EACCES', 'EPERM', 'NotFound', 'IsADirectory', 'PermissionDenied']);

const extension = path => /\.[a-z0-9]+$/i.exec(path)?.[0].toLowerCase() ?? '';
const missing = err => MISSING.has(err?.code) || MISSING.has(err?.name);

// The path is decoded once before this check, so a still-encoded %2e would pass and later be decoded again by a file URL.
function allowed(path) {
  if (!/^[A-Za-z0-9._\/-]+$/.test(path)) return false;
  if (/\.\.|\\|\0|\/\//.test(path) || path.split('/').some(part => part.startsWith('.'))) return false;
  return PAGE.test(path) || DIRS.some(dir => path.startsWith(dir) && !path.endsWith('/'));
}

// Pages linked from the current one are fetched when a visitor hovers or touches the link, so the click is served
// from memory. Prefetch, never prerender: a prerendered page would run its scripts early and show a stale cart.
const SPECULATION_RULES = JSON.stringify({
  prefetch: [{ where: { and: [{ href_matches: '/*' }, { not: { href_matches: ['/api/*', '/products/*', '/newsletter'] } }] }, eagerness: 'moderate' }],
});

// The site's runtime settings. The API is same-origin, so API_BASE is always ''.
const CONFIG_JS = "export const API_BASE = '';\n";

// /products/<id>: the storefront with that product's title, description, social card and Product JSON-LD in the
// <head>, so search engines and link previews see the product. The page's own script opens the product view.
// The product dialog's body is filled too, so the HTML itself names the product.
async function productPage(id, { env, readFile, catalog, now }) {
  const [data, sales, page] = await Promise.all([
    catalog(),
    env.ORDERS ? loadSales(env, createLogger({ route: 'GET product page' })) : [],
    readFile('index.html'),
  ]);
  const view = publicView(applySales(data, sales, now), now);
  const p = view.products.find(x => x.id === id);
  if (!p) return null;
  const era = view.eras.find(e => e.slug === p.era);
  // Function replacements, so a "$" in product text is never read as a replacement pattern.
  return new TextDecoder().decode(page)
    .replace(/<!-- seo -->[\s\S]*?<!-- \/seo -->/, () => productHead(p, era, data.media))
    .replace('<div class="pdp__body" id="pdpBody"></div>', () => productBody(p, era));
}

// `data` replaces the KV catalog (tests). Stock is applied so JSON-LD says OutOfStock exactly when the API says sold out.
async function staticResponse(req, { env = {}, readFile, statFile, data, now = new Date() }) {
  const catalog = async () => data ?? applyStock(await liveCatalog(env), await loadStock(env));
  if (req.method !== 'GET' && req.method !== 'HEAD') return new Response(null, { status: 405, headers: { Allow: 'GET, HEAD' } });
  const send = (body, path, status = 200, cache = CODE.has(extension(path)) ? 'no-cache' : 'public, max-age=600') =>
    new Response(req.method === 'HEAD' ? null : body, {
      status,
      headers: {
        'Content-Type': path === '/speculation-rules.json' ? 'application/speculationrules+json' : TYPES[extension(path)] ?? 'application/octet-stream',
        'Cache-Control': cache, 'X-Content-Type-Options': 'nosniff',
        ...(extension(path) === '.html' && status === 200 && { 'Speculation-Rules': '"/speculation-rules.json"' }),
      },
    });
  const errorPage = async code => send(await readFile(`${code}.html`), `${code}.html`, code, 'no-store');

  try {
    let path, url;
    try { url = new URL(req.url); path = decodeURIComponent(url.pathname); } catch { return await errorPage(404); }
    // Clean URLs: /eras serves eras.html. Old .html links (bookmarks, sent emails, search results) 301 there, query kept.
    const old = /^\/([a-z0-9-]+)\.html$/.exec(path);
    if (old) return new Response(null, { status: 301, headers: { Location: `${old[1] === 'index' ? '/' : `/${old[1]}`}${url.search}`, 'Cache-Control': 'public, max-age=86400' } });
    if (path === '/') path = '/index.html';
    else if (/^\/[a-z0-9-]+$/.test(path)) path += '.html';
    if (path === '/favicon.ico') path = '/assets/img/favicon.ico';
    // Staff stock the shop while the public site is closed, so the inventory page ignores STATUS.
    const staffPage = path === '/inventory.html';
    // Assets stay up for the 503 page itself, /data/ for the inventory app's modules (public when live anyway), media for
    // sent emails; newsletter.html so unsubscribe links keep working.
    const status = siteStatus(req, env);
    if (status !== 'live' && !staffPage && !DIRS.some(dir => path.startsWith(dir)) && !path.startsWith('/media/') && path !== '/newsletter.html' && path !== '/order.html') {
      const page = status === 'stocking' ? 'restocking.html' : '503.html';
      return send(await readFile(page), page, 503, 'no-store');
    }
    if (path.toLowerCase() === '/assets/js/config.js') return send(CONFIG_JS, '/assets/js/config.js', 200, 'no-cache');
    if (path === '/robots.txt') return send(robotsTxt(crawlable(req.headers.get('host'))), path, 200, 'public, max-age=3600');
    // The sitemap lists every released product, sold out or not, so it skips the stock read.
    if (path === '/sitemap.xml') return send(sitemapXml(data ?? await liveCatalog(env), now), path, 200, 'public, max-age=3600');
    if (path === '/speculation-rules.json') return send(SPECULATION_RULES, path, 200, 'public, max-age=3600');
    const product = /^\/products\/([a-z0-9-]+)$/.exec(path);
    if (product) {
      const html = await productPage(product[1], { env, readFile, catalog, now });
      return html ? send(html, '/index.html') : await errorPage(404);
    }
    // Content-named, so a name never changes meaning. The name check runs before anything touches the disk.
    const media = /^\/media\/([^/]+)$/.exec(path);
    if (media) {
      const bytes = MEDIA_NAME.test(media[1]) ? await env.MEDIA?.read(media[1]) : null;
      return bytes ? send(bytes, path, 200, 'public, max-age=31536000, immutable') : await errorPage(404);
    }
    const forced = /^\/__error\/(\d{3})$/.exec(path);
    if (forced && env.ENVIRONMENT === 'development' && ERROR_CODES.includes(Number(forced[1]))) return await errorPage(Number(forced[1]));
    if (allowed(path)) {
      try {
        const file = path.slice(1);
        const info = await statFile?.(file);
        const noneMatch = req.headers.get('if-none-match');
        const unchanged = info && (noneMatch
          ? noneMatch.split(',').some(tag => tag.trim() === '*' || tag.trim().replace(/^W\//, '') === info.etag.replace(/^W\//, ''))
          : req.headers.get('if-modified-since') && Date.parse(req.headers.get('if-modified-since')) >= Date.parse(info.modified));
        // Responsive photos are named by content hash. Fonts get a new filename whenever one is replaced.
        const cache = /^\/assets\/img\/responsive\/[a-f0-9]{16}-\d+\.webp$/.test(path) ? 'public, max-age=31536000, immutable'
          : path.startsWith('/assets/fonts/') ? 'public, max-age=2592000' : undefined;
        const res = send(unchanged || (info && req.method === 'HEAD') ? null : await readFile(file, info), path, unchanged ? 304 : 200, cache);
        if (info) {
          res.headers.set('ETag', info.etag);
          res.headers.set('Last-Modified', info.modified);
          if (!unchanged) res.headers.set('Content-Length', String(info.size));
        }
        return res;
      }
      catch (err) { if (!missing(err)) throw err; }
    }
    return await errorPage(404);
  } catch (err) {
    createLogger({ route: `${req.method} static` }, { sink: logSink(env, p => { void p; }) }).error('static.failed', { message: String(err?.message ?? err) });
    try { return await errorPage(500); } catch { return new Response('Server error', { status: 500 }); }
  }
}

export async function serveStatic(req, options) {
  return secureResponse(await staticResponse(req, options), options.env);
}
