import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash, createHmac } from 'node:crypto';
import { call, makeEnv, fakeUpstreams, stockOf, captureLogs } from './helpers/fake-env.mjs';
import { FIXTURE, NOW } from './helpers/fixture.mjs';
import { applyStock } from '../data/catalog.js';
import { fixtureStock } from './helpers/fixture.mjs';
import { formatTotal } from '../server/lib/wipay.js';
import { ORDER_TTL } from '../server/lib/orders.js';

const SHIRT = 'alpha-tee|Black, white print|S';
const WIPAY = { WIPAY_ACCOUNT_NUMBER: '1234567890', WIPAY_API_KEY: '123', WIPAY_ENVIRONMENT: 'sandbox', SITE_URL: 'https://api.test' };
const body = () => ({ checkoutToken: crypto.randomUUID(), items: [{ id: 'alpha-tee', color: 'Black, white print', size: 'S', qty: 2 }], customer: { firstName: 'Ann', lastName: 'Lee', email: 'ann@example.com', phone: '+1 555 123 4567' }, fulfillment: { type: 'pickup', locationId: 'trendy-hats' }, notes: 'call first', expectedTotalCents: 7336 });
const withTee = over => applyStock({ ...FIXTURE, products: FIXTURE.products.map(p => (p.id === 'alpha-tee' ? { ...p, ...over } : p)) }, fixtureStock());
const at = ms => () => ms;

const keysOf = (env, prefix) => [...env.ORDERS.store.keys()].filter(k => k.startsWith(prefix));
const order = (env, id) => JSON.parse(env.ORDERS.store.get(`order:${id}`).value);
const attempt = (env, aid) => JSON.parse(env.ORDERS.store.get(`payment-attempt:${aid}`).value);
const md5 = s => createHash('md5').update(s).digest('hex');

async function setup({ env: over = {}, data } = {}) {
  const up = fakeUpstreams({ wipay: {} });
  const env = makeEnv({ ...WIPAY, ...over });
  const placed = await call('POST', '/api/orders', { body: body(), env, ...(data && { data }) });
  assert.equal(placed.status, 201, placed.text);
  return { up, env, id: placed.json.id };
}
const pay = (env, id, { clock = at(NOW), data } = {}) => call('POST', `/api/orders/${id}/pay`, { body: {}, env, clock, ...(data && { data }) });
const txnFor = aid => `SB-12-1-${aid}-20261024120000`;
// The redirect WiPay sends after a payment. `total` is WiPay's customer-facing figure; the hash covers ours.
const returnUrl = (env, aid, { status = 'success', txn = txnFor(aid), hash } = {}) => {
  const a = attempt(env, aid);
  const h = hash ?? md5(txn + formatTotal(a.totalCents) + '123');
  return `/api/payments/wipay/return?status=${status}&transaction_id=${txn}&order_id=${aid}&total=${formatTotal(a.totalCents)}&currency=JMD&date=2026-10-03&${status === 'success' ? `hash=${h}` : 'message=Declined'}`;
};
const back = (env, path, { clock = at(NOW), data } = {}) => call('GET', path, { env, clock, ...(data && { data }) });
const location = r => r.res.headers.get('location');
const lastAttemptId = up => up.wipay.at(-1).body.order_id;

test('pay without WiPay settings is 503 payments-unavailable and calls nobody', async () => {
  const { up, env, id } = await setup({ env: { WIPAY_API_KEY: undefined } });
  const r = await pay(env, id);
  assert.equal(r.status, 503);
  assert.equal(r.json.error.code, 'payments-unavailable');
  assert.equal(up.wipay.length, 0);
});

