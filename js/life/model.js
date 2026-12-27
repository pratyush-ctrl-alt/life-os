// The Life OS data model: what each kind of record holds, defaults, and the rules for changing them.
// Pure functions. Every record is { id, kind, data, updated_at, deleted } in the database
// (table life_records, see supabase/life-schema.sql); here we work with { id, kind, ...data }.
//
// Kinds:
//   season          { name, start, end, status: 'draft'|'live', trackers: {food,training,sleep,body,steps}, counts_threshold }
//   goal            { season_id, name, bucket: 'main_quest'|'arc'|'routine', why, sort }
//   target          { goal_id, name, source: 'manual' | a tracker metric key, unit, presets: [30, 60] }
//   target_version  { target_id, effective_week, day_threshold, days_minimum, weekly_volume, direction, band_low, band_high, off, source?, reason, initial }
//   standard        { season_id, tracker, effective_week, ...same values (body: target, zero_at, direction), reason, initial }
//   weights         { season_id, effective_week, weights: {goals, food, training, sleep, body, steps, tasks}, floors: {...}, buckets: {main_quest, arc, routine}, reason, initial }
//   task            { season_id (null = every season), name, schedule: {type:'daily'|'days'|'weekly', days:[0..6]}, reminder_time, supports_goal_id, active, sort }
//   task_done       { task_id, date }                     id = task_id + ':' + date
//   log             { target_id, date, amount, note } for a season target, or { metric, date, ... } for
//                   sleep, workouts, body and steps (see manual.js)
//   checkin         { season_id, week_start, went_right, went_wrong, messed_up, completed_at, late, snapshot }   id = 'checkin:' + week_start
//   note            { date, text, goal_id }
//   settings        id 'settings': see DEFAULT_SETTINGS

import { addDays, weekStart, nextWeekStart, daysBetween, isYmd, hmToMin } from './dates.js';
import { BUCKETS } from './score.js';

export const KINDS = ['season', 'goal', 'target', 'target_version', 'standard', 'weights', 'task', 'task_done', 'log', 'checkin', 'note', 'settings'];

export const TRACKERS = ['food', 'training', 'sleep', 'body', 'steps'];
export const TRACKER_LABEL = { food: 'Food', training: 'Training', sleep: 'Sleep', body: 'Body composition', steps: 'Steps' };
export const COMPONENTS = ['goals', 'food', 'training', 'sleep', 'body', 'steps', 'tasks'];
export const COMPONENT_LABEL = { goals: 'Season goals', ...TRACKER_LABEL, tasks: 'Tasks' };

/** Metrics a target or a tracker standard can read. Each gives one number per day. */
export const METRICS = {
  'food.calorie_day': { label: 'Calories within target (day counts)', unit: 'days', tracker: 'food', boolean: true },
  'food.logged': { label: 'Food logged (day counts)', unit: 'days', tracker: 'food', boolean: true },
  'training.sessions': { label: 'Training sessions', unit: 'sessions', tracker: 'training' },
  'training.minutes': { label: 'Training minutes', unit: 'min', tracker: 'training' },
  'sleep.hours': { label: 'Hours slept', unit: 'h', tracker: 'sleep' },
  'steps.count': { label: 'Steps', unit: 'steps', tracker: 'steps' },
};
/** The metric each tracker's standard is scored on. Body composition is scored on its latest measurement instead. */
export const TRACKER_METRIC = { food: 'food.calorie_day', training: 'training.sessions', sleep: 'sleep.hours', steps: 'steps.count' };

export const DEFAULT_SETTINGS = {
  theme: 'system',
  // Weekly check-in: weekday (Mon 0 ... Sun 6) and time it becomes due; optional second reminder.
  checkin: { day: 6, time: '10:00', followup: '20:00' },
  push: { checkin: true, tasks: true, pace: true, pace_day: 3, pace_time: '19:00' },
};

export function mergeSettings(rec) {
  const s = structuredClone(DEFAULT_SETTINGS);
  for (const k of Object.keys(s)) {
    const v = rec?.[k];
    if (v && typeof v === 'object' && typeof s[k] === 'object') Object.assign(s[k], v);
    else if (v !== undefined && typeof s[k] !== 'object') s[k] = v;
  }
  return s;
}

export const DEFAULT_WEIGHTS = { goals: 40, food: 20, training: 20, sleep: 15, body: 5, steps: 0, tasks: 0 };
export const DEFAULT_FLOORS = { goals: 0, food: 5, training: 5, sleep: 5, body: 5, steps: 5, tasks: 0 };
export const DEFAULT_BUCKETS = { main_quest: 50, arc: 35, routine: 15 };

// ---- picking the record that applies ----------------------------------------------------------------

