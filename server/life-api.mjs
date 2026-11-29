// Life OS server routes, run inside the Cloudflare Worker (worker.js sends requests here).
//
//   POST /api/health-ingest   from the Apple Health Shortcut. Header X-Ingest-Key (or "key" in the body).
//                             Body: { workouts, sleep, body_fat, weight, lean_mass, steps, days } (see HEALTH_SHORTCUT.md)
//   POST /api/push            from the app: { token, action: 'key' }  -> the web-push public key (made once)
//                                           { token, action: 'test', endpoint? } -> sends a test notification
//   scheduled()               Cloudflare Cron Trigger (wrangler.jsonc): sends due reminders.
//
// Environment variables (Cloudflare: Workers & Pages -> life-os -> Settings -> Variables and Secrets):
//   SUPABASE_URL, SUPABASE_ANON_KEY   required (same values as the app's Settings)
//   APP_TOKEN                         required for reminders only: your app token, as a Secret. The cron
//                                     job has no phone to borrow the token from.
//   PUSH_SUBJECT                      optional contact for push services, e.g. mailto:you@example.com

import { normalizeIngest } from '../js/life/health.js';
import { buildContext, scoreWeekFull, behindPace } from '../js/life/engine.js';
import { dueNotifications } from '../js/life/notify.js';
import { istParts, weekStart } from '../js/life/dates.js';
import { generateVapidKeys, sendPush } from './webpush.mjs';

const json = (status, body) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json', 'cache-control': 'no-store' } });

export class RpcError extends Error {
  constructor(message, status) { super(message); this.status = status; }
}

