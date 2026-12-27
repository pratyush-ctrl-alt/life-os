// Worker routes with a fake Supabase: the reminder job, push and config.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runReminders, handlePush, handleConfig } from '../server/life-api.mjs';
import { templateToRecords } from '../js/life/template.js';
import { b64url } from '../server/webpush.mjs';

const ENV = { SUPABASE_URL: 'https://x.supabase.co', SUPABASE_ANON_KEY: 'anon', APP_TOKEN: 'tok' };

function fakeDb(handlers) {
  const calls = [];
  const fetchImpl = async (url, init) => {
    const u = String(url);
    if (!u.includes('/rest/v1/rpc/')) { calls.push({ push: u }); return new Response(null, { status: 201 }); }
    const fn = u.split('/rpc/')[1];
    const args = JSON.parse(init.body);
    calls.push({ fn, args });
    const h = handlers[fn];
    if (!h) return new Response(JSON.stringify({ message: `no ${fn}` }), { status: 404 });
    const out = await h(args);
    return out instanceof Response ? out : new Response(JSON.stringify(out), { status: 200 });
  };
  return { calls, fetchImpl };
}

async function subscription() {
  const kp = await crypto.subtle.generateKey({ name: 'ECDH', namedCurve: 'P-256' }, true, ['deriveBits']);
  return { endpoint: 'https://web.push.apple.com/abc', keys: { p256dh: b64url(await crypto.subtle.exportKey('raw', kp.publicKey)), auth: b64url(crypto.getRandomValues(new Uint8Array(16))) } };
}

test('reminders: Sunday 10:00 sends the check-in once, records it, makes VAPID keys on first use', async () => {
  let n = 0;
  const recs = templateToRecords(JSON.parse(readFileSync(new URL('./fixtures/season.json', import.meta.url))), () => `id${++n}`)
    .map(({ id, kind, ...data }) => ({ id, kind, data, created_at: '2026-11-29T00:00:00Z', deleted: false }));
  const sub = await subscription();
  const stored = {};
  let recorded = null;
  const db = fakeDb({
    life_cron: () => ({ subs: [sub], sent: [] }),
    life_list: () => ({ records: recs }),
    plate_list: () => ({ entries: [] }),
    plate_config: () => ({ settings: { calorie_target: 2000, calorie_band_pct: 10 } }),
    life_vapid: (a) => { if (a.p_public && !stored.public) { stored.public = a.p_public; stored.private = a.p_private; } return { ...stored }; },
    life_push_record: (a) => { recorded = a; return { ok: true }; },
  });
  const r = await runReminders(ENV, { now: new Date('2026-12-06T04:32:00Z'), fetchImpl: db.fetchImpl });
  assert.deepEqual(r.sent.map((s) => s.key), ['checkin:2026-11-30']);
  assert.equal(r.sent[0].sent, 1);
  assert.ok(stored.public, 'VAPID keys were generated and stored');
  assert.deepEqual(recorded.p_ok, [sub.endpoint]);
  assert.ok(db.calls.some((c) => c.push === sub.endpoint));
});

test('reminders: off without APP_TOKEN or without devices', async () => {
  assert.match((await runReminders({ ...ENV, APP_TOKEN: '' })).skipped, /APP_TOKEN/);
  const db = fakeDb({ life_cron: () => ({ subs: [], sent: [] }) });
  assert.match((await runReminders(ENV, { fetchImpl: db.fetchImpl })).skipped, /No device/);
});

test('push test: tells you when this device is not subscribed', async () => {
  const db = fakeDb({ life_vapid: () => ({ public: 'P', private: '{}' }), life_cron: () => ({ subs: [], sent: [] }) });
  const res = await handlePush(new Request('https://app/api/push', { method: 'POST', body: JSON.stringify({ token: 't', action: 'test', endpoint: 'https://e' }) }), ENV, { fetchImpl: db.fetchImpl });
  assert.equal(res.status, 404);
});

test('config hands out only the public URL and key, never a secret key', async () => {
  const ok = await handleConfig({ SUPABASE_URL: 'https://x.supabase.co/rest/v1/', SUPABASE_ANON_KEY: 'sb_publishable_abc', APP_TOKEN: 'secret-token' });
  const body = await ok.json();
  assert.deepEqual(body, { ok: true, url: 'https://x.supabase.co', key: 'sb_publishable_abc' });
  assert.equal(JSON.stringify(body).includes('secret-token'), false);
  assert.equal((await handleConfig({ SUPABASE_URL: 'https://x.supabase.co' })).status, 503);
  assert.equal((await handleConfig({ SUPABASE_URL: 'https://x.supabase.co', SUPABASE_ANON_KEY: 'sb_secret_123' })).status, 500);
});
