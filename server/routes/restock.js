import { json, fail, readJson } from '../lib/http.js';
import { publicView } from '../../data/catalog.js';
import { normalizeEmail, subscriberId } from '../lib/newsletter.js';
import { RESTOCK_TTL, restockKey } from '../lib/restock.js';

// POST /api/restock-alerts { email, id, color, size }: one email when that sold-out size is back. A product of a live
// era only; a set's alert is for its sold-out piece. Answers the same whether or not the address was already listed.
export async function restockAlertRoute(req, c) {
  if (c.env.ORDER_LIMIT) {
    const { success } = await c.env.ORDER_LIMIT.limit({ key: `restock:${c.ip}` });
    if (!success) return fail(c, 'rate-limited', 429);
  }
  const body = await readJson(req, 2048);
  if (body?.company) return json({ ok: true }, 200, { 'Cache-Control': 'no-store' }); // honeypot
  const email = normalizeEmail(body?.email);
  if (!email) return fail(c, 'invalid-email', 400);
  const { id, color, size } = body;
  const view = publicView(c.data, c.now);
  const p = view.products.find(x => x.id === id && !x.parts);
  if (!p || view.eras.find(e => e.slug === p.era)?.status !== 'live' || !p.sizes.includes(size) || !p.colors.some(x => x.name === color)) return fail(c, 'unknown-product', 404);
  if (!p.soldOutVariants.includes(`${color}|${size}`)) return fail(c, 'not-sold-out', 409);
  await c.env.ORDERS.put(restockKey(id, color, size, await subscriberId(email)), '', { metadata: { email, id, color, size }, expirationTtl: RESTOCK_TTL });
  c.log.info('restock.requested', { productId: id });
  return json({ ok: true }, 200, { 'Cache-Control': 'no-store' });
}
