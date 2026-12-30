import test from 'node:test';
import assert from 'node:assert/strict';

const saved = new Map();
globalThis.localStorage = { getItem: k => saved.get(k) ?? null, setItem: (k, v) => saved.set(k, v), removeItem: k => saved.delete(k) };
const { rememberPayment, openPayment, settleOpenPayment } = await import('../assets/js/open-payment.js');

const items = [{ id: 'tee', color: 'Black', size: 'S', qty: 1 }];
const run = async reply => {
  const eaten = [];
  const out = await settleOpenPayment({ cart: { consume: l => eaten.push(l) }, status: async () => { if (reply instanceof Error) throw reply; return reply; } });
  return { out, eaten };
};
const start = () => rememberPayment({ orderId: 'EV-1', items, customer: { email: 'ann@example.com' } });

test('a payment confirmed while the shopper was away empties the cart of its items, once', async () => {
  start();
  assert.ok(![...saved.values()].join().includes('ann@example.com'), 'nothing personal is kept');
  const both = await Promise.all([run({ paymentStatus: 'PAID' }), run({ paymentStatus: 'PAID' })]);
  assert.equal(both.flatMap(r => r.eaten).length, 1);
  assert.deepEqual(both[0].out, { orderId: 'EV-1', state: 'paid' });
  assert.equal(openPayment(), null);
});

test('an unknown result is kept and leaves the cart alone; a decline is dropped', async () => {
  start();
  for (const attempt of ['open', 'error']) assert.deepEqual(await run({ paymentStatus: 'UNPAID', attempt }), { out: { orderId: 'EV-1', state: 'unknown' }, eaten: [] });
  assert.ok(openPayment());
  assert.deepEqual(await run({ paymentStatus: 'UNPAID', attempt: 'failed' }), { out: null, eaten: [] });
  assert.equal(openPayment(), null);
});

test('offline keeps the record for the next check; an unknown order or an old record is dropped', async () => {
  start();
  await assert.rejects(run(Object.assign(new Error('offline'), { status: 0 })));
  assert.ok(openPayment());
  assert.equal((await run(Object.assign(new Error('gone'), { status: 404 }))).out, null);
  assert.equal(openPayment(), null);
  start();
  assert.equal(openPayment(Date.now() + 3 * 86400000), null);
});
