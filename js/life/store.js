// Local-first store for Life OS records, built the same way as the calorie tracker's store (js/store.js):
//  * every write lands in the local cache AND a pending queue (localStorage) first, then is sent to the
//    database in the background; the queue only shrinks for writes the database confirmed;
//  * the screens read from the cache, so they work offline;
//  * Demo mode (no database connection) keeps everything on the phone, in its own namespace.
// It uses the same connection (project URL, public key, token) as the Food screens.

import { rpcCall, isFatal } from '../api.js';
import * as food from '../store.js';
import { uuid } from '../util.js';
import { istParts } from './dates.js';
import { buildContext } from './engine.js';
import { mergeSettings, freshStartRecords } from './model.js';
import { buildDemo } from './demo.js';

const K = { live: 'life.live', queue: 'life.queue', demo: 'life.demo.manual' };

const mem = {};
const ls = {
  get(key, dflt) {
    if (key in mem) return mem[key];
    try { const v = localStorage.getItem(key); return v === null ? dflt : JSON.parse(v); } catch { return dflt; }
  },
  set(key, value) {
    mem[key] = value;
    try { localStorage.setItem(key, JSON.stringify(value)); } catch { /* keep in memory */ }
  },
};

let connKey = '';
let data = { records: {}, fetchedAt: 0 };
let queue = [];
let flushing = false;
let flushAgain = false;
let refreshing = false;
let lastFail = false;
let lastError = '';
let needsSchema = false;
let version = 0;
let ctxCache = null;
const listeners = new Set();

const conn = () => food.getConn();
export const isDemo = () => food.isDemo();
const emit = (kind) => { if (kind === 'data') version++; listeners.forEach((fn) => { try { fn(kind); } catch (e) { console.error(e); } }); };
export function subscribe(fn) { listeners.add(fn); return () => listeners.delete(fn); }
export const today = () => istParts().date;

function persist() {
  if (isDemo()) ls.set(K.demo, data);
  else { ls.set(K.live, data); ls.set(K.queue, queue); }
}

async function loadNamespace() {
  lastFail = false; lastError = ''; needsSchema = false;
  if (isDemo()) {
    queue = [];
    data = ls.get(K.demo, null) ?? { records: {}, fetchedAt: 0, pendingDemo: true };
    if (data.pendingDemo) {
      try {
        const tpl = await (await fetch('seed/demo-season.json')).json();
        data = buildDemo(tpl, today());
        ls.set(K.demo, data);
      } catch (e) { console.error(e); }
    }
  } else {
    data = ls.get(K.live, { records: {}, fetchedAt: 0 });
    queue = ls.get(K.queue, []);
  }
  emit('data');
  emit('sync');
  if (!isDemo()) flush().then(refresh);
}

export function init() {
  try { localStorage.removeItem('life.demo'); } catch { /* ignore */ } // the old December sample data
  const c = conn();
  connKey = `${c.url}|${c.token}`;
  loadNamespace();
  // The Food screens own the connection: follow them when it changes.
  food.subscribe((kind) => {
    const n = food.getConn();
    const k = `${n.url}|${n.token}`;
    if (k !== connKey) { connKey = k; loadNamespace(); }
    if (kind === 'data') { ctxCache = null; emit('food'); }
  });
}

export async function resetDemo() {
  if (!isDemo()) return;
  ls.set(K.demo, null);
  delete mem[K.demo];
  await loadNamespace();
}

// ---- reads ----------------------------------------------------------------------------------------
export const all = () => Object.values(data.records).filter((r) => !r.deleted);
export const list = (kind, pred = () => true) => all().filter((r) => r.kind === kind && pred(r));
export const get = (id) => (data.records[id] && !data.records[id].deleted ? data.records[id] : null);
export const settings = () => mergeSettings(get('settings'));

/** The engine context for today (cached until anything changes). */
export function context(day = today()) {
  const key = `${version}|${day}|${food.allEntries().length}`;
  if (ctxCache?.key === key) return ctxCache.ctx;
  const ctx = buildContext({
    records: all(),
    food: { entries: food.allEntries(), settings: food.getSettings() },
    today: day,
  });
  ctxCache = { key, ctx };
  return ctx;
}

// ---- writes (local first, then queued) --------------------------------------------------------------
const toRow = (r) => {
  const { id, kind, created_at, updated_at, deleted, ...rest } = r;
  return { id, kind, data: rest, created_at, updated_at, deleted: !!deleted };
};
const fromRow = (row) => ({ ...row.data, id: row.id, kind: row.kind, created_at: row.created_at, updated_at: row.updated_at, deleted: !!row.deleted });