test('pay twice within 5 minutes gives one WiPay session and one attempt; the hold is not extended', async () => {
  const { up, env, id } = await setup();
  const holdBefore = keysOf(env, 'hold:');
  const a = await pay(env, id), b = await pay(env, id, { clock: at(NOW + 299000) });
  assert.equal(a.status, 200);
  assert.equal(a.json.url, 'https://jmsb.wipayfinancial.com/checkout/payment?x=1');
  assert.equal(b.json.url, a.json.url);
  assert.equal(up.wipay.length, 1);
  assert.equal(keysOf(env, 'payment-attempt:').length, 1);
  const aid = lastAttemptId(up);
  const o = order(env, id);
  assert.equal(o.attemptId, aid);
  assert.equal(o.holdUntil, new Date(NOW + 900000).toISOString());
  assert.deepEqual(keysOf(env, 'hold:'), holdBefore);
  assert.equal(env.ORDERS.store.get(`submission:${id}`).opts.expirationTtl, ORDER_TTL);
  assert.equal(env.ORDERS.store.get(`order:${id}`).opts.expirationTtl, undefined);
  assert.equal(env.ORDERS.store.get(`day:2026-10-03:${id}`).opts.expirationTtl, undefined);
  assert.deepEqual(keysOf(env, 'awaiting:'), [`awaiting:2026-10-03:${id}`]);
  assert.deepEqual(attempt(env, aid), { orderId: id, totalCents: 7336, currency: 'JMD', url: a.json.url, wipayTransactionId: txnFor(aid), createdAt: new Date(NOW).toISOString(), state: 'open' });
  const sent = up.wipay[0].body;
  assert.equal(sent.total, '73.36');
  assert.equal(sent.response_url, 'https://api.test/api/payments/wipay/return');
  assert.equal(sent.email, 'ann@example.com');
});

test('pay after 5 minutes with the attempt still open makes a new attempt', async () => {
  const { up, env, id } = await setup();
  await pay(env, id);
  await pay(env, id, { clock: at(NOW + 301000) });
  assert.equal(up.wipay.length, 2);
  assert.equal(keysOf(env, 'payment-attempt:').length, 2);
  assert.equal(order(env, id).attemptId, lastAttemptId(up));
});

test('two concurrent pays return the same url and the order points at one attempt', async () => {
  const { up, env, id } = await setup();
  let n = 0;
  up.wipay.length = 0;
  fakeUpstreams({ wipay: { reply: b => ({ body: { url: `https://jmsb.wipayfinancial.com/checkout/payment?x=${++n}`, message: 'OK', transaction_id: txnFor(b.order_id) } }) } });
  const [a, b] = await Promise.all([pay(env, id), pay(env, id)]);
  assert.equal(a.json.url, b.json.url);
  const aid = order(env, id).attemptId;
  assert.equal(attempt(env, aid).url, a.json.url);
});

test('pay with WiPay refusing is 502 payment-unavailable, saves nothing', async () => {
  const { env, id } = await setup();
  const before = env.ORDERS.store.get(`order:${id}`).value;
  fakeUpstreams({ wipay: { reply: () => ({ status: 400, body: { message: 'bad' } }) } });
  const r = await pay(env, id);
  assert.equal(r.status, 502);
  assert.equal(r.json.error.code, 'payment-unavailable');
  assert.equal(keysOf(env, 'payment-attempt:').length, 0);
  assert.equal(env.ORDERS.store.get(`order:${id}`).value, before);
});

