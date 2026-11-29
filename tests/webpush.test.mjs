// Web push encryption (RFC 8291) and VAPID (RFC 8292): decrypt as a browser would, verify the JWT.
import test from 'node:test';
import assert from 'node:assert/strict';
import { generateVapidKeys, vapidAuth, encryptPayload, sendPush, b64url, unb64url } from '../server/webpush.mjs';

const subtle = crypto.subtle;
const enc = new TextEncoder();
async function hkdf(salt, ikm, info, len) {
  const k = await subtle.importKey('raw', ikm, 'HKDF', false, ['deriveBits']);
  return new Uint8Array(await subtle.deriveBits({ name: 'HKDF', hash: 'SHA-256', salt, info }, k, len * 8));
}
const cat = (...p) => { const o = new Uint8Array(p.reduce((a, x) => a + x.length, 0)); let i = 0; for (const x of p) { o.set(x, i); i += x.length; } return o; };

async function fakeBrowser() {
  const kp = await subtle.generateKey({ name: 'ECDH', namedCurve: 'P-256' }, true, ['deriveBits']);
  const pub = new Uint8Array(await subtle.exportKey('raw', kp.publicKey));
  const auth = crypto.getRandomValues(new Uint8Array(16));
  return { kp, pub, auth, sub: { endpoint: 'https://web.push.apple.com/QH-test', keys: { p256dh: b64url(pub), auth: b64url(auth) } } };
}

async function decrypt(body, b) {
  const salt = body.slice(0, 16);
  const rs = new DataView(body.buffer, body.byteOffset + 16, 4).getUint32(0);
  const idlen = body[20];
  const asPub = body.slice(21, 21 + idlen);
  const cipher = body.slice(21 + idlen);
  const asKey = await subtle.importKey('raw', asPub, { name: 'ECDH', namedCurve: 'P-256' }, false, []);
  const ecdh = new Uint8Array(await subtle.deriveBits({ name: 'ECDH', public: asKey }, b.kp.privateKey, 256));
  const ikm = await hkdf(b.auth, ecdh, cat(enc.encode('WebPush: info\0'), b.pub, asPub), 32);
  const cek = await hkdf(salt, ikm, enc.encode('Content-Encoding: aes128gcm\0'), 16);
  const nonce = await hkdf(salt, ikm, enc.encode('Content-Encoding: nonce\0'), 12);
  const key = await subtle.importKey('raw', cek, 'AES-GCM', false, ['decrypt']);
  const plain = new Uint8Array(await subtle.decrypt({ name: 'AES-GCM', iv: nonce }, key, cipher));
  assert.equal(plain[plain.length - 1], 2, 'last-record delimiter');
  return { rs, text: new TextDecoder().decode(plain.slice(0, -1)) };
}

test('a browser can decrypt what we encrypt', async () => {
  const b = await fakeBrowser();
  const body = await encryptPayload(b.sub, { title: 'Weekly check-in', body: 'About 5 minutes', url: '/#checkin' });
  const out = await decrypt(body, b);
  assert.equal(out.rs, 4096);
  assert.deepEqual(JSON.parse(out.text), { title: 'Weekly check-in', body: 'About 5 minutes', url: '/#checkin' });
});

test('VAPID header: valid ES256 JWT for the push service origin, with our public key', async () => {
  const v = await generateVapidKeys();
  assert.equal(unb64url(v.publicKey).length, 65);
  const h = await vapidAuth('https://web.push.apple.com/QH-test', v, Date.parse('2026-12-06T04:30:00Z'));
  const m = /^vapid t=([^.]+)\.([^.]+)\.([^,]+), k=(.+)$/.exec(h);
  assert.ok(m);
  const claims = JSON.parse(new TextDecoder().decode(unb64url(m[2])));
  assert.equal(claims.aud, 'https://web.push.apple.com');
  assert.ok(claims.exp > Date.parse('2026-12-06T04:30:00Z') / 1000);
  assert.equal(m[4], v.publicKey);
  const pub = await subtle.importKey('raw', unb64url(v.publicKey), { name: 'ECDSA', namedCurve: 'P-256' }, false, ['verify']);
  assert.ok(await subtle.verify({ name: 'ECDSA', hash: 'SHA-256' }, pub, unb64url(m[3]), enc.encode(`${m[1]}.${m[2]}`)));
});

test('sendPush posts the right headers and reports expired devices as gone', async () => {
  const b = await fakeBrowser();
  const v = await generateVapidKeys();
  let seen;
  const ok = await sendPush(b.sub, { title: 'x' }, v, { fetchImpl: async (url, init) => { seen = { url, init }; return new Response(null, { status: 201 }); } });
  assert.equal(ok.ok, true);
  assert.equal(seen.init.headers['Content-Encoding'], 'aes128gcm');
  assert.match(seen.init.headers.Authorization, /^vapid t=/);
  const gone = await sendPush(b.sub, { title: 'x' }, v, { fetchImpl: async () => new Response('gone', { status: 410 }) });
  assert.equal(gone.gone, true);
});
