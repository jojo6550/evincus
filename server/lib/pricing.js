import { MAX_QTY, lineKey, lineStatus, imagesFor, setOf, setPieces, setPrice, linePieces } from '../../data/catalog.js';
import { charges, TAX, PROCESSING_FEE } from '../../data/fees.js';

export const MAX_LINES = 50;
export const MAX_PRODUCTS = 8; // a checkout checks one stock document per product, plus its submission: 9 of @deno/kv's 10
export const COUNTED = new Set(['ok', 'qty-capped']);

export class CartError extends Error {}

const isName = s => typeof s === 'string' && s.length > 0 && s.length <= 100 && !s.includes('|');

// Shape checks only. Catalog problems become line statuses, not errors.
export function parseItems(items) {
  if (!Array.isArray(items) || !items.length || items.length > MAX_LINES) throw new CartError('invalid-cart');
  const seen = new Set();
  return items.map(i => {
    if (!i || typeof i !== 'object') throw new CartError('invalid-cart');
    const { id, color, size, qty } = i;
    if (![id, color, size].every(isName) || !Number.isInteger(qty) || qty < 1) throw new CartError('invalid-cart');
    const key = lineKey(id, color, size);
    if (seen.has(key)) throw new CartError('invalid-cart');
    seen.add(key);
    return { id, color, size, qty, key };
  });
}

// A bag line's product facts: a catalog product, or a set priced from its pieces (with `parts`, its picks).
function item(data, { id, color, size }) {
  const set = setOf(id);
  if (!set) {
    const p = data.products.find(x => x.id === id);
    return { name: p.name, image: imagesFor(p, color)?.[0] ?? null, unitCents: p.priceCents,
      available: p.continueSelling === true ? Infinity : p.available?.[`${color}|${size}`] ?? 0 };
  }
  const parts = setPieces(set, color, size);
  const products = parts.map(pc => data.products.find(x => x.id === pc.id));
  return { name: set.name, image: imagesFor(products[0], parts[0].color)?.[0] ?? null, unitCents: setPrice(set, products).priceCents, parts,
    available: Math.min(...products.map((p, k) => (p.continueSelling === true ? Infinity : p.available?.[`${parts[k].color}|${parts[k].size}`] ?? 0))) };
}

// Prices a bag from the catalog. Client prices are never read.
export function quote(data, now, items) {
  const lines = parseItems(items).map(i => {
    let status = lineStatus(data, now, i);
    if (status === 'ok' && i.qty > MAX_QTY) status = 'qty-capped';
    const qty = Math.min(i.qty, MAX_QTY);
    const base = { key: i.key, id: i.id, color: i.color, size: i.size, qty, status };
    if (status === 'not-released' || status === 'unknown-item') return base;
    const { available, ...facts } = item(data, i);
    const line = { ...base, ...facts, totalCents: facts.unitCents * qty };
    return COUNTED.has(status) && qty > available ? { ...line, status: 'insufficient-stock', available } : line;
  });
  const counted = lines.filter(l => COUNTED.has(l.status));
  const subtotalCents = counted.reduce((n, l) => n + l.totalCents, 0);
  const tooMany = new Set(lines.flatMap(l => linePieces(l).map(pc => pc.id))).size > MAX_PRODUCTS; // one stock document each
  return {
    lines,
    subtotalCents,
    ...charges(subtotalCents),
    tax: TAX,
    fee: PROCESSING_FEE,
    checkoutReady: !tooMany && lines.length > 0 && lines.every(l => COUNTED.has(l.status)),
    ...(tooMany && { problem: 'too-many-products' }),
  };
}

export const statusCounts = lines => lines.reduce((acc, l) => ({ ...acc, [l.status]: (acc[l.status] ?? 0) + 1 }), {});