test('why a payment failed is saved for the Logs tab: WiPay refusing, unreachable, not JSON, or declining', async () => {
  const cap = captureLogs();
  try {
    const { env, id } = await setup();
    const saved = event => keysOf(env, 'log:').map(k => JSON.parse(env.ORDERS.store.get(k).value)).filter(l => l.event === event);
    const refuse = async reply => {
      fakeUpstreams({ wipay: { reply } });
      const r = await pay(env, id);
      assert.equal(r.status, 502);
      assert.ok(!r.text.includes('total'), 'the shopper never sees WiPay\'s words');
      return saved('payment.request_failed').find(l => l.reqId === r.json.error.requestId);
    };
    const direct = await refuse(() => ({ status: 400, body: { message: 'total is too low for ann@example.com' } }));
    assert.deepEqual([direct.orderId, direct.totalCents, direct.reason, direct.wipayStatus, direct.detail], [id, 7336, 'refused', 400, 'total is too low for [redacted-email]']);
    const inUrl = await refuse(() => ({ status: 400, body: { url: 'https://jmsb.wipayfinancial.com/error?message=total+too+low&signature=abc' } }));
    assert.equal(inUrl.detail, 'total too low');
    assert.ok(!JSON.stringify(inUrl).includes('abc'));
    assert.equal((await refuse(() => { throw new Error('socket hang up'); })).reason, 'unreachable');

    const up = fakeUpstreams({ wipay: {} });
    await pay(env, id);
    await back(env, returnUrl(env, lastAttemptId(up), { status: 'failed' }));
    assert.equal(saved('payment.started').length, 1);
    const [declined] = saved('payment.failed');
    assert.deepEqual([declined.orderId, declined.reason, declined.wipayStatus, declined.detail], [id, 'declined', 'failed', 'Declined']);
  } finally { cap.restore(); }
});

test('a sale between place and pay changes nothing: WiPay gets the stored total', async () => {
  const { up, env, id } = await setup();
  await pay(env, id, { data: withTee({ priceCents: 999 }) });
  assert.equal(up.wipay[0].body.total, formatTotal(order(env, id).totalCents));
  assert.equal(up.wipay[0].body.total, '73.36');
});

test('pay on an unknown order is 404; on a paid order no WiPay call', async () => {
  const { up, env, id } = await setup();
  assert.equal((await pay(env, 'EV-00000000-0000-4000-8000-000000000000')).status, 404);
  await pay(env, id);
  await back(env, returnUrl(env, lastAttemptId(up)));
  const r = await pay(env, id, { clock: at(NOW + 200000) });
  assert.deepEqual(r.json, { paid: true });
  assert.equal(up.wipay.length, 1);
});

test('a successful return marks the order paid once, releases the hold key, keeps stock, sends one receipt', async () => {
  const { up, env, id } = await setup({ data: withTee({ costCents: 1200 }) });
  await pay(env, id);
  const aid = lastAttemptId(up);
  const r = await back(env, returnUrl(env, aid), { data: withTee({ costCents: 1500 }) });
  assert.equal(r.status, 303);
  assert.equal(location(r), `/order?order=${id}&checkout=paid`);
  const o = order(env, id);
  assert.deepEqual([o.status, o.paymentStatus], ['PLACED', 'PAID']);
  assert.deepEqual(o.payment, { provider: 'wipay', transactionId: txnFor(aid), paidAt: new Date(NOW).toISOString(), chargedTotal: '73.36', currency: 'JMD' });
  assert.equal(o.holdUntil, undefined);
  assert.equal(o.stockCommitted, true);
  assert.equal(o.events.at(-1).type, 'paid');
  assert.equal(o.lines[0].costCents, 1500);
  assert.equal(stockOf(env, SHIRT).committed, 2);
  assert.deepEqual(keysOf(env, 'hold:'), []);
  assert.deepEqual(keysOf(env, 'wipay-txn:'), [`wipay-txn:${txnFor(aid)}`]);
  assert.deepEqual(JSON.parse(env.ORDERS.store.get(`wipay-txn:${txnFor(aid)}`).value), { orderId: id, attemptId: aid, duplicate: false });
  assert.deepEqual(keysOf(env, 'day:'), [`day:2026-10-03:${id}`]);
  const meta = env.ORDERS.store.get(`day:2026-10-03:${id}`).opts.metadata;
  assert.equal(meta.payment, 'PAID');
  assert.equal(meta.paidAt, new Date(NOW).toISOString());
  assert.deepEqual(keysOf(env, 'paid:'), [`paid:2026-10-03:${id}`]);
  assert.deepEqual(env.ORDERS.store.get(`paid:2026-10-03:${id}`).opts.metadata, { totalCents: 7336, taxCents: 0, feeCents: 338, paidAt: new Date(NOW).toISOString() });
  assert.equal(attempt(env, aid).state, 'paid');
  const receipts = up.emails.filter(e => e.to[0] === 'ann@example.com');
  assert.equal(receipts.length, 1);
  assert.deepEqual(keysOf(env, 'email-retry:'), [], 'sent, so its retry job is gone');
});

