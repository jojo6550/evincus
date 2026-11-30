import test from 'node:test';
import assert from 'node:assert/strict';
import { call, makeEnv, putStock, stockOf } from './helpers/fake-env.mjs';
import { WIPAY } from './helpers/pay.mjs';
import { applyStock, publicView, lineStatus } from '../data/catalog.js';
import { charges } from '../data/fees.js';
import { applyAction } from '../server/lib/order-flow.js';
import { NOW } from './helpers/fixture.mjs';

// The real Catastrophe Set pieces, in a small catalog of their own.
const piece = (id, priceCents) => ({ id, era: 'catastrophe', name: id, category: 'x', priceCents, fabric: 'Fleece', costCents: 300000,
  sizes: ['M', 'L'], colors: [{ name: 'Black', hex: '#151515' }, { name: 'Brown', hex: '#4A3528' }], images: [`https://img.test/${id}.png`],
  skus: { 'Black|M': `${id}-BLK-M`, 'Black|L': `${id}-BLK-L`, 'Brown|M': `${id}-BRN-M`, 'Brown|L': `${id}-BRN-L` } });
const CATALOG = {
  eras: [{ slug: 'catastrophe', name: 'Catastrophe', tagline: '', story: '', hero: 'https://img.test/h.png', dropsAt: null, endsAt: null }],
  products: [piece('catastrophe-zip-hoodie', 1000000), piece('catastrophe-sweatpants', 1000000)],
};
const HOOD = 'catastrophe-zip-hoodie|Black|M', PANTS = 'catastrophe-sweatpants|Brown|L';
const stockMap = (hood = 10) => new Map(CATALOG.products.flatMap(p => p.colors.flatMap(c => p.sizes.map(s => [`${p.id}|${c.name}|${s}`, { onHand: `${p.id}|${c.name}|${s}` === HOOD ? hood : 10, committed: 0 }]))));
const SET = { id: 'catastrophe-set', color: 'Black + Brown', size: 'M + L' };

test('a set lists at its price with the pieces apart as the was-price, and checks each pick', () => {
  const data = applyStock(CATALOG, stockMap());
  const set = publicView(data, NOW).products.find(p => p.id === 'catastrophe-set');
  assert.deepEqual([set.priceCents, set.compareAtCents, set.buyable, set.parts.length], [1800000, 2000000, true, 2]);
  assert.equal(lineStatus(data, NOW, SET), 'ok');
  assert.equal(lineStatus(data, NOW, { ...SET, color: 'Black' }), 'unknown-item');
  assert.equal(lineStatus(data, NOW, { ...SET, size: 'M + XL' }), 'unknown-item');
  assert.equal(lineStatus(applyStock(CATALOG, stockMap(0)), NOW, SET), 'sold-out');
  const cheap = { ...CATALOG, products: CATALOG.products.map(p => ({ ...p, priceCents: 800000 })) };
  assert.equal(publicView(applyStock(cheap, stockMap()), NOW).products.find(p => p.id === 'catastrophe-set').priceCents, 1600000, 'never dearer than apart');
});

test('ordering a set commits each piece, shares stock with the pieces sold alone, and refunds restock both', async () => {
  const env = makeEnv(WIPAY);
  for (const [k, v] of stockMap(2)) putStock(env, k, v.onHand);
  const data = CATALOG; // the app applies the env's stock
  const items = [{ ...SET, qty: 1 }, { id: 'catastrophe-zip-hoodie', color: 'Black', size: 'M', qty: 1 }];
  const q = (await call('POST', '/api/bag/quote', { body: { items }, env, data })).json;
  assert.deepEqual(q.lines.map(l => [l.status, l.unitCents]), [['ok', 1800000], ['ok', 1000000]]);
  assert.equal(q.totalCents, charges(2800000).totalCents);

  const more = (await call('POST', '/api/bag/quote', { body: { items: [{ ...SET, qty: 3 }] }, env, data })).json;
  assert.deepEqual([more.lines[0].status, more.lines[0].available], ['insufficient-stock', 2]);

  const order = { checkoutToken: crypto.randomUUID(), items, customer: { firstName: 'Ann', lastName: 'Lee', email: 'ann@example.com' },
    fulfillment: { type: 'pickup', locationId: 'trendy-hats' }, expectedTotalCents: q.totalCents };
  const placed = await call('POST', '/api/orders', { body: order, env, data });
  assert.equal(placed.status, 201);
  assert.equal(stockOf(env, HOOD).committed, 2, 'the set and the lone hoodie both hold one');
  assert.equal(stockOf(env, PANTS).committed, 1);
  const rec = JSON.parse(env.ORDERS.store.get(`order:${placed.json.id}`).value);
  assert.deepEqual(rec.lines[0].parts, [{ id: 'catastrophe-zip-hoodie', color: 'Black', size: 'M' }, { id: 'catastrophe-sweatpants', color: 'Brown', size: 'L' }]);
  assert.deepEqual([rec.lines[0].sku, rec.lines[0].costCents], ['catastrophe-zip-hoodie-BLK-M + catastrophe-sweatpants-BRN-L', 600000]);

  // The last hoodie is gone: another set can't be placed.
  const again = await call('POST', '/api/orders', { body: { ...order, checkoutToken: crypto.randomUUID(), items: [{ ...SET, qty: 1 }], expectedTotalCents: charges(1800000).totalCents }, env, data });
  assert.equal(again.status, 409);
  assert.equal(again.json.error.lines?.[0]?.status ?? again.json.error.code, 'sold-out');

  const paid = { ...rec, status: 'PLACED', paymentStatus: 'PAID' };
  const { movements } = applyAction(paid, { type: 'refund', lines: [{ key: rec.lines[0].key, qty: 1 }], amountCents: 100, restock: true, reason: 'x' }, { now: new Date(NOW) });
  assert.deepEqual(movements.map(m => [m.key, m.committed]).sort(), [[PANTS, -1], [HOOD, -1]]);
});
