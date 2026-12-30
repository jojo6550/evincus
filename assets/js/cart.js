import { imagesFor, PICK_SEP } from '../../data/catalog.js';
import { findProduct } from './store.js';

const KEY = 'evincus_bag';
const listeners = new Set();

function read() {
  try { const stored = JSON.parse(localStorage.getItem(KEY)); return Array.isArray(stored) ? stored.filter(i => i && typeof i === 'object') : []; }
  catch { return []; }
}

let items = read();

function save() {
  try { localStorage.setItem(KEY, JSON.stringify(items)); } catch { /* storage blocked — bag lives for this tab only */ }
  listeners.forEach(fn => fn(items));
}

const lineId = (id, color, size) => `${id}|${color}|${size}`;
const fitsOne = (p, color, size) => p.sizes.includes(size) && p.colors.some(c => c.name === color);
// A set's line picks a colour and size for each piece (see setPieces).
const fits = (p, i) => {
  if (!p.parts) return fitsOne(p, i.color, i.size);
  const colors = i.color.split(PICK_SEP), sizes = i.size.split(PICK_SEP);
  return colors.length === p.parts.length && sizes.length === p.parts.length && p.parts.every((part, k) => fitsOne(part, colors[k], sizes[k]));
};

// Resolve stored lines against the catalog so prices can't drift from localStorage edits.
export function lines() {
  return items
    .map(i => {
      const p = findProduct(i.id);
      if (!p || !fits(p, i)) return null;
      if (!Number.isInteger(i.qty) || i.qty < 1 || i.key !== lineId(i.id, i.color, i.size)) return null;
      return { ...i, name: p.name, priceCents: p.priceCents, image: imagesFor(p, p.parts ? undefined : i.color)?.[0], totalCents: p.priceCents * i.qty };
    })
    .filter(Boolean);
}

export function count()    { return rawItems().reduce((n, l) => n + l.qty, 0); }

// Every stored line, valid or not, so the server can say what's wrong with each one.
export function rawItems() {
  return items
    .filter(i => typeof i.id === 'string' && typeof i.color === 'string' && typeof i.size === 'string' && Number.isInteger(i.qty) && i.qty >= 1)
    .map(({ key, id, color, size, qty }) => ({ key, id, color, size, qty }));
}
export function subtotal() { return lines().reduce((n, l) => n + l.totalCents, 0); }

export function add(id, color, size, qty = 1) {
  if (!Number.isInteger(qty) || qty < 1) return;
  qty = Math.min(qty, 10);
  const key = lineId(id, color, size);
  const hit = items.find(i => i.key === key);
  if (hit) hit.qty = Math.min(hit.qty + qty, 10);
  else items.push({ key, id, color, size, qty });
  save();
}

export function setQty(key, qty) {
  if (!Number.isInteger(qty)) return;
  const hit = items.find(i => i.key === key);
  if (!hit) return;
  if (qty < 1) items = items.filter(i => i.key !== key);
  else hit.qty = Math.min(qty, 10);
  save();
}

export function remove(key) { items = items.filter(i => i.key !== key); save(); }
export function removeMany(keys) { const drop = new Set(keys); items = items.filter(i => !drop.has(i.key)); save(); }
export function clear()     { items = []; save(); }
export function consume(ordered) {
  for (const line of ordered) {
    const key = lineId(line.id, line.color, line.size);
    const hit = items.find(i => i.key === key);
    if (hit) hit.qty -= line.qty;
  }
  items = items.filter(i => i.qty > 0);
  save();
}
export function onChange(fn) { listeners.add(fn); }

// Another tab (order.html after paying) changed the cart, or the browser brought this page back from its cache: take the
// stored cart, or the next save here would put paid items back.
function reload() {
  try { if (localStorage.getItem(KEY) === null) return; } catch { return; }
  items = read();
  listeners.forEach(fn => fn(items));
}
globalThis.addEventListener?.('storage', e => { if (e.key === KEY) reload(); });
globalThis.addEventListener?.('pageshow', e => { if (e.persisted) reload(); });