test('the paid commit carries the receipt retry job, so a failed send is retried', async () => {
  const { up, env, id } = await setup();
  fakeUpstreams({ wipay: {}, resend: { fail: () => true } });
  await pay(env, id);
  const aid = order(env, id).attemptId;
  await back(env, returnUrl(env, aid));
  assert.deepEqual(keysOf(env, 'email-retry:'), [`email-retry:${id}`]);
  assert.equal(up.emails.length, 0);
});

test('paying on a later Jamaica day: day: stays on the placed day, paid: is on the paid day', async () => {
  const { up, env, id } = await setup();
  await pay(env, id);
  await back(env, returnUrl(env, lastAttemptId(up)), { clock: at(NOW + 2 * 86400000) });
  assert.deepEqual(keysOf(env, 'day:'), [`day:2026-10-03:${id}`]);
  assert.deepEqual(keysOf(env, 'paid:'), [`paid:2026-10-05:${id}`]);
});

test('the same return twice, and twice at once: one paid order, one wipay-txn, one receipt', async () => {
  for (const together of [false, true]) {
    const { up, env, id } = await setup();
    await pay(env, id);
    const url = returnUrl(env, lastAttemptId(up));
    const rs = together ? await Promise.all([back(env, url), back(env, url)]) : [await back(env, url), await back(env, url)];
    assert.ok(rs.every(r => r.status === 303 && location(r).endsWith('checkout=paid')));
    assert.equal(keysOf(env, 'wipay-txn:').length, 1);
    assert.equal(keysOf(env, 'paid:').length, 1);
    assert.equal(up.emails.filter(e => e.to[0] === 'ann@example.com').length, 1);
    assert.equal(order(env, id).events.filter(e => e.type === 'paid').length, 1);
  }
});

test('two different successful transactions: paid by the first, the second recorded duplicate with one alert', async () => {
  const { up, env, id } = await setup();
  await pay(env, id);
  const first = lastAttemptId(up);
  await pay(env, id, { clock: at(NOW + 301000) });
  const second = lastAttemptId(up);
  assert.notEqual(first, second);
  const url2 = returnUrl(env, second);
  await back(env, returnUrl(env, first));
  const r = await back(env, url2);
  await back(env, url2);
  assert.equal(location(r), `/order?order=${id}&checkout=paid`);
  assert.equal(order(env, id).payment.transactionId, txnFor(first));
  assert.deepEqual(JSON.parse(env.ORDERS.store.get(`wipay-txn:${txnFor(second)}`).value), { orderId: id, attemptId: second, duplicate: true });
  const alerts = up.emails.filter(e => e.to[0] === 'owner@evincus.shop' && !e.subject.startsWith('[Evincus] New order'));
  assert.equal(alerts.length, 1);
  assert.ok(alerts[0].html.includes(txnFor(first)) && alerts[0].html.includes(txnFor(second)));
  assert.equal(keysOf(env, 'paid:').length, 1);
});

test('a bad hash, a sandbox ID on live, or another attempt\'s ID is failed, unpaid, alerted, and never logs the hash', async () => {
  const cases = [
    { over: {}, url: (env, aid) => returnUrl(env, aid, { hash: 'f'.repeat(32) }), hash: 'f'.repeat(32) },
    { over: { WIPAY_ENVIRONMENT: 'live' }, url: (env, aid) => returnUrl(env, aid) },
    { over: {}, url: (env, aid) => returnUrl(env, aid, { txn: txnFor('OTHERattempt0001') }) },
  ];
  for (const { over, url, hash } of cases) {
    const { up, env, id } = await setup({ env: over });
    await pay(env, id);
    const path = url(env, lastAttemptId(up));
    const logs = captureLogs();
    let r;
    try { r = await back(env, path); } finally { logs.restore(); }
    assert.equal(location(r), `/order?order=${id}&checkout=error`);
    assert.equal(order(env, id).paymentStatus, 'UNPAID');
    assert.equal(keysOf(env, 'wipay-txn:').length, 0);
    assert.ok(logs.lines.some(l => l.event === 'payment.hash_mismatch'));
    assert.ok(up.emails.some(e => e.to[0] === 'owner@evincus.shop'));
    if (hash) assert.ok(!JSON.stringify(logs.lines).includes(hash));
  }
});

