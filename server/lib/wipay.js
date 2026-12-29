// WiPay hosted checkout (Jamaica platform): request a payment page and verify the redirect back.
import { createHash, createHmac, timingSafeEqual } from 'node:crypto';
import { HttpError } from './http.js';

const BASES = { live: 'https://jm.wipayfinancial.com', sandbox: 'https://jmsb.wipayfinancial.com' };

// null when payments are switched off (no account or key yet).
export function wipayConfig(env) {
  if (!env.WIPAY_ACCOUNT_NUMBER || !env.WIPAY_API_KEY) return null;
  const environment = env.WIPAY_ENVIRONMENT === 'live' ? 'live' : 'sandbox';
  return { base: BASES[environment], environment, accountNumber: Number(env.WIPAY_ACCOUNT_NUMBER), apiKey: env.WIPAY_API_KEY };
}

export const formatTotal = cents => `${Math.floor(cents / 100)}.${String(cents % 100).padStart(2, '0')}`;

const ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';
// 248 is the largest multiple of 62 under 256, so rejecting bytes above it keeps every character equally likely.
export function newAttemptId() {
  let id = '';
  while (id.length < 16) for (const b of crypto.getRandomValues(new Uint8Array(32))) if (b < 248 && id.length < 16) id += ALPHABET[b % 62];
  return id;
}

// [SB-]<1-99>-<WiPay user id>-<order_id>-<YYYYMMDDhhmmss>; the attempt ID is [A-Za-z0-9], so it needs no escaping.
export function validTransactionId(id, attemptId, environment) {
  const prefix = environment === 'sandbox' ? 'SB-' : '';
  return typeof id === 'string' && new RegExp(`^${prefix}\\d{1,2}-[^-]+-${attemptId}-\\d{14}$`).test(id);
}

// WiPay's hash covers the total we sent, not the one in the redirect.
export function verifyHash({ transactionId, totalCents, apiKey, hash }) {
  if (typeof hash !== 'string') return false;
  const want = Buffer.from(createHash('md5').update(transactionId + formatTotal(totalCents) + apiKey).digest('hex'));
  const got = Buffer.from(hash);
  return got.length === want.length && timingSafeEqual(got, want);
}

// WiPay's server-to-server webhook: X-WiPay-Webhook-Signature is sha256=<hex HMAC-SHA256 of "<timestamp>.<raw body>">,
// keyed with the endpoint's signing secret from WiPay's Developer page. It proves WiPay sent it, not what was paid.
export function verifyWebhook({ secret, timestamp, raw, signature }) {
  if (typeof signature !== 'string') return false;
  const want = Buffer.from('sha256=' + createHmac('sha256', secret).update(`${timestamp}.`).update(raw).digest('hex'));
  const got = Buffer.from(signature.trim().toLowerCase());
  return got.length === want.length && timingSafeEqual(got, want);
}

const e164 = phone => {
  const p = String(phone ?? '').replace(/[\s().-]/g, '');
  return /^\+[1-9]\d{7,14}$/.test(p) ? p : null;
};

// WiPay's words on a refusal: in the body, or in the message of the error page it links to. Only field names are kept
// besides, since the values can echo the customer or carry a signature.
function refusal(data) {
  let params;
  try { params = new URL(data.url).searchParams; } catch { params = new URLSearchParams(); }
  const detail = [data?.message, params.get('message'), data?.title].find(v => typeof v === 'string' && v);
  return { detail: detail?.slice(0, 300) ?? null, fields: [...Object.keys(data ?? {}), ...params.keys()].slice(0, 20).join(',').slice(0, 300) };
}

// -> { url, transactionId }. The address is not sent: WiPay's `state` wants ISO 3166-2 codes and ours is free-form.
export async function requestPayment(config, { attemptId, totalCents, customer, address, responseUrl, version }) {
  const phone = e164(customer.phone);
  const body = {
    account_number: config.accountNumber, country_code: 'JM', currency: 'JMD', environment: config.environment,
    fee_structure: 'merchant_absorb', method: 'credit_card_co', order_id: attemptId, origin: 'evincus',
    response_url: responseUrl, total: formatTotal(totalCents), email: customer.email, fname: customer.firstName,
    lname: customer.lastName, ...(phone && { phone }), country: address?.country ?? 'JM', version,
  };
  // Why it failed goes to the log (startPayment), never to the shopper.
  const failed = cause => Object.assign(new HttpError('payment-unavailable', 502), { cause });
  let res, text;
  try {
    res = await fetch(`${config.base}/plugins/payments/request`, {
      method: 'POST', headers: { Accept: 'application/json', 'Content-Type': 'application/json' }, body: JSON.stringify(body),
      signal: AbortSignal.timeout(10000),
    });
    text = await res.text();
  } catch (err) { throw failed({ reason: err?.name === 'TimeoutError' ? 'timeout' : 'unreachable' }); }
  let data;
  try { data = JSON.parse(text); } catch { throw failed({ reason: 'not-json', wipayStatus: res.status }); }
  if (res.status !== 200 || typeof data?.url !== 'string' || !data.url.startsWith('https://')) throw failed({ reason: 'refused', wipayStatus: res.status, ...refusal(data) });
  return { url: data.url, transactionId: data.transaction_id };
}
