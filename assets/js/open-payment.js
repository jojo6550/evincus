// The payment this browser last sent to WiPay, kept in localStorage so it outlives the tab. A shopper who pays and then
// loses the tab, the signal or the battery comes back to a full cart; this finds out what happened before they pay twice.
// Holds the order reference and its cart lines only, nothing personal.
const KEY = 'evincus_open_payment';
const MAX_AGE = 2 * 86400000; // WiPay has long since reported by then

export function openPayment(now = Date.now()) {
  try {
    const p = JSON.parse(localStorage.getItem(KEY));
    return typeof p?.orderId === 'string' && Array.isArray(p.items) && now - p.at < MAX_AGE ? p : null;
  } catch { return null; }
}
export function rememberPayment({ orderId, items }, now = Date.now()) {
  try { localStorage.setItem(KEY, JSON.stringify({ orderId, items, at: now })); } catch { /* storage blocked: this tab's checkout still remembers */ }
}
export function forgetPayment(orderId) {
  try { if (JSON.parse(localStorage.getItem(KEY))?.orderId === orderId) localStorage.removeItem(KEY); } catch { /* storage blocked */ }
}

// -> null (nothing open) | { orderId, state: 'paid' | 'unknown' }. A paid order's items leave the cart, once: the
// record is removed first, so a second tab finds nothing to take. Throws when the store can't be reached.
export async function settleOpenPayment({ cart, status }) {
  const open = openPayment();
  if (!open) return null;
  const { orderId } = open;
  let s;
  try { s = await status(orderId); }
  catch (err) { if (err.status !== 404) throw err; forgetPayment(orderId); return null; }
  if (openPayment()?.orderId !== orderId) return null; // another tab settled it meanwhile
  if (s.paymentStatus === 'UNPAID') {
    if (s.attempt === 'open' || s.attempt === 'error') return { orderId, state: 'unknown' };
    forgetPayment(orderId); // declined: nothing was charged
    return null;
  }
  forgetPayment(orderId);
  cart.consume(open.items);
  return { orderId, state: 'paid' };
}
