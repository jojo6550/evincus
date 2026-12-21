import { fail, readJson } from '../lib/http.js';
import { recordHit } from '../lib/traffic.js';

const ALLOWED = new Set(['vid', 'page', 'ref']);
const VID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const PAGE = /^\/(?:|eras|newsletter|order|policies|era\/[a-z0-9-]{1,80}|product\/[a-z0-9-]{1,80})$/;
const REF = /^[a-z0-9.-]{1,100}$/;
const BOT = /bot|crawl|spider|slurp|preview|headless/i;

// POST /api/hit { vid, page, ref? }: one consented page view (assets/js/analytics.js). Fixed schema, rate limited per IP.
// The user agent is read to skip bots, never stored.
export async function hitRoute(req, c) {
  const { success } = await c.env.HIT_LIMIT.limit({ key: c.ip });
  if (!success) return fail(c, 'rate-limited', 429);
  const body = await readJson(req, 1024);
  const valid = body && typeof body === 'object' && !Array.isArray(body) &&
    Object.keys(body).every(k => ALLOWED.has(k)) &&
    VID.test(body.vid ?? '') && PAGE.test(body.page ?? '') &&
    (body.ref === undefined || (typeof body.ref === 'string' && REF.test(body.ref)));
  if (!valid) return fail(c, 'invalid-hit', 400);
  const allowNew = async () => (await c.env.NEWVID_LIMIT.limit({ key: c.ip })).success;
  if (!BOT.test(req.headers.get('User-Agent') ?? '')) await recordHit(c.env, body, c.now, { allowNew });
  return new Response(null, { status: 204 });
}