test('a failed return marks the attempt failed; the next pay makes a new attempt', async () => {
  const { up, env, id } = await setup();
  await pay(env, id);
  const aid = lastAttemptId(up);
  const r = await back(env, returnUrl(env, aid, { status: 'failed' }));
  assert.equal(location(r), `/order?order=${id}&checkout=failed`);
  assert.equal(attempt(env, aid).state, 'failed');
  assert.equal(order(env, id).paymentStatus, 'UNPAID');
  await pay(env, id, { clock: at(NOW + 10000) });
  assert.equal(up.wipay.length, 2);
  assert.notEqual(order(env, id).attemptId, aid);
});

test('garbage returns are 303 failed or error, change nothing and never 500', async () => {
  const { up, env, id } = await setup();
  await pay(env, id);
  const aid = lastAttemptId(up);
  const state = () => JSON.stringify([...env.ORDERS.store].filter(([k]) => /^(order|payment-attempt|wipay-txn|paid|day|hold|email-retry|submission):/.test(k)));
  const before = state();
  for (const path of [
    '/api/payments/wipay/return',
    '/api/payments/wipay/return?status=success&order_id=NOPEnopeNOPEnope&transaction_id=x&hash=y',
    `/api/payments/wipay/return?status=success&order_id=${aid}&transaction_id=${txnFor(aid)}`,
    `/api/payments/wipay/return?status=success&status=failed&order_id=${aid}&transaction_id=${txnFor(aid)}&hash=abc`,
    `/api/payments/wipay/return?status=success&order_id=${aid}&transaction_id=${'x'.repeat(5000)}&hash=abc`,
    '/api/payments/wipay/return?order_id=%E0%A4%A',
  ]) {
    const r = await back(env, path);
    assert.equal(r.status, 303, path);
    assert.match(location(r), /checkout=(failed|error)$/, path);
  }
  assert.equal(state(), before);
});

test('return and status work in maintenance; pay does not', async () => {
  const { up, env, id } = await setup();
  await pay(env, id);
  env.STATUS = 'maintenance';
  assert.equal((await pay(env, id)).status, 503);
  const r = await back(env, returnUrl(env, lastAttemptId(up)));
  assert.equal(location(r), `/order?order=${id}&checkout=paid`);
  const s = await call('GET', `/api/orders/${id}/status`, { env });
  assert.equal(s.status, 200);
  assert.equal(s.json.paymentStatus, 'PAID');
});

test('status shows the eight public fields and nothing personal; unknown is 404', async () => {
  const { up, env, id } = await setup();
  const s0 = await call('GET', `/api/orders/${id}/status`, { env });
  assert.deepEqual(s0.json, { id, status: 'AWAITING_PAYMENT', paymentStatus: 'UNPAID', totalCents: 7336, paidAt: null, transactionId: null, fulfillmentType: 'pickup', attempt: null });
  await pay(env, id);
  await back(env, returnUrl(env, lastAttemptId(up)));
  const s = await call('GET', `/api/orders/${id}/status`, { env });
  assert.deepEqual(Object.keys(s.json).sort(), ['attempt', 'fulfillmentType', 'id', 'paidAt', 'paymentStatus', 'status', 'totalCents', 'transactionId']);
  assert.equal(s.json.transactionId, txnFor(lastAttemptId(up)));
  assert.ok(!s.text.includes('ann@example.com') && !s.text.includes('Ann'));
  assert.equal((await call('GET', '/api/orders/EV-00000000-0000-4000-8000-000000000000/status', { env })).status, 404);
});

