// Consented page views to POST /api/hit: { vid, page, ref? }. Never a query string, so order links' tokens stay private.
import { API_BASE } from './env.js';
import { hasConsent, initConsent, visitorId } from './consent.js';

const SLUG = /^[a-z0-9-]{1,80}$/;
const HOST = /^[a-z0-9.-]{1,100}$/;
const PAGES = ['/eras', '/newsletter', '/order', '/policies'];

// The tracked page for a location, as the server's allowlist spells it, or null for anything else.
export function pagePath(pathname, hash) {
  const path = pathname.replace(/\.html$/, '').replace(/^\/index$/, '/');
  const slug = (s, prefix) => (SLUG.test(s) ? prefix + s : null);
  let m;
  if (path === '/') {
    if ((m = /^#p-(.+)$/.exec(hash))) return slug(m[1], '/product/');
    if ((m = /^#era-(.+)$/.exec(hash))) return slug(m[1], '/era/');
    return '/';
  }
  if ((m = /^\/products\/(.+)$/.exec(path))) return slug(m[1], '/product/');
  return PAGES.includes(path) ? path : null;
}

let last = null, refSent = false;

function send() {
  if (!hasConsent()) return; // a Decline after Accept stops tracking at once
  const page = pagePath(location.pathname, location.hash);
  if (!page || page === last) return;
  last = page;
  const body = { vid: visitorId(), page };
  if (!refSent) {
    refSent = true;
    try {
      const host = new URL(document.referrer).hostname.toLowerCase();
      if (host !== location.hostname && HOST.test(host)) body.ref = host;
    } catch { /* no referrer */ }
  }
  const blob = new Blob([JSON.stringify(body)], { type: 'text/plain' }); // text/plain: no CORS preflight
  if (!navigator.sendBeacon?.(API_BASE + '/api/hit', blob)) {
    fetch(API_BASE + '/api/hit', { method: 'POST', body: blob, keepalive: true }).catch(() => {});
  }
}

// The shop opens products and eras with history.replaceState, which fires no event: call onChange after each.
export function wrapHistory(h, onChange) {
  for (const name of ['pushState', 'replaceState']) {
    const original = h[name];
    h[name] = function (...args) {
      const r = original.apply(this, args);
      try { onChange(); } catch { /* analytics must never break the page */ }
      return r;
    };
  }
}

let started = false;
function start() {
  if (!started) {
    started = true;
    addEventListener('hashchange', send);
    wrapHistory(history, send);
  }
  send();
}

export function startAnalytics() {
  try {
    if (navigator.webdriver) return;
    initConsent(start);
    if (hasConsent()) start();
  } catch { /* analytics must never break the page */ }
}
