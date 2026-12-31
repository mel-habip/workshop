// Web Push without a library: message encryption (RFC 8291, aes128gcm) and the VAPID header (RFC 8292).
// The push service (Google's, for Chrome on Android) only sees encrypted bytes.
import { createCipheriv, createECDH, createPrivateKey, generateKeyPairSync, hkdfSync, randomBytes, sign } from 'node:crypto';

const b64u = (buf) => Buffer.from(buf).toString('base64url');
const hkdf = (key, salt, info, len) => Buffer.from(hkdfSync('sha256', key, salt, info, len));

/** A new server identity: { publicKey (what the phone subscribes with), jwk (private, keep on the server) }. */
export function newVapidKeys() {
  const jwk = generateKeyPairSync('ec', { namedCurve: 'P-256' }).privateKey.export({ format: 'jwk' });
  const point = Buffer.concat([Buffer.from([4]), Buffer.from(jwk.x, 'base64url'), Buffer.from(jwk.y, 'base64url')]);
  return { publicKey: b64u(point), jwk };
}

/** Encrypt `text` for one subscription. `salt` and `ecdh` are only passed in tests. */
export function encrypt(text, { p256dh, auth }, { salt = randomBytes(16), ecdh } = {}) {
  if (!ecdh) {
    ecdh = createECDH('prime256v1');
    ecdh.generateKeys();
  }
  const theirs = Buffer.from(p256dh, 'base64url');
  const ours = ecdh.getPublicKey();
  const ikm = hkdf(ecdh.computeSecret(theirs), Buffer.from(auth, 'base64url'),
    Buffer.concat([Buffer.from('WebPush: info\0'), theirs, ours]), 32);
  const cipher = createCipheriv('aes-128-gcm',
    hkdf(ikm, salt, 'Content-Encoding: aes128gcm\0', 16), hkdf(ikm, salt, 'Content-Encoding: nonce\0', 12));
  const body = Buffer.concat([cipher.update(text, 'utf8'), cipher.update(Buffer.from([2])), cipher.final(), cipher.getAuthTag()]);
  const head = Buffer.alloc(21);
  salt.copy(head);
  head.writeUInt32BE(4096, 16); // record size
  head[20] = ours.length;
  return Buffer.concat([head, ours, body]);
}

export function vapidHeader(endpoint, keys) {
  const part = (o) => b64u(JSON.stringify(o));
  const unsigned = `${part({ typ: 'JWT', alg: 'ES256' })}.${part({
    aud: new URL(endpoint).origin,
    exp: Math.floor(Date.now() / 1000) + 12 * 3600,
    sub: 'mailto:workshop@example.com', // a contact is required; deliberately not a real address
  })}`;
  const key = createPrivateKey({ key: keys.jwk, format: 'jwk' });
  const sig = sign('sha256', Buffer.from(unsigned), { key, dsaEncoding: 'ieee-p1363' });
  return `vapid t=${unsigned}.${b64u(sig)}, k=${keys.publicKey}`;
}

/** Send one message. Returns 'ok' or 'gone' (the subscription no longer exists); throws on anything else. */
export async function sendPush(sub, payload, keys, { ttl = 3600 } = {}) {
  const res = await fetch(sub.endpoint, {
    method: 'POST',
    headers: {
      Authorization: vapidHeader(sub.endpoint, keys),
      'Content-Encoding': 'aes128gcm',
      'Content-Type': 'application/octet-stream',
      TTL: String(ttl),
      Urgency: 'high', // otherwise a sleeping phone may hold it back for hours
    },
    body: encrypt(JSON.stringify(payload), sub),
    signal: AbortSignal.timeout(15000),
  });
  if (res.status === 404 || res.status === 410) return 'gone';
  if (!res.ok) throw new Error(`Push service answered ${res.status}: ${(await res.text()).slice(0, 200)}`);
  return 'ok';
}