test('a cancelled order cannot start a payment', async () => {
  const { up, env, id } = await setup();
  await env.ORDERS.put(`order:${id}`, JSON.stringify({ ...order(env, id), fulfilmentStatus: 'CANCELLED' }));
  const r = await pay(env, id);
  assert.equal(r.status, 409);
  assert.equal(r.json.error.code, 'order-cancelled');
  assert.equal(up.wipay.length, 0);
});

test('pay after the hold expired is 409 hold-expired and calls nobody; an open session is still returned', async () => {
  const { up, env, id } = await setup();
  const late = await pay(env, id, { clock: at(NOW + 16 * 60000) });
  assert.equal(late.status, 409);
  assert.equal(late.json.error.code, 'hold-expired');
  assert.equal(up.wipay.length, 0);
  const { releaseHold } = await import('../server/lib/holds.js');
  await releaseHold(env, id, { now: new Date(NOW + 16 * 60000) });
  assert.equal((await pay(env, id, { clock: at(NOW + 17 * 60000) })).json.error.code, 'hold-expired');
  const fresh = await setup();
  const a = await pay(fresh.env, fresh.id, { clock: at(NOW + 14 * 60000) });
  const b = await pay(fresh.env, fresh.id, { clock: at(NOW + 15.5 * 60000) });
  assert.equal(b.json.url, a.json.url, 'a session started inside the hold is reused');
});

// WiPay's server-to-server notice, signed as WiPay signs it.
const SECRET = 'whsec_test';
const webhook = (env, aid, { event = 'payment.success', txn = txnFor(aid), hash, id = crypto.randomUUID(), meta, data, secret = SECRET, ts = Math.floor(NOW / 1000), sig } = {}) => {
  const a = env.ORDERS.store.has(`payment-attempt:${aid}`) ? attempt(env, aid) : { totalCents: 100 };
  const raw = JSON.stringify({ id, meta, api_family: 'payments_api', event, occurred_at: new Date(NOW).toISOString(),
    data: { order_id: aid, transaction_id: txn, status: event === 'payment.success' ? 'success' : 'failed', total: formatTotal(a.totalCents), currency: 'JMD',
      hash: hash ?? md5(txn + formatTotal(a.totalCents) + '123'), ...data } });
  const signature = sig ?? 'sha256=' + createHmac('sha256', secret).update(`${ts}.${raw}`).digest('hex');
  return call('POST', '/api/payments/wipay/webhook', { env, raw, headers: { 'Content-Type': 'application/json', 'X-WiPay-Webhook-Timestamp': String(ts), 'X-WiPay-Webhook-Signature': signature } });
};

test('a signed success webhook pays an order whose customer never came back; the late return then shows paid', async () => {
  const { up, env, id } = await setup({ env: { WIPAY_WEBHOOK_SECRET: SECRET } });
  await pay(env, id);
  const aid = lastAttemptId(up);
  const r = await webhook(env, aid);
  assert.equal(r.status, 200, r.text);
  const o = order(env, id);
  assert.deepEqual([o.status, o.paymentStatus, o.payment.transactionId], ['PLACED', 'PAID', txnFor(aid)]);
  assert.equal(attempt(env, aid).state, 'paid');
  assert.equal((await webhook(env, aid)).status, 200, 'a retried webhook is acknowledged');
  assert.equal(location(await back(env, returnUrl(env, aid))), `/order?order=${id}&checkout=paid`);
  assert.equal(keysOf(env, 'wipay-txn:').length, 1);
  assert.equal(up.emails.filter(e => e.to[0] === 'ann@example.com').length, 1, 'one receipt');
});

