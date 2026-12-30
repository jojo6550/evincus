// order.html: where WiPay sends the customer back. The server's status, never the URL, says whether it was paid.
import { openPayment, forgetPayment } from './open-payment.js';

export const PENDING_KEY = 'evincus_pending_checkout';
const POLL_MS = 5000, POLLS = 24; // two minutes: WiPay's notice usually lands within seconds

// Paid and this tab's pending checkout is that order: its items leave the cart, once. -> { view, consumed }.
// 'waiting': WiPay hasn't reported on the last try yet. 'unfinished': it could not complete it, or never reported.
// 'unconfirmed': WiPay may have charged the card but the server could not confirm it (checkout=error).
export function settleReturn({ params, pending, cart, status }) {
  const order = params.get('order');
  const paid = status?.paymentStatus === 'PAID' && status.id === order;
  if (!paid) {
    const view = params.get('checkout') === 'error' ? 'unconfirmed' : status?.id !== order ? 'failed' : { open: 'waiting', error: 'unfinished' }[status.attempt] ?? 'failed';
    return { view, consumed: false };
  }
  if (pending?.orderId !== order) return { view: 'paid', consumed: false };
  cart.consume(pending.items);
  return { view: 'paid', consumed: true };
}

const when = iso => new Intl.DateTimeFormat(undefined, { timeZone: 'America/Jamaica', dateStyle: 'medium', timeStyle: 'short' }).format(new Date(iso));

async function boot(root) {
  const [{ api }, cart] = await Promise.all([import('./api.js'), import('./cart.js')]);
  const params = new URLSearchParams(location.search);
  const $ = id => document.getElementById(id);
  const show = (heading, text) => {
    $('orderTitle').textContent = heading;
    $('orderTitle').classList.remove('is-loading');
    $('orderText').textContent = text;
  };
  const order = params.get('order');
  if (!order) {
    show('Nothing to show', 'This page shows an order after payment. Your cart is still on the store page.');
    $('orderCart').hidden = false;
    return;
  }
  let pending = null;
  try { pending = JSON.parse(sessionStorage.getItem(PENDING_KEY) ?? 'null'); } catch { /* storage blocked */ }
  // A phone may have dropped the tab that paid, and its sessionStorage with it.
  if (pending?.orderId !== order && openPayment()?.orderId === order) pending = openPayment();
  // Waits out a lost signal and a payment WiPay hasn't reported yet, then says what is known.
  let status, view, consumed;
  for (let n = 0; ; n++) {
    let failure = null;
    try { status = await api('GET', `/api/orders/${encodeURIComponent(order)}/status`); } catch (err) { failure = err; }
    if (!failure) {
      ({ view, consumed } = settleReturn({ params, pending, cart, status }));
      if (view !== 'waiting') break;
      if (n >= POLLS) { view = 'unfinished'; break; }
      show('Checking your payment…', "We're waiting for WiPay to confirm it. Please don't pay again. You can close this page: your receipt comes by email once it's confirmed.");
    } else {
      const gone = failure.status >= 400 && failure.status < 500 && failure.status !== 429;
      show("We couldn't check your payment", `${failure.message} ${gone ? '' : n >= POLLS ? 'Reload this page to try again.' : "We'll keep trying. Please don't pay again until you see the result."}`);
      if (gone || n >= POLLS) return;
    }
    await new Promise(done => { setTimeout(done, POLL_MS); addEventListener('online', done, { once: true }); });
  }
  if (view === 'paid' || view === 'failed') forgetPayment(order);
  if (consumed) { try { sessionStorage.removeItem(PENDING_KEY); } catch { /* storage blocked */ } }
  // Checkout reads this so it warns before a second payment.
  if (view === 'unconfirmed' && pending?.orderId === order && pending.checkoutToken) { try { sessionStorage.setItem(PENDING_KEY, JSON.stringify({ ...pending, unconfirmed: true })); } catch { /* storage blocked */ } }
  root.dataset.view = view;
  if (view === 'paid') {
    show('Payment received', 'Your receipt is on its way to the email you entered.');
    $('orderRef').textContent = status.id;
    $('orderTxn').textContent = status.transactionId;
    $('orderPaid').textContent = `${when(status.paidAt)} (Jamaica time)`;
    $('orderStamp').hidden = false;
    $('orderDetails').hidden = false;
    $('orderRefund').hidden = false;
    $('orderShop').hidden = false;
  } else if (view === 'unconfirmed') {
    show("We couldn't confirm your payment", `Your card may have been charged, so please don't pay again. Contact us with order reference ${order} and we'll check it with WiPay.`);
    $('orderContact').hidden = false;
  } else if (view === 'unfinished') {
    show("We haven't received your payment", `If your bank shows a charge, please don't pay again: contact us with order reference ${order} and we'll check it with WiPay. If you left before paying, or there is no charge, your cart still has your items and you can pay again.`);
    $('orderCart').hidden = false;
    $('orderContact').hidden = false;
  } else {
    show("Payment didn't go through", 'Nothing was charged for this attempt. Your cart still has your items, so you can pay again.');
    $('orderCart').hidden = false;
  }
}

const root = typeof document !== 'undefined' && document.getElementById('orderPage');
if (root) { boot(root); import('./analytics.js').then(m => m.startAnalytics()).catch(() => {}); }
