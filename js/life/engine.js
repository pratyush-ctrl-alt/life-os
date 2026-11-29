// The Life Score engine: from stored records (seasons, goals, targets, versions, logs, tasks), the
// calorie tracker's entries and Apple Health samples to one scored week. Pure functions, used by the
// app and by the Cloudflare Worker (for the mid-week pace nudge).
//
// Nothing is stored: scores are always worked out again from the rows, using the versions that
// applied in each week, so changing a target never rewrites a past week.

import { addDays, weekDays, weekStart } from './dates.js';
import { scoreWeek, combine, seasonGoalsScore, bodyScore, avg, BUCKETS } from './score.js';
import { trainingByDay, sleepNights, asleepBy, stepsByDay, latestSample, covered } from './health.js';
import { doneSet, weekTasks } from './tasks.js';
import {
  versionAt, seasonForWeek, mergeSettings, TRACKERS, TRACKER_METRIC, METRICS, COMPONENTS,
  DEFAULT_WEIGHTS, DEFAULT_FLOORS, DEFAULT_BUCKETS,
} from './model.js';

const group = (list, key) => {
  const m = new Map();
  for (const x of list) { const k = x[key]; if (!m.has(k)) m.set(k, []); m.get(k).push(x); }
  return m;
};

/**
 * Build the lookup tables once.
 *   records: [{ id, kind, ...data }] (deleted ones are ignored)
 *   food:    { entries: [calorie tracker entries], settings: { calorie_target, calorie_band_pct } }
 *   health:  { samples: [...], runs: [{ at, from, to }] }
 */
export function buildContext({ records = [], food = { entries: [], settings: {} }, health = { samples: [], runs: [] }, today }) {
  const live = records.filter((r) => !r.deleted);
  const of = (k) => live.filter((r) => r.kind === k);
  const settings = mergeSettings(of('settings').find((r) => r.id === 'settings'));

  const logs = new Map(); // target_id -> Map(date -> total)
  for (const l of of('log')) {
    if (!logs.has(l.target_id)) logs.set(l.target_id, new Map());
    const m = logs.get(l.target_id);
    m.set(l.date, (m.get(l.date) ?? 0) + (Number(l.amount) || 0));
  }
  const foodDays = new Map();
  for (const e of food.entries ?? []) {
    if (e.deleted) continue;
    const cur = foodDays.get(e.date) ?? { kcal: 0, n: 0 };
    cur.kcal += Number(e.kcal) || 0; cur.n++;
    foodDays.set(e.date, cur);
  }
  const samples = health.samples ?? [];
  return {
    today,
    settings,
    records: live,
    seasons: of('season'),
    goals: of('goal').sort((a, b) => (a.sort ?? 0) - (b.sort ?? 0) || a.name.localeCompare(b.name)),
    targets: of('target'),
    versions: group(of('target_version'), 'target_id'),
    standards: of('standard'),
    weights: of('weights'),
    tasks: of('task').sort((a, b) => (a.sort ?? 0) - (b.sort ?? 0)),
    done: doneSet(of('task_done')),
    logs,
    overrides: new Map(of('override').map((o) => [`${o.metric}:${o.date}`, Number(o.value)])),
    checkins: new Map(of('checkin').map((c) => [c.week_start, c])),
    notes: of('note'),
    foodDays,
    foodSettings: food.settings ?? {},
    samples,
    runs: health.runs ?? [],
    training: trainingByDay(samples, { minMinutes: Number(settings.health.min_workout_min) || 0 }),
    nights: sleepNights(samples),
    steps: stepsByDay(samples),
  };
}

const isHealthMetric = (m) => /^(training|sleep|steps)\./.test(m);

/** One day's value for a metric (null = no data). */
export function dayValue(ctx, metric, date, targetId = null) {
  if (date > ctx.today) return null;
  const ov = ctx.overrides.get(`${metric}:${date}`);
  if (ov !== undefined && Number.isFinite(ov)) return ov;
  if (metric === 'manual') return ctx.logs.get(targetId)?.get(date) ?? 0;
  if (metric === 'food.logged') return ctx.foodDays.has(date) ? 1 : 0;
  if (metric === 'food.calorie_day') {
    const d = ctx.foodDays.get(date);
    if (!d) return 0;
    const t = Number(ctx.foodSettings.calorie_target) || 0;
    const band = Number(ctx.foodSettings.calorie_band_pct ?? 10);
    return t > 0 && Math.abs(d.kcal - t) <= (t * band) / 100 ? 1 : 0;
  }
  if (isHealthMetric(metric) && !covered(ctx.runs, date, date)) return null;
  if (metric === 'training.sessions') return ctx.training.get(date)?.sessions ?? 0;
  if (metric === 'training.minutes') return ctx.training.get(date)?.minutes ?? 0;
  if (metric === 'sleep.asleep_by') return asleepBy(ctx.nights.get(date), ctx.settings.health.sleep_cutoff);
  if (metric === 'sleep.hours') return ctx.nights.get(date)?.hours ?? null;
  if (metric === 'steps.count') return ctx.steps.get(date) ?? 0;
  return null;
}

