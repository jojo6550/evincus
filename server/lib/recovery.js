// Cart recovery: one "your cart is waiting" email for a checkout that was never paid. holds.js queues it when the
// order's stock hold is released. An order whose WiPay attempt never came back may be charged, so its email asks the
// shopper to check their bank before paying again.
// It goes out an hour after the order was placed, at most once a week per address, and not at all once the shopper
// has paid, or is paying, for a later order.
import { findOrder, revealOrder, jamaicaDay } from './orders.js';
import { listAll } from './stock.js';
import { sendEmail } from './email.js';
import { siteUrl, subscriberId } from './newsletter.js';
import { cartEmail } from '../emails/reminders.js';
import { paymentEmail } from '../emails/payment.js';

export const RECOVER_DELAY_MS = 3600000;
export const RECOVER_TTL = 2 * 86400; // a reminder that couldn't go out in two days is dropped
const SENT_TTL = 7 * 86400;
// Sorted by when it is due, so the cron lists only the due ones.
export const recoverKey = (dueMs, orderId) => `recover:${String(dueMs).padStart(13, '0')}:${orderId}`;
const sentKey = emailId => `recovered:${emailId}`;
const DAY = 86400000;

// The link reopens the order's cart on any device (index.js reads ?bag=).
export const cartLink = (site, lines) => `${site}/?bag=${encodeURIComponent(JSON.stringify(lines.map(l => [l.id, l.color, l.size, l.qty])))}`;

// True when a later order by the same address is paid or still holding its stock.
async function movedOn(env, o, email, now) {
  for (let ms = Date.parse(o.placedAt); jamaicaDay(ms) <= jamaicaDay(+now); ms += DAY) {
    const prefix = `day:${jamaicaDay(ms)}:`;
    for (const { name, metadata: m } of await listAll(env.ORDERS, prefix)) {
      const id = name.slice(prefix.length);
      if (id === o.id || !m || m.placedAt < o.placedAt || !(m.payment === 'PAID' || m.stockCommitted)) continue;
      const other = await findOrder(env, id);
      if (other && (await revealOrder(env, other)).customer?.email === email) return true;
    }
  }
  return false;
}

// -> true when the email went out.
async function recoverOne(c, id) {
  const o = await findOrder(c.env, id);
  if (!o || o.paymentStatus !== 'UNPAID' || o.fulfilmentStatus === 'CANCELLED' || o.stockCommitted === true) return false;
  if (o.events?.some(e => e.type === 'wipay')) return false; // already emailed that the payment failed (payment-events.js)
  const shown = await revealOrder(c.env, o);
  const email = shown.customer?.email;
  if (!email) return false;
  const sent = sentKey(await subscriberId(email));
  if (await c.env.ORDERS.get(sent)) return false;
  if (await movedOn(c.env, o, email, c.now)) return false;
  const site = siteUrl(c.env);
  const cart = cartLink(site, o.lines);
  await sendEmail(c.env, { to: email, ...(o.unreturned ? paymentEmail('payment.unfinished', shown, { cart, site }) : cartEmail(shown, cart, site)), idempotencyKey: `recover-${id}` });
  await c.env.ORDERS.put(sent, '1', { expirationTtl: SENT_TTL });
  c.log.info('recovery.sent', { orderId: id, kind: o.unreturned ? 'unfinished-payment' : 'cart' });
  return true;
}

// Cron: sends the due reminders, oldest first. A failed send stays queued for the next run. -> emails sent.
export async function recoverCarts(c) {
  let n = 0;
  for (const { name } of (await c.env.ORDERS.list({ prefix: 'recover:', limit: 50 })).keys) {
    if (name > recoverKey(+c.now, '~') || Date.now() >= (c.deadline ?? Infinity) - 1000) break;
    const id = name.slice('recover:'.length + 14);
    try {
      if (await recoverOne(c, id)) n++;
      await c.env.ORDERS.delete(name);
    } catch (err) {
      c.log.error('recovery.failed', { orderId: id, message: String(err?.message ?? err) });
    }
  }
  return n;
}