test('a webhook with a bad signature, an old timestamp or no secret configured changes nothing', async () => {
  for (const [over, opts, status] of [
    [{ WIPAY_WEBHOOK_SECRET: SECRET }, { secret: 'wrong' }, 401],
    [{ WIPAY_WEBHOOK_SECRET: SECRET }, { sig: 'nope' }, 401],
    [{ WIPAY_WEBHOOK_SECRET: SECRET }, { ts: Math.floor(NOW / 1000) - 301 }, 401],
    [{}, {}, 503],
  ]) {
    const { up, env, id } = await setup({ env: over });
    await pay(env, id);
    const logs = captureLogs();
    let r;
    try { r = await webhook(env, lastAttemptId(up), opts); } finally { logs.restore(); }
    assert.equal(r.status, status);
    assert.equal(order(env, id).paymentStatus, 'UNPAID');
  }
});

test('a signed webhook for a payment of the wrong amount is not paid, but acknowledged and alerted', async () => {
  const { up, env, id } = await setup({ env: { WIPAY_WEBHOOK_SECRET: SECRET } });
  await pay(env, id);
  const aid = lastAttemptId(up);
  const logs = captureLogs();
  let r;
  try { r = await webhook(env, aid, { hash: md5(txnFor(aid) + '1.00' + '123') }); } finally { logs.restore(); }
  assert.equal(r.status, 200);
  assert.equal(order(env, id).paymentStatus, 'UNPAID');
  assert.ok(logs.lines.some(l => l.event === 'payment.hash_mismatch'));
  assert.ok(up.emails.some(e => e.to[0] === 'owner@evincus.shop'));
});

test('a failed webhook closes the attempt; unknown attempts and other events are acknowledged and ignored', async () => {
  const { up, env, id } = await setup({ env: { WIPAY_WEBHOOK_SECRET: SECRET } });
  await pay(env, id);
  const aid = lastAttemptId(up);
  assert.equal((await webhook(env, aid, { event: 'payment.created' })).status, 200);
  assert.equal((await webhook(env, 'NOPE', { event: 'withdrawal.taken_for_refund' })).status, 200);
  assert.equal(attempt(env, aid).state, 'open');
  assert.equal((await webhook(env, aid, { event: 'payment.failed' })).status, 200);
  assert.equal(attempt(env, aid).state, 'failed');
  assert.equal(order(env, id).paymentStatus, 'UNPAID');
  assert.equal((await webhook(env, 'NOPEnopeNOPEnope')).status, 200);
});

const mailTo = (up, to) => up.emails.filter(e => e.to[0] === to).map(e => e.subject);
const wipayEvents = (env, id) => order(env, id).events.filter(e => e.type === 'wipay').map(e => e.event);

test('a success webhook without a hash is paid on the signed total, and refused when that total is wrong', async () => {
  for (const [total, status] of [['73.36', 'PAID'], ['1.00', 'UNPAID']]) {
    const { up, env, id } = await setup({ env: { WIPAY_WEBHOOK_SECRET: SECRET } });
    await pay(env, id);
    const logs = captureLogs();
    try { await webhook(env, lastAttemptId(up), { data: { hash: null, total } }); } finally { logs.restore(); }
    assert.equal(order(env, id).paymentStatus, status);
  }
});

test('declines email the shopper once per order; an error also emails the owner; neither touches a paid order', async () => {
  const { up, env, id } = await setup({ env: { WIPAY_WEBHOOK_SECRET: SECRET } });
  await pay(env, id);
  const aid = lastAttemptId(up);
  await webhook(env, aid, { event: 'payment.failed' });
  await webhook(env, aid, { event: 'payment.failed' });
  assert.deepEqual(mailTo(up, 'ann@example.com'), [`Your payment didn't go through: order ${id}`]);
  assert.deepEqual(mailTo(up, 'owner@evincus.shop'), []);
  await webhook(env, aid, { event: 'payment.error' });
  assert.equal(mailTo(up, 'ann@example.com').length, 2);
  assert.deepEqual(mailTo(up, 'owner@evincus.shop'), [`[Evincus alert] Payment error: order ${id}`]);
  await webhook(env, aid);
  const before = up.emails.length, events = order(env, id).events.length;
  await webhook(env, aid, { event: 'payment.failed' });
  assert.equal(up.emails.length, before);
  assert.equal(order(env, id).events.length, events);
  assert.equal(order(env, id).paymentStatus, 'PAID');
});