/** Does a health metric have any synced data for the elapsed part of these days? */
function healthHasData(ctx, metric, dates) {
  if (!isHealthMetric(metric)) return true;
  const elapsed = dates.filter((d) => d <= ctx.today);
  if (!elapsed.length) return true; // nothing elapsed yet: nothing is missing
  return covered(ctx.runs, elapsed[0], elapsed[elapsed.length - 1]);
}

const seasonDates = (season, ws) => weekDays(ws).filter((d) => d >= season.start && d <= season.end);

export function weightsAt(ctx, season, ws) {
  const v = versionAt(ctx.weights.filter((w) => w.season_id === season.id), ws);
  return {
    weights: { ...DEFAULT_WEIGHTS, ...(v?.weights ?? {}) },
    floors: { ...DEFAULT_FLOORS, ...(v?.floors ?? {}) },
    buckets: { ...DEFAULT_BUCKETS, ...(v?.buckets ?? {}) },
    version: v,
  };
}

export const standardAt = (ctx, season, tracker, ws) => versionAt(ctx.standards.filter((s) => s.season_id === season.id && s.tracker === tracker), ws);

/** Score one target for a week. Returns null when the target has no version in force or is off. */
export function scoreTarget(ctx, target, ws, season) {
  const version = versionAt(ctx.versions.get(target.id) ?? [], ws);
  if (!version || version.off) return { target, version, result: null, off: !!version?.off };
  const metric = version.source || target.source || 'manual';
  const dates = seasonDates(season, ws);
  if (!healthHasData(ctx, metric, dates)) return { target, version, metric, result: null, noData: true, days: dates.map((date) => ({ date, value: null })) };
  const days = dates.map((date) => ({ date, value: dayValue(ctx, metric, date, target.id) }));
  return { target, version, metric, days, result: scoreWeek(days, version, ctx.today) };
}

/** Score the whole week starting `ws`. */
export function scoreWeekFull(ctx, ws) {
  const season = seasonForWeek(ctx.seasons, ws);
  const we = addDays(ws, 6);
  if (!season) return { ws, we, season: null };
  const dates = seasonDates(season, ws);
  const inProgress = ctx.today >= ws && ctx.today <= we;
  const future = ctx.today < ws;

  // Season goals
  const goals = ctx.goals.filter((g) => g.season_id === season.id).map((goal) => {
    const targets = ctx.targets.filter((t) => t.goal_id === goal.id).map((t) => scoreTarget(ctx, t, ws, season));
    const score = avg(targets.map((t) => t.result?.score ?? null));
    return { goal, targets, score };
  });
  const { weights, floors, buckets, version: weightsVersion } = weightsAt(ctx, season, ws);
  const sg = seasonGoalsScore(goals.map((g) => ({ bucket: g.goal.bucket, score: g.score })), buckets);
  const main = goals.filter((g) => g.goal.bucket === 'main_quest');
  const mainTargets = main.flatMap((g) => g.targets).filter((t) => t.result);
  const mainDaysMet = mainTargets.length > 0 && mainTargets.every((t) => t.result.daysMinMet);

  // Trackers
  const trackers = {};
  for (const tr of TRACKERS) {
    if (!season.trackers?.[tr]) { trackers[tr] = { tracker: tr, on: false, score: null }; continue; }
    const std = standardAt(ctx, season, tr, ws);
    if (!std) { trackers[tr] = { tracker: tr, on: true, score: null, noStandard: true }; continue; }
    if (tr === 'body') {
      const scan = latestSample(ctx.samples, 'body_fat', season.start, we < ctx.today ? we : ctx.today);
      trackers[tr] = { tracker: tr, on: true, standard: std, scan, score: scan ? bodyScore(scan.value, std) : null, noData: !scan };
      continue;
    }
    const metric = TRACKER_METRIC[tr];
    if (!healthHasData(ctx, metric, dates)) { trackers[tr] = { tracker: tr, on: true, standard: std, metric, score: null, noData: true }; continue; }
    const days = dates.map((date) => ({ date, value: dayValue(ctx, metric, date) }));
    const result = scoreWeek(days, std, ctx.today);
    trackers[tr] = { tracker: tr, on: true, standard: std, metric, days, result, score: result?.score ?? null };
  }

  // Tasks
  const tasks = weekTasks(ctx.tasks, dates, season, ctx.done, ctx.today);

  const parts = COMPONENTS.map((c) => ({
    key: c, weight: Number(weights[c]) || 0,
    score: c === 'goals' ? sg.score : c === 'tasks' ? tasks.score : trackers[c]?.score ?? null,
  }));
  const life = combine(parts);
  const threshold = Number(season.counts_threshold ?? 80) / 100;
  const counts = !future && mainDaysMet && sg.score !== null && sg.score >= threshold - 1e-9;

  return {
    ws, we, season, dates, inProgress, future,
    goals, seasonGoals: sg, mainDaysMet, counts, threshold,
    trackers, tasks, weights, floors, buckets, weightsVersion,
    parts, life, score: life.score,
    checkin: ctx.checkins.get(ws) ?? null,
  };
}

