// What WiPay reports besides a successful payment: declines, errors, refunds, chargebacks and fraud. Each goes on the
// order's timeline once, then emails the owner, the shopper or both. No order amount, status or stock changes here:
// WiPay doesn't say how much was refunded or for which items, so the owner records refunds in the inventory.
import { findOrder, changeOrder, revealOrder } from './orders.js';
import { failAttempt } from './payments.js';
import { cartLink } from './recovery.js';
import { sendEmail } from './email.js';
import { alert } from './alerts.js';
import { siteUrl } from './newsletter.js';
import { HttpError } from './http.js';
import { paymentEmail, emailsShopper } from '../emails/payment.js';

const RECORD = 'Record the refund on the order in the inventory if you have not yet: WiPay does not say which items it covers, so totals and stock are not changed for you';
// The owner's email for each event. payment.failed has none: declines are routine and are in the Logs tab.
const OWNER = {
  'payment.error': ['Payment error', 'Check the WiPay dashboard: the card may still have been charged or held'],
  'payment.refund_requested': ['Refund requested', 'Nothing yet: WiPay reports again when it is processed or rejected'],
  'payment.refunded': ['Refund processed', RECORD],
  'payment.refund_rejected': ['Refund REJECTED', 'The customer was not refunded and was not emailed. Check the WiPay dashboard and contact them. If you already recorded this refund in the inventory, the order shows money returned that was not'],
  'payment.chargeback_pending': ['Chargeback opened', 'Do not hand over or ship this order yet. Answer the dispute in the WiPay dashboard'],
  'payment.chargeback_processed': ['Chargeback lost', 'WiPay took the money back. Do not hand over or ship this order. Record a refund on it so sales are right'],
  'payment.chargeback_released': ['Chargeback released', 'The money is no longer held. The order can go ahead'],
  'payment.fraud_confirmed': ['Payment confirmed as FRAUD', 'WiPay took the money back. Do not hand over or ship this order. Record a refund on it so sales are right'],
};
const UNPAID_ONLY = new Set(['payment.failed', 'payment.error']);
export const handlesEvent = event => event === 'payment.failed' || Object.hasOwn(OWNER, event);

const doneKey = id => `wipay-event:${id}`;
const DONE_TTL = 30 * 86400;

// `id` is WiPay's delivery ID, the same on every retry. `attempt` is null when the payment isn't one we know of.
// Throws when the owner's email failed, so WiPay sends the event again; the timeline and the shopper's email don't repeat.
export async function handlePaymentEvent(c, { id, event, attemptId, attempt, transactionId, reason }) {
  if (await c.env.ORDERS.get(doneKey(id))) return;
  const orderId = attempt?.orderId;
  if (UNPAID_ONLY.has(event)) {
    if (!attempt) { c.log.info('payment.webhook_ignored', { event, reason: 'unknown-attempt' }); return; }
    await failAttempt(c, attemptId, event === 'payment.error' ? 'error' : 'failed');
  }
  let order = orderId ? await findOrder(c.env, orderId) : null;
  const late = o => UNPAID_ONLY.has(event) && (o.paymentStatus !== 'UNPAID' || o.fulfilmentStatus === 'CANCELLED');
  if (order) {
    order = await changeOrder(c.env, orderId, cur => (late(cur) || cur.events?.some(e => e.wipayId === id) ? null
      : { ...cur, events: [...(cur.events ?? []), { at: c.now.toISOString(), type: 'wipay', by: null, event, wipayId: id, ...(reason && { reason }) }] }))
      ?? await findOrder(c.env, orderId);
    if (late(order)) return; // paid on another try, or cancelled: nobody needs to hear
  }
  c.log[event === 'payment.failed' ? 'info' : 'warn'](event, { orderId, attemptId, transactionId, via: 'webhook', detail: reason });

  const told = order && emailsShopper(event) ? await emailShopper(c, { id, event, attemptId, order }) : 'no';
  if (OWNER[event]) {
    const [what, action] = OWNER[event];
    // The order was paid by a different attempt, or never marked paid: the usual advice would mislead.
    const other = order && !UNPAID_ONLY.has(event) && !order.payment?.transactionId?.includes(attemptId);
    const sent = await alert(c, `${event}:${id}`, {
      subject: `${what}: ${orderId ? `order ${orderId}` : 'a payment that matches no order'}`,
      rows: [['Order', orderId ?? 'Not found'], ['WiPay transaction', transactionId], ['WiPay order_id', attemptId],
        ...(reason ? [['Reason', reason]] : []),
        ...(other ? [['Note', order.payment ? 'This is not the payment the order was marked paid with, such as a second payment for it. Do not record a refund for it on the order' : 'This order was never marked paid here']] : []),
        ['Customer emailed', told], ['Action', other ? 'Check this transaction in the WiPay dashboard' : action]],
    });
    if (!sent) throw new HttpError('server-error', 500);
  }
  await c.env.ORDERS.put(doneKey(id), '1', { expirationTtl: DONE_TTL });
}

// -> 'yes' | 'no' | 'failed', for the owner's email. Not retried by itself: one bad address must not make WiPay
// retry until it disables the webhook.
async function emailShopper(c, { id, event, attemptId, order }) {
  if (UNPAID_ONLY.has(event)) {
    // One per order however many cards are tried, and none once a newer try is under way.
    if (order.attemptId !== attemptId || order.events.some(e => e.type === 'wipay' && e.event === event && e.wipayId !== id)) return 'no';
  }
  const shown = await revealOrder(c.env, order);
  const to = shown.customer?.email;
  if (!to) return 'no';
  const site = siteUrl(c.env);
  try {
    await sendEmail(c.env, { to, ...paymentEmail(event, shown, { cart: cartLink(site, order.lines), site }), idempotencyKey: `wipay-${id}` });
    return 'yes';
  } catch (err) {
    c.log.error('email.failed', { orderId: order.id, recipient: 'customer', paymentEvent: event, message: String(err?.message ?? err) });
    return 'failed';
  }
}
