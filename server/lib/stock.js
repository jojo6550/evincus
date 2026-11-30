import { HttpError } from './http.js';
import { linePieces } from '../../data/catalog.js';
import { isOpId, readOpEntry, opPut } from './ops.js';

// Stock is one document per product, `stock:<productId>` → { '<colour>|<size>': { onHand, committed } }, so a
// checkout or stock save checks one key per product, within @deno/kv's 10 checks per commit. No metadata: a
// document can outgrow its 1 KiB. It lists exactly the product's variants (product saves keep it so), which makes it
// the authority on which variants exist: a write against a variant it lacks was planned from an older catalog.
export const stockKey = productId => 'stock:' + productId;

// Value for a commit put, from the document as an object or a Map.
export const stockDoc = doc => JSON.stringify(doc instanceof Map ? Object.fromEntries(doc) : doc);

// One stock movement. `opId` and `i` make a retried write land on the same key; `i` is padded so one write's records sort.
export const adjKey = (productId, iso, opId, i) => `adj:${productId}:${iso}:${opId}:${String(i).padStart(3, '0')}`;

// Commits each order line against its product's stock document, as read into `entries` (productId → getEntry
// result; a set line moves each piece's). Pure: one check and one put per product, plus an unguarded adj: put per
// piece. A shortage names the order line.
export function checkoutStock(entries, lines, products, { orderId, now }) {
  const docs = new Map([...entries].map(([id, e]) => [id, JSON.parse(e.value ?? '{}')]));
  const at = now.toISOString();
  const short = [];
  const adjs = lines.flatMap(l => linePieces(l).map(pc => [l, pc])).map(([l, pc], i) => {
    const doc = docs.get(pc.id);
    const variant = `${pc.color}|${pc.size}`;
    if (!Object.hasOwn(doc, variant)) { short.push({ key: l.key, status: 'unknown-item' }); return null; } // renamed or removed since the quote
    const { onHand = 0, committed = 0 } = doc[variant];
    // Clamped: an earlier continueSelling oversell is never shown to shoppers.
    if (products.find(p => p.id === pc.id)?.continueSelling !== true && pc.qty > onHand - committed) short.push({ key: l.key, available: Math.max(0, onHand - committed) });
    doc[variant] = { ...doc[variant], onHand, committed: committed + pc.qty };
    return { key: adjKey(pc.id, at, orderId, i), value: JSON.stringify({ key: pc.key, onHand: 0, committed: pc.qty, reason: 'order', note: '', by: null, at, orderId }) };
  });
  if (short.length) return { short };
  return {
    checks: [...entries].map(([id, e]) => ({ key: stockKey(id), version: e.version })),
    puts: [...[...docs].map(([id, doc]) => ({ key: stockKey(id), value: stockDoc(doc) })), ...adjs],
  };
}

export const REASONS = ['received', 'correction', 'damaged', 'returned', 'other'];

const bad = () => new HttpError('invalid-stock', 400);

// Adds or removes units from one product's On hand. Deltas never touch Committed; removing may not dip below it.
// `products` is the current catalog, for key validation. A stored op: result is returned as-is (the first one wins). -> { result, replayed }.
export async function adjustStock(env, { opId, productId, changes, reason, note = '', by, now, products }) {
  if (!isOpId(opId)) throw bad();
  const key = stockKey(productId);
  // The op is looked up before the payload is validated, so a retry replays even if the catalog has changed.
  for (let round = 0; round < 5; round++) {
    const op = await readOpEntry(env, opId, 'stock');
    if (op.result) return { result: op.result, replayed: true };
    const product = products.find(p => p.id === productId);
    if (!product) throw new HttpError('unknown-product', 404);
    const known = new Set(product.colors.flatMap(c => product.sizes.map(s => `${productId}|${c.name}|${s}`)));
    if (!REASONS.includes(reason) || typeof note !== 'string' || note.length > 200
      || !Array.isArray(changes) || !changes.length || changes.length > 200
      || !changes.every(ch => known.has(ch?.key) && Number.isSafeInteger(ch.delta) && ch.delta !== 0 && Math.abs(ch.delta) <= 100000)) throw bad();
    const at = now.toISOString();
    const { value, version } = await env.ORDERS.getEntry(key);
    const doc = JSON.parse(value ?? '{}');
    if (changes.some(ch => !Object.hasOwn(doc, ch.key.slice(productId.length + 1)))) throw new HttpError('product-changed', 409);
    const stock = {};
    for (const { key: k, delta } of changes) {
      const variant = k.slice(productId.length + 1);
      const { onHand = 0, committed = 0 } = doc[variant] ?? {};
      if (delta < 0 && (onHand + delta < 0 || onHand + delta < committed)) throw new HttpError('stock-below-committed', 409, { key: k });
      doc[variant] = { ...doc[variant], onHand: onHand + delta, committed };
      stock[k] = { onHand: onHand + delta, committed };
    }
    const result = { stock };
    const ok = await env.ORDERS.commit({
      checks: [{ key, version }, op.check],
      puts: [
        { key, value: stockDoc(doc) },
        ...changes.map((ch, i) => ({ key: adjKey(productId, at, opId, i), value: JSON.stringify({ key: ch.key, onHand: ch.delta, committed: 0, reason, note, by, at }) })),
        opPut(opId, 'stock', result),
      ],
    });
    if (ok) return { result, replayed: false };
  }
  throw new HttpError('stock-busy', 409);
}

// Pages through every key under a prefix.
export async function listAll(kv, prefix, opts) {
  const keys = [];
  let cursor;
  for (;;) {
    const page = await kv.list({ ...opts, prefix, cursor });
    keys.push(...page.keys);
    if (page.list_complete) return keys;
    cursor = page.cursor;
  }
}

export async function loadStock(env) {
  // One list read, not a get per product: this runs on every catalog, quote and product-page request.
  const out = new Map();
  for (const { name, value } of await listAll(env.ORDERS, 'stock:', { values: true })) {
    for (const [variant, s] of Object.entries(JSON.parse(value))) out.set(`${name.slice('stock:'.length)}|${variant}`, { onHand: s.onHand ?? 0, committed: s.committed ?? 0 });
  }
  return out;
}