/** Life Score for every week from `from` to `to` (Monday starts), oldest first. */
export function scoreRange(ctx, fromWs, toWs) {
  const out = [];
  for (let w = weekStart(fromWs); w <= toWs; w = addDays(w, 7)) out.push(scoreWeekFull(ctx, w));
  return out;
}

/**
 * Markers for the trend line: weeks where a target, standard or weights version took effect (with
 * its reason), and weeks with a check-in.
 */
export function changeMarkers(ctx) {
  const out = [];
  const tName = new Map(ctx.targets.map((t) => [t.id, t.name]));
  for (const [tid, vs] of ctx.versions) {
    for (const v of vs) if (!v.initial) out.push({ ws: v.effective_week, kind: 'target', label: tName.get(tid) ?? 'Target', reason: v.reason ?? '', record: v });
  }
  for (const s of ctx.standards) if (!s.initial) out.push({ ws: s.effective_week, kind: 'standard', label: `${s.tracker} standard`, reason: s.reason ?? '', record: s });
  for (const w of ctx.weights) if (!w.initial) out.push({ ws: w.effective_week, kind: 'weights', label: 'Weights', reason: w.reason ?? '', record: w });
  for (const c of ctx.checkins.values()) if (c.completed_at) out.push({ ws: c.week_start, kind: 'checkin', label: 'Check-in', reason: c.went_right || c.went_wrong || '', record: c });
  return out.sort((a, b) => a.ws.localeCompare(b.ws));
}

/** Health sync freshness. */
export function syncState(ctx, now = Date.now()) {
  const last = ctx.runs.reduce((a, r) => (r.at > a ? r.at : a), '');
  const hours = last ? (now - Date.parse(last)) / 3600000 : null;
  return { last: last || null, hours, stale: hours === null || hours > Number(ctx.settings.health.stale_hours || 36) };
}

/** Targets behind pace for the week in progress (for the mid-week nudge). */
export function behindPace(week, today) {
  if (!week?.season || !week.inProgress) return [];
  const elapsed = week.dates.filter((d) => d <= today).length;
  const share = week.dates.length ? elapsed / week.dates.length : 0;
  const out = [];
  for (const g of week.goals) {
    for (const t of g.targets) {
      const r = t.result;
      if (!r || r.status === 'met') continue;
      const daysBehind = r.daysMin > 0 && r.daysHit < Math.floor(r.daysMin * share);
      const volBehind = r.volume > 0 && t.version?.direction !== 'at_most' && r.total < r.volume * share * 0.8;
      if (daysBehind || volBehind) out.push({ goal: g.goal, target: t.target, result: r });
    }
  }
  return out;
}

export { BUCKETS };

/**
 * Which weekly check-in is open right now, if any.
 *   now: istParts(...) -> { date, minutes }
 * The check-in for a week opens on its day and time (default Sunday 10:00). It stays open until it is
 * done; once the next week's opens, the older one is dropped from Home (it can still be filled in from
 * the Season timeline). Done after its day has ended = late.
 * Returns { ws, late, dueDate } or null.
 */
export function checkinDue(ctx, now) {
  const day = Number(ctx.settings.checkin.day ?? 6);
  const [hh, mm] = String(ctx.settings.checkin.time ?? '10:00').split(':').map(Number);
  const opensAt = (ws) => ({ date: addDays(ws, day), min: (hh || 0) * 60 + (mm || 0) });
  const isOpen = (ws) => { const o = opensAt(ws); return now.date > o.date || (now.date === o.date && now.minutes >= o.min); };
  const ws = weekStart(now.date);
  for (const w of [ws, addDays(ws, -7)]) {
    if (!isOpen(w)) continue;
    if (!seasonForWeek(ctx.seasons, w)) return null;
    if (ctx.checkins.get(w)?.completed_at) return null;
    const dueDate = opensAt(w).date;
    return { ws: w, late: now.date > dueDate, dueDate };
  }
  return null;
}
