// Apple Health data: turning what the iOS Shortcut sends into stored samples, and turning stored
// samples into per-day numbers (training sessions, sleep, steps, body composition). Pure functions,
// shared by the app and the Cloudflare Worker.

import { addDays, toIst, hmToMin } from './dates.js';

export const SAMPLE_TYPES = ['workout', 'sleep', 'body_fat', 'weight', 'lean_mass', 'steps'];
const MAX_SAMPLES = 5000;

const num = (v) => {
  if (v === null || v === undefined || v === '') return null;
  const n = Number(String(v).replace(/,/g, '').replace(/[^\d.+-eE]/g, ''));
  return Number.isFinite(n) ? n : null;
};
const iso = (v) => {
  const t = Date.parse(String(v ?? '').trim());
  return Number.isFinite(t) ? new Date(t).toISOString() : null;
};
const text = (v, max = 80) => String(v ?? '').trim().slice(0, max);

/**
 * Accepts each list either as JSON objects or as text lines that a Shortcut builds easily:
 *   "start | end | value | source | extra"
 * Returns [{start, end, value, source, extra}] with unparseable rows dropped (counted in `bad`).
 */
function rows(input) {
  if (input === null || input === undefined || input === '') return { list: [], bad: 0 };
  let items = input;
  if (typeof items === 'string') items = items.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  if (!Array.isArray(items)) items = [items];
  const list = [];
  let bad = 0;
  for (const it of items) {
    let r;
    if (typeof it === 'string') {
      const p = it.split('|').map((x) => x.trim());
      r = { start: p[0], end: p[1], value: p[2], source: p[3], extra: p[4] };
    } else if (it && typeof it === 'object') {
      r = {
        start: it.start ?? it.startDate ?? it.date, end: it.end ?? it.endDate,
        value: it.value ?? it.count ?? it.duration_min ?? it.qty, source: it.source ?? it.sourceName ?? it.app,
        extra: it.extra ?? it.type ?? it.stage ?? it.name ?? it.workoutType, kcal: it.active_kcal ?? it.kcal ?? it.energy,
      };
    } else { bad++; continue; }
    list.push(r);
  }
  return { list, bad };
}

const STAGE = (s) => {
  const t = String(s ?? '').toLowerCase();
  if (/awake/.test(t)) return 'awake';
  if (/in ?bed|inbed/.test(t)) return 'in_bed';
  if (/deep/.test(t)) return 'deep';
  if (/rem/.test(t)) return 'rem';
  if (/core|light/.test(t)) return 'core';
  return 'asleep';
};

/**
 * Validate and normalise one ingest payload from the Shortcut.
 * Payload keys (all optional): workouts, sleep, body_fat, weight, lean_mass, steps, days.
 * Returns { samples: [{type,start_at,end_at,value,unit,source,meta}], bad, from, to }.
 */
