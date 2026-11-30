// Back-in-stock alerts: a shopper leaves an email on a sold-out size and gets one email when it can be bought again.
// restock:<productId>|<colour>|<size>|<email id>, with the email and variant in the key's metadata so the cron reads
// keys only. One per address and variant; each expires after 90 days.
import { publicView } from '../../data/catalog.js';
import { sendEmail } from './email.js';
import { siteUrl } from './newsletter.js';
import { restockEmail } from '../emails/reminders.js';

export const RESTOCK_TTL = 90 * 86400;
export const restockKey = (id, color, size, emailId) => `restock:${id}|${color}|${size}|${emailId}`;

const hash = async s => [...new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(s)))].map(b => b.toString(16).padStart(2, '0')).join('').slice(0, 32);

// Cron: emails every alert whose variant is buyable again. `c.data` is the catalog with stock applied. -> emails sent.
export async function sendRestockAlerts(c) {
  const view = publicView(c.data, c.now);
  let cursor, n = 0;
  do {
    const page = await c.env.ORDERS.list({ prefix: 'restock:', cursor });
    for (const { name, metadata: m } of page.keys) {
      if (Date.now() >= (c.deadline ?? Infinity) - 1000) return n;
      const raw = c.data.products.find(x => x.id === m?.id);
      // Archived, ended or the size is gone: it won't come back. Drafts and hidden eras may, so they wait.
      if (!raw || raw.status === 'archived' || !raw.sizes.includes(m.size) || !raw.colors.some(x => x.name === m.color)
        || view.eras.find(e => e.slug === raw.era)?.status === 'archived') {
        await c.env.ORDERS.delete(name);
        continue;
      }
      const p = view.products.find(x => x.id === m.id);
      if (!p?.buyable || p.soldOutVariants.includes(`${m.color}|${m.size}`)) continue;
      try {
        await sendEmail(c.env, { to: m.email, ...restockEmail(p, m, siteUrl(c.env)), idempotencyKey: `restock-${await hash(name)}` });
        await c.env.ORDERS.delete(name);
        n++;
        c.log.info('restock.sent', { productId: m.id });
      } catch (err) {
        c.log.error('restock.failed', { productId: m.id, message: String(err?.message ?? err) });
      }
    }
    cursor = page.list_complete ? undefined : page.cursor;
  } while (cursor);
  return n;
}
