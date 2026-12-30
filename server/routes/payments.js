import { json, HttpError, readBytes } from '../lib/http.js';
import { findOrder } from '../lib/orders.js';
import { startPayment, confirmPayment, failAttempt, attemptKey } from '../lib/payments.js';
import { handlePaymentEvent, handlesEvent } from '../lib/payment-events.js';
import { wipayConfig, validTransactionId, verifyHash, verifyWebhook, formatTotal } from '../lib/wipay.js';
import { alert } from '../lib/alerts.js';

const noStore = { 'Cache-Control': 'no-store' };

// POST /api/orders/:id/pay → { paid: true } | { url }.
export async function payRoute(req, c) {
  return json(await startPayment(c, c.params[0]), 200, noStore);
}

// GET /api/orders/:id/status: what order.html shows. Nothing personal.
export async function orderStatusRoute(req, c) {
  const o = await findOrder(c.env, c.params[0]);
  if (!o) throw new HttpError('unknown-order', 404);
  const attempt = o.attemptId ? await c.env.ORDERS.get(attemptKey(o.attemptId), 'json') : null;
  return json({
    id: o.id, status: o.status, paymentStatus: o.paymentStatus, totalCents: o.totalCents,
    paidAt: o.payment?.paidAt ?? null, transactionId: o.payment?.transactionId ?? null, fulfillmentType: o.fulfillment?.type ?? null,
    attempt: attempt?.state ?? null, // 'open': WiPay hasn't said how the last try ended
  }, 200, noStore);
}

const to = (orderId, outcome) => new Response(null, {
  status: 303, headers: { Location: `/order?${orderId ? `order=${encodeURIComponent(orderId)}&` : ''}checkout=${outcome}` },
});

// GET /api/payments/wipay/return: WiPay sends the browser here. The query string is untrusted; only a hash over our
// own total marks an order paid. Always a redirect to order.html, never WiPay's raw values or a 500.
// checkout=error: WiPay may have taken the money but we could not confirm it, so the customer must not pay again.
export async function wipayReturnRoute(req, c) {
  let orderId = null;
  try {
    const p = new URL(req.url).searchParams;
    const get = k => (p.get(k) ?? '').slice(0, 256);
    const attemptId = get('order_id');
    const attempt = /^[A-Za-z0-9]{16}$/.test(attemptId) && await c.env.ORDERS.get(attemptKey(attemptId), 'json');
    if (!attempt) { c.log.warn('payment.failed', { reason: 'unknown-attempt' }); return to(null, 'failed'); }
    orderId = attempt.orderId;
    const config = wipayConfig(c.env);
    if (!config) { c.log.error('payment.failed', { orderId, attemptId, reason: 'payments-off' }); return to(orderId, 'error'); }
    if (get('status') !== 'success') {
      const errored = get('status') === 'error';
      await failAttempt(c, attemptId, errored ? 'error' : 'failed');
      c.log.info('payment.failed', { orderId, attemptId, reason: errored ? 'wipay-error' : 'declined', wipayStatus: get('status'), detail: get('message') });
      return to(orderId, 'failed');
    }
    const transactionId = get('transaction_id');
    const idOk = validTransactionId(transactionId, attemptId, config.environment);
    if (!idOk || !verifyHash({ transactionId, totalCents: attempt.totalCents, apiKey: config.apiKey, hash: get('hash') })) {
      c.log.error('payment.hash_mismatch', { orderId, attemptId, totalCents: attempt.totalCents, via: 'return', reason: !idOk ? 'transaction-id-format' : get('hash') ? 'wrong-hash' : 'no-hash', transactionId, reportedTotal: get('total') });
      c.waitUntil(alert(c, 'payment.hash_mismatch', { subject: 'A WiPay return failed verification', rows: [['Order', orderId], ['Attempt', attemptId]] }));
      return to(orderId, 'error');
    }
    await confirmPayment(c, { attempt, attemptId, transactionId, reportedTotal: get('total'), currency: get('currency') });
    return to(orderId, 'paid');
  } catch (err) {
    c.log.error('payment.return_failed', { orderId, message: String(err?.message ?? err) });
    return to(orderId, orderId ? 'error' : 'failed');
  }
}