test('refund, chargeback and fraud events reach the timeline and the right inboxes once, and change no money or stock', async () => {
  const { up, env, id } = await setup({ env: { WIPAY_WEBHOOK_SECRET: SECRET } });
  await pay(env, id);
  const aid = lastAttemptId(up);
  await webhook(env, aid);
  const before = order(env, id), stock = stockOf(env, SHIRT);
  for (const [event, shopper] of [['payment.refund_requested', 1], ['payment.refunded', 1], ['payment.refund_rejected', 0], ['payment.chargeback_pending', 0],
    ['payment.chargeback_processed', 0], ['payment.chargeback_released', 0], ['payment.fraud_confirmed', 0]]) {
    up.emails.length = 0;
    const opts = { event, id: crypto.randomUUID(), meta: { reason: 'Because' } };
    assert.equal((await webhook(env, aid, opts)).status, 200);
    assert.equal((await webhook(env, aid, opts)).status, 200, 'a retry');
    assert.equal(mailTo(up, 'ann@example.com').length, shopper, event);
    assert.equal(mailTo(up, 'owner@evincus.shop').length, 1, event);
    assert.equal(wipayEvents(env, id).filter(e => e === event).length, 1, event);
  }
  const { events: a, email: x, ...was } = before, { events: b, email: y, ...is } = order(env, id);
  assert.deepEqual(is, was);
  assert.deepEqual(stockOf(env, SHIRT), stock);
});

test('a chargeback on a payment we do not know still reaches the owner', async () => {
  const { up, env } = await setup({ env: { WIPAY_WEBHOOK_SECRET: SECRET } });
  assert.equal((await webhook(env, 'NOPEnopeNOPEnope', { event: 'payment.chargeback_pending' })).status, 200);
  assert.deepEqual(mailTo(up, 'owner@evincus.shop'), ['[Evincus alert] Chargeback opened: a payment that matches no order']);
});

test('status says how the last try stands: open, error or failed', async () => {
  const { up, env, id } = await setup({ env: { WIPAY_WEBHOOK_SECRET: SECRET } });
  const state = async () => (await call('GET', `/api/orders/${id}/status`, { env })).json.attempt;
  await pay(env, id);
  assert.equal(await state(), 'open');
  await webhook(env, lastAttemptId(up), { event: 'payment.error' });
  assert.equal(await state(), 'error');
  await pay(env, id);
  await back(env, returnUrl(env, lastAttemptId(up), { status: 'failed' }));
  assert.equal(await state(), 'failed');
});

test('refused webhooks, mismatches and refused payments are logged with their reason', async () => {
  const { up, env, id } = await setup({ env: { WIPAY_WEBHOOK_SECRET: SECRET } });
  await pay(env, id);
  const aid = lastAttemptId(up);
  const logs = captureLogs();
  try {
    await webhook(env, aid, { sig: 'nope' });
    await webhook(env, aid, { ts: Math.floor(NOW / 1000) - 900 });
    await webhook(env, aid, { txn: 'CB-4778D2C4' });
    await webhook(env, aid, { data: { hash: null, total: '1.00' } });
    await webhook({ ...env, WIPAY_WEBHOOK_SECRET: undefined }, aid);
    await pay(env, id, { clock: at(NOW + 3600000) });
  } finally { logs.restore(); }
  const of = event => logs.lines.filter(l => l.event === event).map(l => l.reason);
  assert.deepEqual(of('payment.webhook_rejected'), ['wrong-signature', 'stale-timestamp']);
  assert.deepEqual(of('payment.hash_mismatch'), ['transaction-id-format', 'wrong-total']);
  assert.equal(of('payment.webhook_off').length, 1);
  assert.deepEqual(of('payment.refused'), ['hold-expired']);
});