const byEff = (a, b) => a.effective_week.localeCompare(b.effective_week) || String(a.created_at ?? '').localeCompare(String(b.created_at ?? ''));

/** The version in force for the week starting `ws`: the latest with effective_week <= ws, else null. */
export function versionAt(versions, ws) {
  let best = null;
  for (const v of versions.slice().sort(byEff)) if (v.effective_week <= ws) best = v;
  return best;
}

/** Seasons that are switched on (not drafts). */
export const liveSeasons = (seasons) => seasons.filter((s) => s.status !== 'draft' && isYmd(s.start) && isYmd(s.end));

export function seasonForDate(seasons, date) {
  return liveSeasons(seasons).find((s) => s.start <= date && date <= s.end) ?? null;
}

/** The season a week belongs to: the one holding most of its days (a tie goes to the later season). */
export function seasonForWeek(seasons, ws) {
  let best = null;
  let bestDays = 0;
  const we = addDays(ws, 6);
  for (const s of liveSeasons(seasons)) {
    const from = s.start > ws ? s.start : ws;
    const to = s.end < we ? s.end : we;
    const n = to >= from ? daysBetween(from, to) + 1 : 0;
    if (n > bestDays || (n === bestDays && n > 0 && s.start > best.start)) { best = s; bestDays = n; }
  }
  return best;
}

/** The Monday-start weeks a season scores. */
export function seasonWeeks(season) {
  const out = [];
  for (let w = weekStart(season.start); w <= season.end; w = addDays(w, 7)) out.push(w);
  return out;
}

export const seasonState = (s, today) => (s.status === 'draft' ? 'draft' : today < s.start ? 'upcoming' : today > s.end ? 'past' : 'current');

// ---- rules for changes ---------------------------------------------------------------------------------

/**
 * The earliest week a new version may take effect. Changes made during a week start next week, so a
 * bad Tuesday cannot lower the bar; a draft, or a season that has not started yet, can be set up from
 * its first week. A target that is new (isNew) lowers no bar, so it may start this week.
 */
export function earliestEffectiveWeek(season, today, { isNew = false } = {}) {
  const first = weekStart(season.start);
  if (season.status === 'draft' || today < season.start) return first;
  return isNew ? weekStart(today) : nextWeekStart(today);
}

/** The first of a month and its last day, for a new season: this month in its first week, else the next. */
export function suggestSeasonDates(today) {
  let [y, m, d] = today.split('-').map(Number);
  if (d > 7) { m++; if (m > 12) { m = 1; y++; } }
  const start = `${y}-${String(m).padStart(2, '0')}-01`;
  const end = new Date(Date.UTC(y, m, 0)).toISOString().slice(0, 10);
  return { start, end, name: `${MONTHS_LONG[m - 1]} ${y}` };
}
const MONTHS_LONG = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];

// ---- clearing ------------------------------------------------------------------------------------------

/** A season and everything that only makes sense with it. Every-season tasks and tracker logs stay. */
export function seasonRecords(season, all) {
  const ids = new Set([season.id]);
  const add = (kind, key) => { for (const r of all) if (r.kind === kind && ids.has(r[key])) ids.add(r.id); };
  add('goal', 'season_id'); add('target', 'goal_id'); add('target_version', 'target_id'); add('log', 'target_id');
  add('standard', 'season_id'); add('weights', 'season_id'); add('checkin', 'season_id');
  add('task', 'season_id'); add('task_done', 'task_id');
  return all.filter((r) => ids.has(r.id));
}
/** What "Start fresh" clears: everything set up or logged in Life OS except the app's own settings. */
export const freshStartRecords = (all) => all.filter((r) => r.kind !== 'settings');

/** Check weights before saving. Returns a list of plain-English problems (empty = fine). */
export function checkWeights(weights, floors, trackersOn) {
  const problems = [];
  let total = 0;
  for (const c of COMPONENTS) {
    const w = Number(weights?.[c] ?? 0);
    if (!Number.isFinite(w) || w < 0) { problems.push(`${COMPONENT_LABEL[c]} needs a weight of 0 or more.`); continue; }
    const on = c === 'goals' || c === 'tasks' || trackersOn?.[c];
    if (!on && w > 0) problems.push(`${COMPONENT_LABEL[c]} is switched off this season, so its weight must be 0.`);
    if (on && c !== 'goals' && c !== 'tasks' && w < Number(floors?.[c] ?? 0)) problems.push(`${COMPONENT_LABEL[c]} must keep at least its floor of ${floors[c]}.`);
    total += w;
  }
  if (Math.round(total * 100) / 100 !== 100) problems.push(`The weights add up to ${Math.round(total * 100) / 100}, not 100.`);
  return problems;
}

