// Checks for push encryption and the reminder rules. Uses a throwaway database, sends nothing to the internet.
// Run: node scripts/test-notify.mjs
import assert from 'node:assert/strict';
import { createDecipheriv, createECDH, createPublicKey, hkdfSync, randomBytes, verify } from 'node:crypto';
import { mkdtempSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

process.env.DATA_DIR = mkdtempSync(path.join(os.tmpdir(), 'workshop-notify-'));
const { due, fastDue, localAt, registerNotifyRoutes } = await import('../server/notify.js');
const { encrypt, newVapidKeys, vapidHeader } = await import('../server/push.js');

let n = 0;
const check = (name, fn) => { fn(); n++; console.log(`ok  ${name}`); };

check('encryption matches the example in RFC 8291', () => {
  const ecdh = createECDH('prime256v1');
  ecdh.setPrivateKey(Buffer.from('yfWPiYE-n46HLnH0KqZOF1fJJU3MYrct3AELtAQ-oRw', 'base64url'));
  const out = encrypt('When I grow up, I want to be a watermelon', {
    p256dh: 'BCVxsr7N_eNgVRqvHtD0zTZsEc6-VV-JvLexhqUzORcxaOzi6-AYWXvTBHm4bjyPjs7Vd8pZGH6SRpkNtoIAiw4',
    auth: 'BTBZMqHH6r4Tts7J_aSIgg',
  }, { salt: Buffer.from('DGv6ra1nlYgDCS1FRnbzlw', 'base64url'), ecdh });
  assert.equal(out.toString('base64url'),
    'DGv6ra1nlYgDCS1FRnbzlwAAEABBBP4z9KsN6nGRTbVYI_c7VJSPQTBtkgcy27mlmlMoZIIgDll6e3vCYLocInmYWAmS6TlzAC8wEqKK6PBru3jl7A_' +
    'yl95bQpu6cVPTpK4Mqgkf1CXztLVBSt2Ks3oZwbuwXPXLWyouBWLVWGNWQexSgSxsj_Qulcy4a-fN');
});

check('a phone can decrypt a message', () => {
  const phone = createECDH('prime256v1');
  phone.generateKeys();
  const auth = randomBytes(16);
  const out = encrypt('{"title":"héllo 🏋️"}', { p256dh: phone.getPublicKey('base64url'), auth: auth.toString('base64url') });
  const salt = out.subarray(0, 16);
  const server = out.subarray(21, 86);
  const hk = (k, s, info, len) => Buffer.from(hkdfSync('sha256', k, s, info, len));
  const ikm = hk(phone.computeSecret(server), auth, Buffer.concat([Buffer.from('WebPush: info\0'), phone.getPublicKey(), server]), 32);
  const d = createDecipheriv('aes-128-gcm', hk(ikm, salt, 'Content-Encoding: aes128gcm\0', 16), hk(ikm, salt, 'Content-Encoding: nonce\0', 12));
  d.setAuthTag(out.subarray(-16));
  const plain = Buffer.concat([d.update(out.subarray(86, -16)), d.final()]);
  assert.equal(plain.at(-1), 2);
  assert.equal(plain.subarray(0, -1).toString(), '{"title":"héllo 🏋️"}');
});

check('the VAPID token verifies with the public key', () => {
  const keys = newVapidKeys();
  const [, t, k] = /^vapid t=(.+), k=(.+)$/.exec(vapidHeader('https://fcm.googleapis.com/fcm/send/abc', keys));
  assert.equal(k, keys.publicKey);
  const [h, p, s] = t.split('.');
  assert.equal(JSON.parse(Buffer.from(p, 'base64url')).aud, 'https://fcm.googleapis.com');
  const { d, ...pub } = keys.jwk;
  assert.ok(d);
  assert.ok(verify('sha256', Buffer.from(`${h}.${p}`), { key: createPublicKey({ key: pub, format: 'jwk' }), dsaEncoding: 'ieee-p1363' }, Buffer.from(s, 'base64url')));
});

check('local day and time follow the phone time zone, summer time included', () => {
  assert.deepEqual(localAt(Date.parse('2026-12-23T03:30:00Z'), 'America/Toronto'), { date: '2026-12-22', min: 22 * 60 + 30 });
  assert.deepEqual(localAt(Date.parse('2026-07-23T04:00:00Z'), 'America/Toronto'), { date: '2026-07-23', min: 0 });
});

// 2026-12-23 is a Wednesday.
const prefs = { badges: true, meals: true, gym: true, away: true, meals_time: '20:30', gym_time: '17:00' };
const base = { meals: 0, dinner: false, fasted: false, goal: 4, done: 0, streak: 0, lastWorkout: '2026-12-22', lastOpen: '2026-12-23', enabled: '2026-12-01' };
const kinds = (time, facts = {}, sent = {}, p = {}, date = '2026-12-23') =>
  due({ date, min: Number(time.slice(0, 2)) * 60 + Number(time.slice(3)) }, { ...prefs, ...p }, { ...base, ...facts }, sent).map((r) => r.payload.kind).join();

check('meals: only in the window, once a day', () => {
  assert.equal(kinds('20:29'), '');
  assert.equal(kinds('20:30'), 'meals');
  assert.equal(kinds('22:29'), 'meals');
  assert.equal(kinds('22:30'), '');
  assert.equal(kinds('20:31', {}, { meals: '2026-12-23' }), '');
  assert.equal(kinds('20:31', {}, { meals: '2026-12-22' }), 'meals');
  assert.equal(kinds('20:31', {}, {}, { meals: false }), '');
});
check('meals: quiet on a fasted day and once dinner is in', () => {
  assert.equal(kinds('20:30', { fasted: true }), '');
  assert.equal(kinds('20:30', { meals: 3, dinner: true }), '');
  assert.equal(kinds('20:30', { meals: 2 }), 'meals');
  const [r] = due({ date: '2026-12-23', min: 1230 }, prefs, { ...base, meals: 2 }, {});
  assert.ok(!r.payload.fast, 'no fasting button on a day with food');
});
check('gym: rest days are left alone', () => {
  assert.equal(kinds('17:00'), '');
  assert.equal(kinds('17:00', { lastWorkout: '2026-12-21' }), '');
  assert.equal(kinds('17:00', { lastWorkout: '2026-12-20' }), 'gym');
  assert.equal(kinds('17:00', { lastWorkout: '2026-12-20' }, { gym: '2026-12-21' }), '');
  assert.equal(kinds('17:00', { lastWorkout: '2026-12-10' }, { gym: '2026-12-20' }), 'gym');
});
check('gym: quiet when the weekly goal is met, and in the first days', () => {
  assert.equal(kinds('17:00', { done: 4, lastWorkout: '2026-12-20' }), '');
  assert.equal(kinds('17:00', { lastWorkout: null, enabled: '2026-12-22' }), '');
  assert.equal(kinds('17:00', { lastWorkout: null, enabled: '2026-12-20' }), 'gym');
});
check('away: replaces the others and backs off', () => {
  assert.equal(kinds('20:30', { lastOpen: '2026-12-20' }), '');
  assert.equal(kinds('18:00', { lastOpen: '2026-12-21' }), '');
  assert.equal(kinds('18:00', { lastOpen: '2026-12-20' }), 'away');
  const sent = { away: { open: '2026-12-01', step: 0 } };
  const days = [];
  for (let i = 0; i < 60; i++) {
    const date = new Date(Date.UTC(2026, 11, 1 + i)).toISOString().slice(0, 10);
    for (const r of due({ date, min: 1080 }, prefs, { ...base, lastOpen: '2026-12-01' }, sent)) { Object.assign(sent, r.mark); days.push(i); }
  }
  assert.deepEqual(days, [3, 7, 14, 28, 42, 56]);
});

check('fast: once when the target is reached, up to 2 hours late', () => {
  const fast = { id: 7, started_at: '2026-12-23 00:00:00', goal_hours: 16 };
  const at = (time, f = {}, eaten = false, sent = {}, p = {}) =>
    fastDue({ ...fast, ...f }, eaten, { ...prefs, fast: true, ...p }, sent, Date.parse(`2026-12-23T${time}:00Z`))?.payload.title ?? '';
  assert.equal(at('15:59'), '');
  assert.match(at('16:00'), /16 hours: target reached/);
  assert.match(at('17:59'), /16 hours/);
  assert.equal(at('18:00'), '');
  assert.equal(at('16:01', {}, false, { fast: '7:16' }), '', 'once');
  assert.match(at('18:00', { goal_hours: 18 }, false, { fast: '7:16' }), /18 hours/, 'a new target counts');
  assert.equal(at('16:00', { goal_hours: null }), '');
  assert.equal(at('16:00', {}, true), '', 'food was logged');
  assert.equal(at('16:00', {}, false, {}, { fast: false }), '');
  assert.equal(fastDue(null, false, prefs, {}), null);
});

// The rest alert, with a phone key pair and a stand-in for the push service.
const pushes = [];
globalThis.fetch = async (url, o) => { pushes.push({ at: Date.now(), ttl: o.headers.TTL }); return new Response('', { status: 201 }); };
const routes = new Map();
class HttpError extends Error {}
registerNotifyRoutes((m, p, fn) => routes.set(`${m} ${p}`, fn), { HttpError, bad: (m) => new HttpError(m), obj: (v) => v });
const rest = (body) => routes.get('PUT /api/notify/rest')({ body }).planned;
const wait = (ms) => new Promise((resolve) => { setTimeout(resolve, ms); });
assert.equal(rest({ seconds: 0.1 }), false, 'nothing without a phone');
const phoneKey = createECDH('prime256v1');
routes.get('POST /api/notify/subscribe')({ body: { tz: 'UTC', subscription: {
  endpoint: 'https://push.example/x', keys: { p256dh: phoneKey.generateKeys('base64url'), auth: randomBytes(16).toString('base64url') },
} } });
assert.equal(rest({ seconds: 0.1, label: 'Next: Row', workout_id: 3 }), true);
rest({ seconds: 0.3 }); // +15 s: replaces the first one
await wait(200);
assert.equal(pushes.length, 0);
await wait(300);
assert.deepEqual(pushes.map((p) => p.ttl), ['60']);
rest({ seconds: 0.1 });
rest({ seconds: null }); // Skip
await wait(250);
assert.equal(pushes.length, 1);
assert.throws(() => rest({ seconds: 99999 }), HttpError);
routes.get('PUT /api/notify/prefs')({ body: { rest: false } });
assert.equal(rest({ seconds: 0.1 }), false, 'switched off');
n++;
console.log('ok  rest: one alert at the end, moved by +15 s, cancelled by Skip');

console.log(`${n} checks passed`);
process.exit(0);
