// Resend REST API. The idempotency key stops retries from sending twice.
async function post(env, path, payload, idempotencyKey) {
  if (env.EMAIL_DISABLED === 'true') throw new Error('Email disabled in this environment');
  if (!env.RESEND_API_KEY) throw new Error('RESEND_API_KEY not set');
  const res = await fetch(`https://api.resend.com${path}`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${env.RESEND_API_KEY}`,
      'Content-Type': 'application/json',
      'Idempotency-Key': idempotencyKey,
    },
    body: JSON.stringify(payload),
    signal: AbortSignal.timeout(10000),
  });
  if (!res.ok) {
    const why = await res.json().catch(() => null); // { name, message }: a bad address, a spent quota, an unverified domain
    throw new Error(`Resend failed (${res.status})${why?.message ? `: ${String(why.message).slice(0, 200)}` : ''}`);
  }
}

export async function sendEmail(env, { to, subject, html, headers, idempotencyKey }) {
  const recipients = [to].flat().filter(Boolean);
  if (!recipients.length) throw new Error('no recipient address');
  await post(env, '/emails', { from: env.EMAIL_FROM, to: recipients, subject, html, ...(headers && { headers }) }, idempotencyKey);
}

// Up to 100 separate emails in one call. Resend sends all of them or none.
export async function sendBatch(env, emails, idempotencyKey) {
  if (!emails.length || emails.length > 100) throw new Error('a batch holds 1 to 100 emails');
  await post(env, '/emails/batch', emails.map(e => ({ from: env.EMAIL_FROM, to: [e.to], subject: e.subject, html: e.html, ...(e.headers && { headers: e.headers }) })), idempotencyKey);
}

// Comma-separated OWNER_EMAILS.
export const ownerEmails = env => [...new Set((env.OWNER_EMAILS || '').split(',').map(e => e.trim()).filter(Boolean))];