export function normalizeIngest(body, now = new Date()) {
  const out = [];
  let bad = 0;
  const push = (s) => { if (out.length < MAX_SAMPLES) out.push(s); };

  // Workouts: value = duration in minutes (worked out from start and end when missing).
  const w = rows(body?.workouts);
  bad += w.bad;
  for (const r of w.list) {
    const start = iso(r.start);
    let end = iso(r.end);
    let mins = num(r.value);
    if (start && !end && mins) end = new Date(Date.parse(start) + mins * 60000).toISOString();
    if (!start || !end || end < start) { bad++; continue; }
    if (mins === null) mins = (Date.parse(end) - Date.parse(start)) / 60000;
    push({ type: 'workout', start_at: start, end_at: end, value: Math.round(mins * 10) / 10, unit: 'min', source: text(r.source) || 'Unknown', meta: { workout_type: text(r.extra), kcal: num(r.kcal) } });
  }

  // Sleep: one row per sleep-stage interval. "In bed" and "Awake" are kept but never count as asleep.
  const sl = rows(body?.sleep);
  bad += sl.bad;
  for (const r of sl.list) {
    const start = iso(r.start);
    const end = iso(r.end);
    if (!start || !end || end <= start) { bad++; continue; }
    const stage = STAGE(r.extra ?? r.value);
    push({ type: 'sleep', start_at: start, end_at: end, value: Math.round((Date.parse(end) - Date.parse(start)) / 600) / 100, unit: 'min', source: text(r.source) || 'Unknown', meta: { stage } });
  }

  // Point samples: body fat, weight, lean mass.
  for (const [key, type, unit] of [['body_fat', 'body_fat', '%'], ['weight', 'weight', 'kg'], ['lean_mass', 'lean_mass', 'kg']]) {
    const b = rows(body?.[key]);
    bad += b.bad;
    for (const r of b.list) {
      const start = iso(r.start);
      let value = num(r.value);
      if (!start || value === null) { bad++; continue; }
      if (type === 'body_fat' && value > 0 && value < 1) value = Math.round(value * 10000) / 100; // Health gives 0.183
      push({ type, start_at: start, end_at: iso(r.end) ?? start, value, unit, source: text(r.source) || 'Unknown', meta: {} });
    }
  }

  // Steps: one total per day. "start" may be a date or a timestamp; a zero is skipped (the phone
  // usually just had nothing yet, and a real count must not be overwritten by it).
  const st = rows(body?.steps);
  bad += st.bad;
  for (const r of st.list) {
    const d = /^\d{4}-\d{2}-\d{2}$/.test(String(r.start ?? '').trim()) ? String(r.start).trim() : toIst(r.start)?.date;
    const value = num(r.value);
    if (!d || value === null || value <= 0) { bad++; continue; }
    push({ type: 'steps', start_at: `${d}T00:00:00+05:30`, end_at: `${addDays(d, 1)}T00:00:00+05:30`, value: Math.round(value), unit: 'count', source: text(r.source) || 'Health', meta: {} });
  }
  for (const s of out) { s.start_at = iso(s.start_at); s.end_at = iso(s.end_at); }

  const today = toIst(now.toISOString()).date;
  const days = Math.max(1, Math.min(90, Math.round(num(body?.days) ?? 3)));
  const dates = out.map((s) => toIst(s.start_at).date).sort();
  const from = dates.length && dates[0] < addDays(today, 1 - days) ? dates[0] : addDays(today, 1 - days);
  return { samples: out, bad, from, to: today };
}

// ---- workouts -> sessions ------------------------------------------------------------------------

/**
 * Merge workouts that are really one session recorded by two apps (Apple Workout and Heavy both
 * writing to Health). Two workouts are the same session when they come from different sources and
 * overlap for at least half of the shorter one, or start within 10 minutes of each other.
 * Returns sessions: { start, end, minutes, sources:[...], types:[...], date (IST) }.
 */
export function mergeWorkouts(samples, { minMinutes = 0 } = {}) {
  const ws = samples.filter((s) => s.type === 'workout')
    .map((s) => ({ s: Date.parse(s.start_at), e: Date.parse(s.end_at), src: s.source, type: s.meta?.workout_type ?? '', kcal: s.meta?.kcal ?? null }))
    .filter((x) => Number.isFinite(x.s) && Number.isFinite(x.e) && x.e >= x.s)
    .sort((a, b) => a.s - b.s);
  const sessions = [];
  for (const w of ws) {
    const hit = sessions.find((g) => {
      if (g.members.some((m) => m.src === w.src && m.s === w.s)) return true; // exact repeat
      if (g.sources.has(w.src)) return false;
      const overlap = Math.min(g.e, w.e) - Math.max(g.s, w.s);
      const shorter = Math.min(g.e - g.s, w.e - w.s);
      return Math.abs(g.s - w.s) <= 10 * 60000 || (shorter > 0 && overlap >= shorter / 2);
    });
    if (hit) {
      hit.s = Math.min(hit.s, w.s); hit.e = Math.max(hit.e, w.e);
      hit.sources.add(w.src); if (w.type) hit.types.add(w.type); hit.members.push(w);
      if (w.kcal !== null) hit.kcal = Math.max(hit.kcal ?? 0, w.kcal);
    } else {
      sessions.push({ s: w.s, e: w.e, sources: new Set([w.src]), types: new Set(w.type ? [w.type] : []), members: [w], kcal: w.kcal });
    }
  }
  return sessions
    .map((g) => ({
      start: new Date(g.s).toISOString(), end: new Date(g.e).toISOString(), minutes: Math.round((g.e - g.s) / 60000),
      sources: [...g.sources], types: [...g.types], kcal: g.kcal, date: toIst(new Date(g.s).toISOString()).date,
    }))
    .filter((x) => x.minutes >= minMinutes);
}

