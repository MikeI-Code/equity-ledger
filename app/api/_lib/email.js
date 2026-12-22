// Sends plain-text email through Amazon SES (the v2 HTTPS API, signed here, so no extra dependency).
//   EMAIL_FROM             the sender, an address SES may send from. Email is off without it.
//   SES_REGION, SES_ACCESS_KEY_ID, SES_SECRET_ACCESS_KEY
//   EMAIL_REPLY_TO         optional: where replies go
import { createHash, createHmac } from 'node:crypto';

const sha = (s) => createHash('sha256').update(s).digest('hex');
const mac = (k, s) => createHmac('sha256', k).update(s).digest();
const oneLine = (s, n = 200) => String(s ?? '').replace(/[\u0000-\u001f\u007f\u2028\u2029]+/g, ' ').trim().slice(0, n);

export function emailConfig(env = process.env) {
  const c = { from: env.EMAIL_FROM, region: env.SES_REGION, id: env.SES_ACCESS_KEY_ID, secret: env.SES_SECRET_ACCESS_KEY, replyTo: env.EMAIL_REPLY_TO || '' };
  return c.from && c.region && c.id && c.secret ? c : null;
}

// AWS Signature Version 4 for one JSON POST. -> the headers to send
export function signedHeaders({ host, path, body, region, id, secret, service = 'ses' }, now = Date.now()) {
  const at = new Date(now).toISOString().replace(/[-:]|\.\d{3}/g, ''), day = at.slice(0, 8);
  const h = { 'content-type': 'application/json', host, 'x-amz-date': at }, names = Object.keys(h).sort().join(';');
  const canonical = ['POST', path, '', ...Object.keys(h).sort().map((k) => `${k}:${h[k]}`), '', names, sha(body)].join('\n');
  const scope = `${day}/${region}/${service}/aws4_request`;
  const key = [region, service, 'aws4_request'].reduce(mac, mac('AWS4' + secret, day));
  const signature = createHmac('sha256', key).update(['AWS4-HMAC-SHA256', at, scope, sha(canonical)].join('\n')).digest('hex');
  const { host: _, ...send } = h; // fetch sets Host itself
  return { ...send, authorization: `AWS4-HMAC-SHA256 Credential=${id}/${scope}, SignedHeaders=${names}, Signature=${signature}` };
}

export async function sendEmail(cfg, { to, subject, text }, { fetch: f = fetch, now = Date.now() } = {}) {
  const host = `email.${cfg.region}.amazonaws.com`, path = '/v2/email/outbound-emails';
  const body = JSON.stringify({
    FromEmailAddress: `Equity Ledger <${cfg.from}>`, Destination: { ToAddresses: [to] }, ...(cfg.replyTo ? { ReplyToAddresses: [cfg.replyTo] } : {}),
    Content: { Simple: { Subject: { Data: oneLine(subject), Charset: 'UTF-8' }, Body: { Text: { Data: text, Charset: 'UTF-8' } } } },
  });
  const r = await f(`https://${host}${path}`, { method: 'POST', headers: signedHeaders({ host, path, body, ...cfg }, now), body, signal: AbortSignal.timeout(10000) });
  if (!r.ok) throw new Error(`SES answered ${r.status} ${oneLine((await r.text().catch(() => '')).replace(/\S+@\S+/g, '(address)'))}`);
}
export { oneLine };
