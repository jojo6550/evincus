import { imagesFor } from '../../data/catalog.js';
import { loadCatalog, products, eras, eraName, isLive, OFFLINE_NOTE } from './store.js';
import * as cart from './cart.js';
import { refreshQuote } from './quote.js';
import { initBag, openBag } from './bag.js';
import { initProductView, openProduct } from './product-view.js';
import { initSale, priceHtml, saleTag } from './sale.js';
import { initCurrency, onCurrencyChange, currentCurrency } from './currency.js';
import { initSignup } from './signup.js';
import { initReel } from './reel.js';
import { imageAttrs, initImageFade } from './images.js';
import { startAnalytics } from './analytics.js';
const esc = t => String(t).replace(/[&<>"]/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;'}[c]));
const TAGS = { 'disaster-zone-tee': ['New', true], 'made-for-chaos-tee': ['Distressed'], 'catastrophe-zip-hoodie': ['New', true], 'flaming-eye-tee': ['Core'] };
initImageFade();
initReel();
await loadCatalog();
initSale();
const currencyReady = initCurrency(document.getElementById('currency'), document.getElementById('fxCredit'));
const PRODUCTS = products();
const grid = document.getElementById('grid');
document.getElementById('total').textContent = PRODUCTS.length;
document.getElementById('pieces').textContent = PRODUCTS.length;
grid.innerHTML = PRODUCTS.map(p => {
  const imgs = imagesFor(p, p.colors[0]?.name) || []; // a set has no colours of its own: its pieces' photos
  const [front, back] = imgs;
  const tag = !p.buyable && isLive() ? [p.soldOut ? 'Sold out' : 'Ended'] : p.sale ? [saleTag(p), true] : TAGS[p.id];
  const colors = p.parts ? `${p.parts.length}-piece set` : p.colors.length > 1 ? p.colors.length + ' colors' : p.colors[0].name;
  return `<a class="card" href="/products/${esc(p.id)}" data-product="${esc(p.id)}" data-era="${esc(p.era)}">
    <div class="card__img">
      ${tag ? `<span class="tag ${tag[1] ? 'tag--hot ' : ''}mono">${esc(tag[0])}</span>` : ''}
      <img ${imageAttrs(front)} alt="${esc(p.name)}" loading="lazy">
      ${back ? `<img class="alt" ${imageAttrs(back)} alt="" loading="lazy">` : ''}
    </div>
    <div class="card__meta"><h3>${esc(p.name)}</h3><span class="price" data-price="${esc(p.id)}">${priceHtml(p)}</span><span class="mono">${esc(eraName(p.era))} · ${esc(colors)}<span data-base> · JMD</span></span></div>
  </a>`;
}).join('');
if (!isLive()) grid.innerHTML = OFFLINE_NOTE;
grid.removeAttribute('aria-busy');
const reprice = () => {
  for (const el of grid.querySelectorAll('[data-price]')) el.innerHTML = priceHtml(PRODUCTS.find(p => p.id === el.dataset.price));
  for (const el of grid.querySelectorAll('[data-base]')) el.hidden = currentCurrency() !== 'JMD';
};
onCurrencyChange(reprice);
currencyReady.then(reprice);
grid.addEventListener('click', e => {
  const c = e.target.closest('[data-product]'); if (!c) return;
  e.preventDefault();
  openProduct(c.dataset.product);
});

// Era filter: hides and shows the cells already in the grid.
const ERAS = eras();
const filterEl = document.getElementById('eraFilter');
const introEl = document.getElementById('eraIntro');
const released = ERAS.filter(e => e.status !== 'upcoming');
const inEra = slug => PRODUCTS.filter(p => p.era === slug).length;
filterEl.innerHTML = [['', 'All', PRODUCTS.length], ...released.map(e => [e.slug, e.name, inEra(e.slug)])]
  .map(([slug, name, n]) => `<button type="button" class="era-btn mono" data-era="${esc(slug)}" aria-pressed="false">${esc(name)} <span>${n}</span></button>`).join('');
document.getElementById('teasers').innerHTML = ERAS.filter(e => e.status === 'upcoming').map(e => {
  const when = new Date(e.dropsAt).toLocaleString(undefined, { dateStyle: 'long', timeStyle: 'short' });
  return `<article class="teaser">
    ${e.hero ? `<img ${imageAttrs(e.hero)} alt="${esc(e.name)} collection preview" loading="lazy">` : ''}
    <div class="teaser__copy">
      <span class="mono u-hazard">Coming soon</span>
      <h3>${esc(e.name)}</h3>
      ${e.tagline ? `<p>${esc(e.tagline)}</p>` : ''}
      <p class="mono u-smoke">Drops ${esc(when)}. <a href="#signup">Get the drop email</a> or follow <a href="https://www.instagram.com/evincus.sw/" target="_blank" rel="noopener">@evincus.sw</a> to catch it first.</p>
    </div>
  </article>`;
}).join('');
function setEra(slug, { scroll = false, push = true } = {}) {
  const era = released.find(e => e.slug === slug);
  const active = era ? era.slug : '';
  filterEl.querySelectorAll('.era-btn').forEach(b => b.setAttribute('aria-pressed', String(b.dataset.era === active)));
  grid.querySelectorAll('.card').forEach(c => { c.hidden = !!active && c.dataset.era !== active; });
  introEl.innerHTML = era ? `<h3>${esc(era.name)}</h3>${era.tagline ? `<p class="era-intro__tag">${esc(era.tagline)}</p>` : ''}${era.story ? `<p>${esc(era.story)}</p>` : ''}${era.status === 'archived' ? `<p class="era-intro__ended mono">This collection has ended. Its pieces stay here to look at, but they can't be bought.</p>` : ''}` : '';
  if (push) history.replaceState(null, '', active ? `#era-${active}` : '#shop');
  if (scroll) document.getElementById('shop').scrollIntoView();
}
filterEl.addEventListener('click', e => { const b = e.target.closest('.era-btn'); if (b) setEra(b.dataset.era); });
const count = document.getElementById('count');
const showCount = () => { count.textContent = cart.count(); };
showCount();
cart.onChange(showCount);
initProductView();
initBag();
refreshQuote();
const fromHash = () => {
  const m = /^\/products\/([a-z0-9-]+)$/.exec(location.pathname) ?? /^#p-(.+)$/.exec(location.hash); if (m) { openProduct(m[1]); return; }
  const e = /^#era-(.+)$/.exec(location.hash); if (e) setEra(e[1], { scroll: true, push: false });
};
fromHash();
window.addEventListener('hashchange', fromHash);
// order.html's "Back to cart" after a payment that didn't go through.
if (location.hash === '#cart') { history.replaceState(null, '', location.pathname); openBag(); }
// The cart reminder email's link carries its cart ([[id, colour, size, qty]]), so it reopens on any device.
const shared = new URLSearchParams(location.search).get('bag');
if (shared) {
  try {
    for (const [id, color, size, qty] of JSON.parse(shared)) {
      if (typeof id === 'string' && typeof color === 'string' && typeof size === 'string' && !cart.rawItems().some(i => i.key === `${id}|${color}|${size}`)) cart.add(id, color, size, qty);
    }
  } catch { /* a mangled link restores nothing */ }
  history.replaceState(null, '', '/');
  openBag();
}
initSignup();
startAnalytics();
