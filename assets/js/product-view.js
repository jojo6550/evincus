// Product view: a native <dialog> opened from the grid, a /products/<id> URL or an old #p-<id> link.
import { imagesFor, PICK_SEP } from '../../data/catalog.js';
import { findProduct, eraName, isLive, site } from './store.js';
import * as cart from './cart.js';
import { openBag } from './bag.js';
import { priceHtml } from './sale.js';
import { productPrice, currentCurrency, onCurrencyChange } from './currency.js';
import { imageAttrs, updateImage } from './images.js';

const esc = t => String(t).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

let dialog, body;
let p = null;
// One { part, color, size } per piece: the product itself, or each piece of a set.
let picks = [];
const HOME_TITLE = 'Evincus Streetwear | Heavyweight Tees, Hoodies & Track Sets';

const taken = (k, s) => picks[k].part.soldOutVariants.includes(`${picks[k].color}|${s}`);

function buttonState() {
  if (!isLive()) return { text: 'Checking availability', disabled: true };
  if (!p.buyable) return { text: p.soldOut ? 'Sold out' : 'No longer sold', disabled: true };
  if (picks.some(x => !x.size)) return { text: picks.length > 1 ? 'Select every size' : 'Select a size', disabled: true };
  if (picks.some((x, k) => taken(k, x.size))) return { text: 'Sold out in this size', disabled: true };
  return { text: `Add to cart, ${productPrice(p, 'priceCents')}`, disabled: false };
}

function dot(c) {
  const ring = c.ring ? `<circle cx="10" cy="10" r="4" fill="${esc(c.ring)}"/>` : '';
  return `<svg viewBox="0 0 20 20" aria-hidden="true"><circle cx="10" cy="10" r="9" fill="${esc(c.hex)}"/>${ring}</svg>`;
}

// A set shows its own photos, then each piece in its chosen colour.
const galleryImages = () => (p.parts ? [...new Set([...(p.images ?? []), ...picks.flatMap(x => imagesFor(x.part, x.color) ?? [])])] : imagesFor(p, picks[0].color) ?? []);

function galleryHtml() {
  const imgs = galleryImages();
  const thumbs = imgs.length > 1 ? `
    <div class="pdp__thumbs">
      ${imgs.map((src, i) => `
        <button type="button" class="pdp__thumb" data-src="${esc(src)}" aria-label="Show image ${i + 1} of ${imgs.length}"${i === 0 ? ' aria-current="true"' : ''}>
          <img ${imageAttrs(src, '80px')} alt="" loading="lazy">
        </button>`).join('')}
    </div>` : '';
  return `
    <div class="pdp__main">
      <i class="crop tl"></i><i class="crop br"></i>
      ${imgs[0] ? `<img id="pdpMain" ${imageAttrs(imgs[0], '(max-width: 760px) 92vw, 50vw')} alt="${esc(`${p.name} in ${picks.map(x => x.color).join(' and ')}`)}">` : ''}
    </div>
    ${thumbs}`;
}

// Colour and size for piece `k`; a set titles each with the piece's name.
const optionsHtml = (x, k) => `
      ${p.parts ? `<h3 class="pdp__piece mono">${esc(x.part.name)}</h3>` : ''}
      <fieldset class="pdp__opt">
        <legend class="mono">Colour <span class="pdp__chosen" data-color="${k}">${esc(x.color)}</span></legend>
        <div class="swatches">
          ${x.part.colors.map(c => `
            <label class="swatch" title="${esc(c.name)}">
              <input type="radio" name="pdp-color-${k}" value="${esc(c.name)}"${c.name === x.color ? ' checked' : ''}>
              ${dot(c)}
              <span class="sr-only">${esc(c.name)}</span>
            </label>`).join('')}
        </div>
      </fieldset>

      <fieldset class="pdp__opt">
        <legend class="mono">Size <span class="pdp__chosen" data-size="${k}">${esc(x.size)}</span></legend>
        <div class="sizes">
          ${x.part.sizes.map(s => `
            <label class="size" data-piece="${k}">
              <input type="radio" name="pdp-size-${k}" value="${esc(s)}"${s === x.size ? ' checked' : ''}>
              <span>${esc(s)}</span>
            </label>`).join('')}
        </div>
      </fieldset>`;

