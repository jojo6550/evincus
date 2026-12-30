import test from 'node:test';
import assert from 'node:assert/strict';
import { call, makeEnv, fakeUpstreams, putStock } from './helpers/fake-env.mjs';
import { FIXTURE, NOW } from './helpers/fixture.mjs';
import { applyStock, publicView } from '../data/catalog.js';
import { loadStock } from '../server/lib/stock.js';
import { releaseHold } from '../server/lib/holds.js';
import { sendRestockAlerts } from '../server/lib/restock.js';
import { recoverCarts } from '../server/lib/recovery.js';

const MIN = 60000;
const at = ms => new Date(ms);
const quiet = { info() {}, warn() {}, error() {} };
const cron = async (env, now) => ({ env, now: at(now), log: quiet, reqId: 'cron-test', waitUntil() {}, data: applyStock(FIXTURE, await loadStock(env)) });
const keys = (env, prefix) => [...env.ORDERS.store.keys()].filter(k => k.startsWith(prefix));
const shopper = up => up.emails.filter(e => e.to[0] !== 'owner@evincus.shop');

// ---------- low stock ----------

test('publicView shows a low count for 1 to 3 units left, never for continueSelling or plenty', () => {
  const stock = new Map([['alpha-tee|Black, white print|S', { onHand: 5, committed: 3 }], ['alpha-tee|Black, white print|M', { onHand: 10, committed: 0 }]]);
  const tee = publicView(applyStock(FIXTURE, stock), at(NOW)).products.find(p => p.id === 'alpha-tee');
  assert.deepEqual(tee.lowStock, { 'Black, white print|S': 2 });
  const data = { ...FIXTURE, products: FIXTURE.products.map(p => ({ ...p, continueSelling: true })) };
  assert.equal(publicView(applyStock(data, stock), at(NOW)).products.find(p => p.id === 'alpha-tee').lowStock, undefined);
});

// ---------- back in stock ----------

const ask = (env, body) => call('POST', '/api/restock-alerts', { env, body: { email: 'Ann@Example.com', id: 'alpha-hood', color: 'Black', size: 'M', ...body } });

test('restock alert: saved once for a sold-out size of a live era, refused otherwise', async () => {
  fakeUpstreams();
  const env = makeEnv();
  assert.equal((await ask(env)).status, 200);
  assert.equal((await ask(env)).status, 200);
  assert.equal(keys(env, 'restock:').length, 1);
  assert.equal(env.ORDERS.store.get(keys(env, 'restock:')[0]).opts.metadata.email, 'ann@example.com');
  assert.equal((await ask(env, { id: 'alpha-tee', color: 'White', size: 'S' })).json.error.code, 'not-sold-out');
  assert.equal((await ask(env, { id: 'old-tee', color: 'Black', size: 'M' })).status, 404);
  assert.equal((await ask(env, { id: 'future-tee', color: 'Black', size: 'M' })).status, 404);
  assert.equal((await ask(env, { size: 'XL' })).status, 404);
  assert.equal((await ask(env, { email: 'nope' })).status, 400);
  assert.equal(keys(env, 'restock:').length, 1);
});

test('restock cron emails once when the size is back, and drops alerts for removed sizes', async () => {
  const up = fakeUpstreams();
  const env = makeEnv();
  await ask(env);
  await ask(env, { email: 'bo@example.com', id: 'alpha-tee', color: 'White', size: 'M' });
  await env.ORDERS.put('restock:gone-tee|Black|M|x', '', { metadata: { email: 'cy@example.com', id: 'gone-tee', color: 'Black', size: 'M' } });
  await sendRestockAlerts(await cron(env, NOW));
  assert.equal(shopper(up).length, 0);
  assert.deepEqual(keys(env, 'restock:').length, 2);
  await putStock(env, 'alpha-hood|Black|M', 4, 0);
  await sendRestockAlerts(await cron(env, NOW));
  await sendRestockAlerts(await cron(env, NOW));
  assert.deepEqual(shopper(up).map(e => [e.to[0], e.subject]), [['ann@example.com', 'Back in stock: Alpha Hood in M']]);
  assert.match(shopper(up)[0].html, /\/products\/alpha-hood/);
  assert.equal(keys(env, 'restock:').length, 1);
});

// ---------- cart recovery ----------

const order = (email = 'ann@example.com') => ({ checkoutToken: crypto.randomUUID(), items: [{ id: 'alpha-tee', color: 'Black, white print', size: 'S', qty: 2 }], customer: { firstName: 'Ann', lastName: 'Lee', email }, fulfillment: { type: 'pickup', locationId: 'trendy-hats' }, expectedTotalCents: 7336 });
async function place(env, now = NOW, email) {
  const r = await call('POST', '/api/orders', { env, body: order(email), clock: () => now });
  assert.equal(r.status, 201, r.text);
  return r.json.id;
}

test('an unpaid checkout gets one cart email an hour after it was placed, with a link that carries its cart', async () => {
  const up = fakeUpstreams();
  const env = makeEnv();
  const id = await place(env);
  assert.equal(await releaseHold(env, id, { now: at(NOW + 16 * MIN) }), 'released');
  assert.equal(keys(env, 'recover:').length, 1);
  assert.equal(await recoverCarts(await cron(env, NOW + 30 * MIN)), 0);
  assert.equal(await recoverCarts(await cron(env, NOW + 61 * MIN)), 1);
  assert.equal(await recoverCarts(await cron(env, NOW + 76 * MIN)), 0);
  const [mail] = shopper(up);
  assert.equal(mail.to[0], 'ann@example.com');
  assert.equal(shopper(up).length, 1);
  const href = /href="([^"]*\?bag=[^"]*)"/.exec(mail.html)[1].replaceAll('&amp;', '&');
  assert.deepEqual(JSON.parse(new URL(href).searchParams.get('bag')), [['alpha-tee', 'Black, white print', 'S', 2]]);
  assert.deepEqual(keys(env, 'recover:'), []);
  // A second abandoned checkout that week gets nothing.
  const again = await place(env, NOW + 2 * 60 * MIN);
  await releaseHold(env, again, { now: at(NOW + 2 * 60 * MIN + 16 * MIN) });
  assert.equal(await recoverCarts(await cron(env, NOW + 4 * 60 * MIN)), 0);
  assert.equal(shopper(up).length, 1);
});

test('no cart email once the shopper is checking out again, and an attempt that never came back is asked about, not nudged', async () => {
  const up = fakeUpstreams();
  const env = makeEnv();
  const id = await place(env);
  await releaseHold(env, id, { now: at(NOW + 16 * MIN) });
  await place(env, NOW + 50 * MIN, 'ANN@example.com'); // holding its stock at the reminder
  assert.equal(await recoverCarts(await cron(env, NOW + 61 * MIN)), 0);
  assert.deepEqual(keys(env, 'recover:'), []);

  const other = await place(env, NOW, 'bo@example.com');
  const rec = JSON.parse(env.ORDERS.store.get(`order:${other}`).value);
  await env.ORDERS.put(`order:${other}`, JSON.stringify({ ...rec, unreturned: true }));
  assert.equal(await releaseHold(env, other, { now: at(NOW + 16 * MIN) }), 'released');
  assert.equal(await recoverCarts(await cron(env, NOW + 61 * MIN)), 1);
  assert.deepEqual(shopper(up).map(e => [e.to[0], e.subject]), [['bo@example.com', `Did your payment go through? Order ${other}`]]);
  assert.match(shopper(up)[0].html, /don't pay again/);
});