// POST /api/payments/wipay/webhook: WiPay's server-to-server notice. It settles a payment whose customer never came
// back from WiPay's page (closed tab, lost signal), which the browser return alone would leave unpaid.
// Two checks: the HMAC proves WiPay sent it; the hash over our own total (or the signed total) proves the right amount was paid, because
// anyone can open a WiPay payment for our account and order_id at any total. Any 2xx tells WiPay to stop retrying,
// so it is sent only once the outcome is stored or retrying could not change it.
export async function wipayWebhookRoute(req, c) {
  const config = wipayConfig(c.env);
  const secret = c.env.WIPAY_WEBHOOK_SECRET;
  if (!config || !secret) {
    if (config) c.log.error('payment.webhook_off', { reason: 'WIPAY_WEBHOOK_SECRET is not set, so WiPay notices are refused' });
    throw new HttpError('payments-unavailable', 503);
  }
  const raw = await readBytes(req, 65536);
  const timestamp = req.headers.get('x-wipay-webhook-timestamp') ?? '';
  // 5 minutes either way, as WiPay advises, so a captured notice can't be replayed later.
  const signature = req.headers.get('x-wipay-webhook-signature');
  const ageSeconds = /^\d{1,12}$/.test(timestamp) ? Math.round(+c.now / 1000 - Number(timestamp)) : null;
  const rejected = !signature || ageSeconds === null ? 'missing-headers' : Math.abs(ageSeconds) > 300 ? 'stale-timestamp'
    : !verifyWebhook({ secret, timestamp, raw, signature }) ? 'wrong-signature' : null; // wrong-signature: often a wrong WIPAY_WEBHOOK_SECRET
  if (rejected) {
    c.log.warn('payment.webhook_rejected', { reason: rejected, ageSeconds });
    throw new HttpError('invalid-webhook', 401);
  }
  let event;
  try { event = JSON.parse(new TextDecoder().decode(raw)); } catch { event = null; }
  const d = event?.data ?? {};
  const str = v => (typeof v === 'string' ? v.slice(0, 256) : '');
  const attemptId = str(d.order_id);
  const attempt = /^[A-Za-z0-9]{16}$/.test(attemptId) && await c.env.ORDERS.get(attemptKey(attemptId), 'json');
  const ok = json({ ok: true }, 200, noStore);
  const name = str(event?.event);
  const transactionId = str(d.transaction_id);
  if (handlesEvent(name)) {
    const id = str(event.id) || str(req.headers.get('x-wipay-webhook-id')) || `${name}:${transactionId || attemptId}`;
    await handlePaymentEvent(c, { id, event: name, attemptId, attempt: attempt || null, transactionId, reason: str(event.meta?.reason) || (name === 'payment.failed' || name === 'payment.error' ? str(d.message) || str(d.status_desc) : '') });
    return ok;
  }
  // payment.created, withdrawal.* (payouts to our bank) and webhook.test need nothing from the store.
  if (name !== 'payment.success' || !attempt) { c.log.info('payment.webhook_ignored', { orderId: attempt?.orderId, event: name, ...(!attempt && { reason: 'unknown-attempt' }) }); return ok; }
  const { orderId } = attempt;
  // WiPay may leave the hash out of a webhook; the signed total and currency then prove the amount instead.
  const amountOk = d.hash ? verifyHash({ transactionId, totalCents: attempt.totalCents, apiKey: config.apiKey, hash: d.hash })
    : String(d.total) === formatTotal(attempt.totalCents) && d.currency === 'JMD';
  const idOk = validTransactionId(transactionId, attemptId, config.environment);
  if (!idOk || !amountOk) {
    const reason = !idOk ? 'transaction-id-format' : d.hash ? 'wrong-hash' : 'wrong-total';
    c.log.error('payment.hash_mismatch', { orderId, attemptId, totalCents: attempt.totalCents, via: 'webhook', reason, transactionId, reportedTotal: String(d.total ?? ''), currency: str(d.currency) });
    await alert(c, 'payment.hash_mismatch', { subject: 'A WiPay notification failed verification', rows: [['Order', orderId], ['Attempt', attemptId], ['Transaction', transactionId]] });
    return ok;
  }
  const { outcome } = await confirmPayment(c, { attempt, attemptId, transactionId, reportedTotal: str(d.total), currency: str(d.currency) });
  if (outcome === 'paid') c.log.info('payment.webhook_paid', { orderId, attemptId }); // the customer's return hadn't arrived yet
  return ok;
}