export function saveMany(recs) {
  const now = new Date().toISOString();
  for (const r of recs) {
    const prev = data.records[r.id];
    const rec = { ...r, id: r.id ?? uuid(), created_at: prev?.created_at ?? r.created_at ?? now, updated_at: now, deleted: !!r.deleted };
    data.records[rec.id] = rec;
    if (!isDemo()) queue.push({ qid: uuid(), row: toRow(rec) });
  }
  persist();
  emit('data');
  emit('sync');
  if (!isDemo()) flush();
  return recs;
}
export const save = (rec) => saveMany([rec])[0];
export function remove(id) {
  const cur = data.records[id];
  if (cur) saveMany([{ ...cur, deleted: true }]);
}
export const newId = () => uuid();
export const removeMany = (recs) => saveMany(recs.map((r) => ({ ...r, deleted: true })));

/**
 * Start fresh: soft-delete every season, goal, task, log, check-in and note. Settings and food stay.
 * Reads the database first, so nothing this phone has not seen yet is left behind; throws if it cannot.
 */
export async function startFresh() {
  if (!isDemo()) {
    await sync();
    const st = syncStatus();
    if (st.kind !== 'saved') throw new Error(st.error || 'The database is not in sync yet. Try again in a moment.');
  }
  const recs = freshStartRecords(all());
  if (recs.length) removeMany(recs);
  return recs.length;
}

// ---- sync -------------------------------------------------------------------------------------------
export function syncStatus() {
  const pending = queue.length;
  if (isDemo()) return { kind: 'demo', text: 'Demo mode', pending: 0 };
  if (needsSchema) return { kind: 'problem', text: 'Database update needed', pending, error: 'Run supabase/life-schema.sql in the Supabase SQL Editor (see SETUP.md, Part A).' };
  if (flushing || refreshing) return { kind: 'syncing', text: pending ? `Syncing ${pending}…` : 'Syncing…', pending };
  if (lastFail) return { kind: 'offline', text: "Can't reach database, will retry", pending, error: lastError };
  if (lastError) return { kind: 'problem', text: 'Database problem, see Settings', pending, error: lastError };
  if (pending) return { kind: 'waiting', text: `${pending} waiting to sync`, pending };
  return { kind: 'saved', text: 'Saved', pending: 0 };
}
export const schemaMissing = () => needsSchema;

function handleError(err) {
  if (err?.code === 'no_schema') needsSchema = true;
  else if (err?.network) { lastFail = true; lastError = err.message; } else { lastFail = false; lastError = err?.message ?? String(err); }
}

export async function flush() {
  if (isDemo()) return;
  if (flushing) { flushAgain = true; return; }
  flushing = true;
  emit('sync');
  try {
    do {
      flushAgain = false;
      const snap = queue.slice(0, 400);
      if (!snap.length) break;
      const latest = new Map(snap.map((o) => [o.row.id, o.row]));
      await rpcCall(conn(), 'life_upsert', { p_records: [...latest.values()] });
      const sent = new Set(snap.map((o) => o.qid));
      queue = queue.filter((o) => !sent.has(o.qid));
      persist();
      if (queue.length) flushAgain = true;
    } while (flushAgain);
    lastFail = false; lastError = '';
  } catch (err) {
    handleError(err);
  } finally {
    flushing = false;
    persist();
    emit('sync');
  }
}

export async function refresh() {
  if (isDemo() || refreshing) return;
  refreshing = true;
  emit('sync');
  try {
    const res = await rpcCall(conn(), 'life_list');
    const pending = new Set(queue.map((o) => o.row.id));
    const next = {};
    for (const id of pending) if (data.records[id]) next[id] = data.records[id]; // unsynced local edits win
    for (const row of res.records ?? []) if (!pending.has(row.id)) next[row.id] = fromRow(row);
    data.records = next;
    data.fetchedAt = Date.now();
    needsSchema = false; lastFail = false; lastError = '';
    persist();
    emit('data');
  } catch (err) {
    handleError(err);
  } finally {
    refreshing = false;
    emit('sync');
  }
}

export async function sync() {
  if (isDemo()) return;
  await flush();
  await refresh();
}

// ---- online-only calls (Settings) ---------------------------------------------------------------------
export const pushState = () => rpcCall(conn(), 'life_push_state');
export const pushSubscribe = (sub, device) => rpcCall(conn(), 'life_push_subscribe', { p_sub: sub, p_device: device });
export const pushUnsubscribe = (endpoint) => rpcCall(conn(), 'life_push_unsubscribe', { p_endpoint: endpoint });
export { isFatal };