export async function rpc(env, fn, args, fetchImpl = fetch) {
  const url = String(env.SUPABASE_URL ?? '').replace(/\/+$/, '');
  if (!url || !env.SUPABASE_ANON_KEY) throw new RpcError('The server is missing SUPABASE_URL or SUPABASE_ANON_KEY (Cloudflare settings).', 503);
  const res = await fetchImpl(`${url}/rest/v1/rpc/${fn}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', apikey: env.SUPABASE_ANON_KEY },
    body: JSON.stringify(args),
  });
  let body = null;
  try { body = await res.json(); } catch { /* not JSON */ }
  if (!res.ok) {
    const msg = String(body?.message ?? `Database error ${res.status}`);
    throw new RpcError(msg, res.status === 401 || res.status === 403 || /PT401|token|key/i.test(body?.code ?? msg) ? 401 : res.status === 404 ? 503 : 500);
  }
  return body;
}

// ---- Public connection details ------------------------------------------------------------------------
// The Supabase project URL and public (anon / publishable) key are not secret: every page load sends
// them to Supabase anyway, and on their own they can read and write nothing (every function checks the
// token). Handing them out means the phone only needs the token.
export function handleConfig(env) {
  const url = String(env.SUPABASE_URL ?? '').trim().replace(/\/+$/, '').replace(/\/rest\/v1$/, '');
  const key = String(env.SUPABASE_ANON_KEY ?? '').trim();
  if (!url || !key) return json(503, { ok: false, error: 'SUPABASE_URL or SUPABASE_ANON_KEY is not set in Cloudflare.' });
  if (/service_role/.test(key) || key.startsWith('sb_secret_')) return json(500, { ok: false, error: 'SUPABASE_ANON_KEY holds a secret key. Replace it with the public (anon / publishable) key.' });
  return json(200, { ok: true, url, key });
}

// ---- Apple Health ingest ---------------------------------------------------------------------------

export async function handleHealthIngest(request, env, { fetchImpl = fetch, now = new Date() } = {}) {
  if (request.method !== 'POST') return json(405, { ok: false, error: 'Use POST.' });
  let body;
  try {
    const text = await request.text();
    if (text.length > 3_000_000) return json(413, { ok: false, error: 'Too much data in one go. Send fewer days.' });
    body = text ? JSON.parse(text) : {};
  } catch {
    return json(400, { ok: false, error: 'The body must be JSON (in the Shortcut: Request Body = JSON).' });
  }
  const key = request.headers.get('x-ingest-key') || body.key || '';
  if (!key) return json(401, { ok: false, error: 'Missing the ingest key (header X-Ingest-Key). Copy it from the app: Settings, Apple Health.' });
  const { samples, bad, from, to } = normalizeIngest(body, now);
  try {
    await rpc(env, 'life_health_ingest', { p_key: key, p_samples: samples, p_from: from, p_to: to, p_bad: bad }, fetchImpl);
  } catch (e) {
    return json(e.status ?? 500, { ok: false, error: e.status === 401 ? 'Wrong ingest key. Copy it again from the app: Settings, Apple Health.' : e.message });
  }
  const count = (t) => samples.filter((s) => s.type === t).length;
  const summary = `Synced ${from} to ${to}: ${count('workout')} workouts, ${count('sleep')} sleep intervals, ${count('body_fat')} body fat, ${count('weight')} weight, ${count('steps')} step days${bad ? `, ${bad} rows skipped` : ''}.`;
  return json(200, { ok: true, received: samples.length, bad, from, to, summary });
}

// ---- Web push -----------------------------------------------------------------------------------------

async function vapidKeys(env, token, fetchImpl) {
  let v = await rpc(env, 'life_vapid', { p_token: token, p_public: null, p_private: null }, fetchImpl);
  if (!v.public) {
    const k = await generateVapidKeys();
    v = await rpc(env, 'life_vapid', { p_token: token, p_public: k.publicKey, p_private: k.privateJwk }, fetchImpl);
  }
  return { publicKey: v.public, privateJwk: v.private, subject: env.PUSH_SUBJECT || 'mailto:life-os@example.invalid' };
}

/** Send one message to every subscribed device; returns what to record. */
async function broadcast(subs, message, vapid, fetchImpl) {
  const ok = [];
  const gone = [];
  const errors = {};
  for (const sub of subs) {
    try {
      const r = await sendPush(sub, message, vapid, { fetchImpl });
      if (r.ok) ok.push(sub.endpoint);
      else if (r.gone) gone.push(sub.endpoint);
      else errors[sub.endpoint] = r.error;
    } catch (e) {
      errors[sub.endpoint] = String(e.message ?? e);
    }
  }
  return { ok, gone, errors };
}

export async function handlePush(request, env, { fetchImpl = fetch } = {}) {
  if (request.method !== 'POST') return json(405, { ok: false, error: 'Use POST.' });
  let body;
  try { body = await request.json(); } catch { return json(400, { ok: false, error: 'Bad request.' }); }
  const token = String(body?.token ?? '');
  if (!token) return json(401, { ok: false, error: 'Missing token.' });
  try {
    const vapid = await vapidKeys(env, token, fetchImpl);
    if (body.action === 'key') return json(200, { ok: true, publicKey: vapid.publicKey });
    if (body.action === 'test') {
      const cron = await rpc(env, 'life_cron', { p_token: token, p_since: new Date().toISOString() }, fetchImpl);
      const subs = (cron.subs ?? []).filter((s) => !body.endpoint || s.endpoint === body.endpoint);
      if (!subs.length) return json(404, { ok: false, error: 'This device is not subscribed yet. Turn notifications on first.' });
      const msg = { title: 'Test notification', body: 'Notifications from Life OS are working.', url: '/#settings' };
      const r = await broadcast(subs, msg, vapid, fetchImpl);
      const key = `test:${Date.now()}`;
      await rpc(env, 'life_push_record', { p_token: token, p_results: [{ key, title: msg.title, body: msg.body, sent: r.ok.length, error: Object.values(r.errors)[0] ?? (r.gone.length ? 'device unsubscribed' : '') }], p_gone: r.gone, p_ok: r.ok, p_errors: r.errors }, fetchImpl);
      if (!r.ok.length) return json(502, { ok: false, error: r.gone.length ? 'This device’s subscription expired. Turn notifications off and on again.' : `The push service refused: ${Object.values(r.errors)[0] ?? 'unknown error'}` });
      return json(200, { ok: true, sent: r.ok.length });
    }
    return json(400, { ok: false, error: 'Unknown action.' });
  } catch (e) {
    return json(e.status ?? 500, { ok: false, error: e.status === 401 ? 'Wrong token.' : e.message });
  }
}

// ---- Reminders (Cloudflare Cron Trigger) --------------------------------------------------------------

/** Work out and send whatever is due now. Returns a summary (also used by tests). */
export async function runReminders(env, { now = new Date(), fetchImpl = fetch } = {}) {
  const token = env.APP_TOKEN;
  if (!token) return { skipped: 'APP_TOKEN is not set in Cloudflare, so reminders are off.' };
  const ist = istParts(now);
  const cron = await rpc(env, 'life_cron', { p_token: token, p_since: new Date(now.getTime() - 9 * 86400000).toISOString() }, fetchImpl);
  if (!(cron.subs ?? []).length) return { skipped: 'No device has notifications turned on.' };
  const life = await rpc(env, 'life_list', { p_token: token }, fetchImpl);
  const records = (life.records ?? []).filter((r) => !r.deleted).map((r) => ({ ...r.data, id: r.id, kind: r.kind, created_at: r.created_at }));

  // The pace nudge needs this week's scores: food entries and health samples for this week only.
  const ws = weekStart(ist.date);
  let food = { entries: [], settings: {} };
  let health = { samples: [], runs: [] };
  try {
    const [list, cfg, h] = await Promise.all([
      rpc(env, 'plate_list', { p_token: token, p_from: ws, p_to: ist.date }, fetchImpl),
      rpc(env, 'plate_config', { p_token: token }, fetchImpl),
      rpc(env, 'life_health_list', { p_token: token, p_from: ws }, fetchImpl),
    ]);
    food = { entries: list.entries ?? [], settings: cfg.settings ?? {} };
    health = { samples: (h.samples ?? []).map((s) => ({ ...s, value: Number(s.value) })), runs: h.runs ?? [] };
  } catch { /* reminders still go out without the pace nudge */ }
  const ctx = buildContext({ records, food, health, today: ist.date });
  const paceList = behindPace(scoreWeekFull(ctx, ws), ist.date);
  const due = dueNotifications(ctx, ist, new Set(cron.sent ?? []), { windowMin: 30, paceList });
  if (!due.length) return { sent: [] };

  const vapid = await vapidKeys(env, token, fetchImpl);
  const results = [];
  const allOk = new Set();
  const allGone = new Set();
  const errors = {};
  let subs = cron.subs;
  for (const n of due) {
    const r = await broadcast(subs, { title: n.title, body: n.body, url: n.url, tag: n.key }, vapid, fetchImpl);
    r.ok.forEach((e) => allOk.add(e));
    r.gone.forEach((e) => allGone.add(e));
    Object.assign(errors, r.errors);
    subs = subs.filter((s) => !r.gone.includes(s.endpoint));
    results.push({ key: n.key, title: n.title, body: n.body, sent: r.ok.length, error: Object.values(r.errors)[0] ?? '' });
  }
  await rpc(env, 'life_push_record', { p_token: token, p_results: results, p_gone: [...allGone], p_ok: [...allOk], p_errors: errors }, fetchImpl);
  return { sent: results };
}