/** Map date -> { sessions, minutes }. */
export function trainingByDay(samples, opts) {
  const m = new Map();
  for (const s of mergeWorkouts(samples, opts)) {
    const cur = m.get(s.date) ?? { sessions: 0, minutes: 0, list: [] };
    cur.sessions++; cur.minutes += s.minutes; cur.list.push(s);
    m.set(s.date, cur);
  }
  return m;
}

// ---- sleep -> nights -----------------------------------------------------------------------------

/**
 * One night per evening. Asleep intervals (not "in bed", not "awake") from all sources are joined
 * when the gap between them is under an hour. The longest block that starts between 15:00 on date D
 * and 15:00 on D+1 is the night of D. A block under 3 hours is a nap and is ignored.
 * Returns Map date -> { start (minutes after D's midnight, may be over 1440), hours, startIso }.
 */
export function sleepNights(samples) {
  const iv = samples.filter((s) => s.type === 'sleep' && !['awake', 'in_bed'].includes(s.meta?.stage))
    .map((s) => [Date.parse(s.start_at), Date.parse(s.end_at)])
    .filter(([a, b]) => Number.isFinite(a) && Number.isFinite(b) && b > a)
    .sort((x, y) => x[0] - y[0]);
  // Union of overlapping intervals first (Watch and phone may both record), then blocks.
  const union = [];
  for (const [a, b] of iv) {
    const last = union[union.length - 1];
    if (last && a <= last[1]) last[1] = Math.max(last[1], b); else union.push([a, b]);
  }
  const blocks = [];
  for (const [a, b] of union) {
    const last = blocks[blocks.length - 1];
    if (last && a - last.e < 60 * 60000) { last.e = b; last.asleep += b - a; } else blocks.push({ s: a, e: b, asleep: b - a });
  }
  const nights = new Map();
  for (const b of blocks) {
    const hours = b.asleep / 3600000;
    if (hours < 3) continue;
    const st = toIst(new Date(b.s).toISOString());
    const date = st.minutes >= 15 * 60 ? st.date : addDays(st.date, -1);
    const start = st.minutes >= 15 * 60 ? st.minutes : st.minutes + 1440;
    const cur = nights.get(date);
    if (!cur || hours > cur.hours) nights.set(date, { start, hours: Math.round(hours * 10) / 10, startIso: new Date(b.s).toISOString() });
  }
  return nights;
}

/** Was the night of `date` asleep by the cutoff ("23:30"; a cutoff before 15:00 means after midnight)? */
export function asleepBy(night, cutoff = '23:30') {
  if (!night) return null;
  let c = hmToMin(cutoff) ?? 23 * 60 + 30;
  if (c < 15 * 60) c += 1440;
  return night.start <= c ? 1 : 0;
}

// ---- steps and body composition -------------------------------------------------------------------

export function stepsByDay(samples) {
  const m = new Map();
  for (const s of samples.filter((x) => x.type === 'steps')) {
    const d = toIst(s.start_at)?.date;
    if (d) m.set(d, Math.max(m.get(d) ?? 0, s.value));
  }
  return m;
}

/** The latest sample of a type on or before `to` (and on or after `from`), as {date, value, source}. */
export function latestSample(samples, type, from, to) {
  let best = null;
  for (const s of samples) {
    if (s.type !== type) continue;
    const d = toIst(s.start_at)?.date;
    if (!d || d < from || d > to) continue;
    if (!best || s.start_at > best.start_at) best = s;
  }
  return best ? { date: toIst(best.start_at).date, value: best.value, source: best.source } : null;
}

/** Did any Shortcut run cover a date range? runs: [{at, from, to}] */
export function covered(runs, from, to) {
  return (runs ?? []).some((r) => r.from <= to && r.to >= from);
}