export function checkBuckets(buckets) {
  const total = BUCKETS.reduce((a, b) => a + (Number(buckets?.[b]) || 0), 0);
  return total > 0 ? [] : ['At least one bucket needs a weight above 0.'];
}

/**
 * Check a new target version against the one it replaces. Returns problems (empty = fine).
 * The Main quest can be reduced but never set to zero or switched off, and any change needs a reason
 * (except the first version, set up with the target).
 */
export function checkVersion(next, prev, { isMainQuest = false, initial = false } = {}) {
  const problems = [];
  const n = (x) => Number(x) || 0;
  if (!initial && !String(next.reason ?? '').trim()) problems.push('Give a reason for the change.');
  if (!isYmd(next.effective_week)) problems.push('Pick the week it starts.');
  if (!next.off && n(next.days_minimum) <= 0 && n(next.weekly_volume) <= 0) problems.push('Set a days minimum, a weekly volume, or both.');
  if (n(next.days_minimum) > 7) problems.push('A week has only 7 days.');
  if (isMainQuest) {
    if (next.off) problems.push('The Main quest cannot be switched off. Reduce it instead.');
    if (prev && n(prev.days_minimum) > 0 && n(next.days_minimum) <= 0) problems.push('The Main quest days minimum can be reduced but not set to zero.');
    if (prev && n(prev.weekly_volume) > 0 && n(next.weekly_volume) <= 0) problems.push('The Main quest weekly volume can be reduced but not set to zero.');
  }
  return problems;
}

export function checkSeason(season, others) {
  const problems = [];
  if (!String(season.name ?? '').trim()) problems.push('The season needs a name.');
  if (!isYmd(season.start) || !isYmd(season.end)) problems.push('Pick a start and an end date.');
  else if (season.end < season.start) problems.push('The end date is before the start date.');
  else if (season.status !== 'draft') {
    for (const o of liveSeasons(others)) {
      if (o.id === season.id) continue;
      if (season.start <= o.end && o.start <= season.end) problems.push(`The dates overlap "${o.name}" (${o.start} to ${o.end}). Only one season can run at a time.`);
    }
  }
  return problems;
}

export function checkTask(task) {
  const problems = [];
  if (!String(task.name ?? '').trim()) problems.push('The task needs a name.');
  if (task.reminder_time && hmToMin(task.reminder_time) === null) problems.push('Reminder time should look like 22:30.');
  if (task.schedule?.type === 'days' && !(task.schedule.days ?? []).length) problems.push('Pick at least one day.');
  return problems;
}

// ---- new season from the last one -------------------------------------------------------------------------

/**
 * A draft copy of a season's setup: goals, targets (their latest values become the first version),
 * tracker standards, weights and season-only tasks. Ids come from `newId`. Returns a list of records.
 */
export function copySeason(src, all, { name, start, end, newId }) {
  const ws = weekStart(start);
  const lastWeek = weekStart(src.end);
  const out = [];
  const season = { id: newId(), kind: 'season', name, start, end, status: 'draft', trackers: { ...src.trackers }, counts_threshold: src.counts_threshold ?? 80 };
  out.push(season);
  const goalMap = new Map();
  for (const g of all.filter((r) => r.kind === 'goal' && r.season_id === src.id)) {
    const id = newId();
    goalMap.set(g.id, id);
    out.push({ ...strip(g), id, season_id: season.id });
    for (const t of all.filter((r) => r.kind === 'target' && r.goal_id === g.id)) {
      const tid = newId();
      out.push({ ...strip(t), id: tid, goal_id: id });
      const v = versionAt(all.filter((r) => r.kind === 'target_version' && r.target_id === t.id), lastWeek);
      if (v) out.push({ ...strip(v), id: newId(), target_id: tid, effective_week: ws, reason: `Copied from ${src.name}`, initial: true });
    }
  }
  for (const tr of TRACKERS) {
    const v = versionAt(all.filter((r) => r.kind === 'standard' && r.season_id === src.id && r.tracker === tr), lastWeek);
    if (v) out.push({ ...strip(v), id: newId(), season_id: season.id, effective_week: ws, reason: `Copied from ${src.name}`, initial: true });
  }
  const w = versionAt(all.filter((r) => r.kind === 'weights' && r.season_id === src.id), lastWeek);
  if (w) out.push({ ...strip(w), id: newId(), season_id: season.id, effective_week: ws, reason: `Copied from ${src.name}`, initial: true });
  for (const t of all.filter((r) => r.kind === 'task' && r.season_id === src.id)) {
    out.push({ ...strip(t), id: newId(), season_id: season.id, supports_goal_id: goalMap.get(t.supports_goal_id) ?? null });
  }
  return out;
}
const strip = (r) => { const { updated_at, created_at, deleted, ...rest } = r; return rest; };