function render() {
  const careNote = site().careNote;
  body.innerHTML = `
    <div class="pdp__gallery" id="pdpGallery">${galleryHtml()}</div>
    <div class="pdp__info">
      <a class="mono u-hazard pdp__era" href="#era-${esc(p.era)}">${esc(eraName(p.era))} collection</a>
      <h2 id="pdpName">${esc(p.name)}</h2>
      <p class="pdp__price"><span>${priceHtml(p)}</span>${currentCurrency() === 'JMD' ? ' <span class="mono u-smoke">JMD</span>' : ''}</p>
      ${p.sale ? `<p class="pdp__sale mono">−${p.sale.percent}% off until ${esc(new Date(p.sale.endsAt).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' }))}</p>` : ''}

${picks.map(optionsHtml).join('')}

      <button type="button" class="btn btn--solid pdp__add" id="pdpAdd"></button>

      <dl class="pdp__facts">
        ${p.fabric ? `<div><dt class="mono">Fabric</dt><dd>${esc(p.fabric)}</dd></div>` : ''}
        ${careNote ? `<div><dt class="mono">Care</dt><dd>${esc(careNote)}</dd></div>` : ''}
      </dl>
    </div>`;
  sync();
}

// Updates the parts that depend on the choices without re-rendering (keeps keyboard focus in place).
function sync() {
  const state = buttonState();
  const add = body.querySelector('#pdpAdd');
  add.textContent = state.text;
  add.disabled = state.disabled;
  picks.forEach((x, k) => {
    body.querySelector(`[data-color="${k}"]`).textContent = x.color;
    body.querySelector(`[data-size="${k}"]`).textContent = x.size;
  });
  body.querySelectorAll('.size').forEach(l => l.classList.toggle('is-out', taken(Number(l.dataset.piece), l.querySelector('input').value)));
}

function onChange(e) {
  const [, kind, k] = /^pdp-(color|size)-(\d+)$/.exec(e.target.name) ?? [];
  if (!kind) return;
  if (kind === 'color') {
    const before = galleryImages().join();
    picks[k].color = e.target.value;
    if (galleryImages().join() !== before) body.querySelector('#pdpGallery').innerHTML = galleryHtml();
  } else picks[k].size = e.target.value;
  sync();
}

function onClick(e) {
  const era = e.target.closest('.pdp__era');
  if (era) {
    e.preventDefault();
    const hash = era.getAttribute('href');
    dialog.close();
    history.replaceState(null, '', '/');
    location.hash = hash;
    return;
  }
  const thumb = e.target.closest('.pdp__thumb');
  if (thumb) {
    updateImage(body.querySelector('#pdpMain'), thumb.dataset.src, '(max-width: 760px) 92vw, 50vw');
    body.querySelectorAll('.pdp__thumb').forEach(t => t.removeAttribute('aria-current'));
    thumb.setAttribute('aria-current', 'true');
    return;
  }
  if (e.target.closest('#pdpAdd') && !buttonState().disabled) {
    cart.add(p.id, picks.map(x => x.color).join(PICK_SEP), picks.map(x => x.size).join(PICK_SEP));
    dialog.close();
    openBag();
  }
}

export function openProduct(id) {
  const found = findProduct(id);
  if (!found) {
    history.replaceState(null, '', '/#shop');
    return;
  }
  p = found;
  picks = (p.parts ?? [p]).map(part => ({ part, color: part.colors[0].name, size: part.sizes.length === 1 ? part.sizes[0] : '' }));
  render();
  history.replaceState(null, '', `/products/${p.id}`);
  document.title = `${p.name} | Evincus Streetwear`;
  if (!dialog.open) dialog.showModal();
  body.scrollTop = 0;
}

export function initProductView() {
  dialog = document.getElementById('pdp');
  body = document.getElementById('pdpBody');
  body.addEventListener('change', onChange);
  body.addEventListener('click', onClick);
  document.getElementById('pdpClose').addEventListener('click', () => dialog.close());
  onCurrencyChange(() => { if (dialog.open && p) render(); });
  dialog.addEventListener('click', e => {
    if (e.target !== dialog) return;
    const r = dialog.getBoundingClientRect();
    if (e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom) dialog.close();
  });
  dialog.addEventListener('close', () => {
    document.title = HOME_TITLE;
    if (location.pathname.startsWith('/products/') || location.hash.startsWith('#p-')) history.replaceState(null, '', '/#shop');
  });
}
