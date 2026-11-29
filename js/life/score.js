// The one weekly scoring function, and the roll-ups built on it. Pure functions.
//
// Every target and every tracker standard is scored the same way:
//   days term   = days that hit the day threshold / days minimum      (capped at 100%)
//   volume term = the week's total / the weekly volume                 (capped at 100%)
//   score       = the average of the terms that apply (a days-only target uses just the days term)
// Example: GMAT on 3 days, 360 min, against 4 days and 420 min -> (75% + 86%) / 2 = 80%.

/**
 * A version (or standard) holds:
 *   day_threshold   amount that makes a day count (e.g. 60 minutes); default 1
 *   days_minimum    days the week needs (e.g. 4); 0 or empty = no days term
 *   weekly_volume   total for the week (e.g. 420); 0 or empty = no volume term
 *   direction       'at_least' (default), 'at_most', or 'band' (band_low..band_high)
 *   off             true = this target is switched off for the week
 */
export function normVersion(v = {}) {
  const num = (x, d = null) => (x === '' || x === null || x === undefined || !Number.isFinite(Number(x)) ? d : Number(x));
  return {
    day_threshold: num(v.day_threshold, 1),
    days_minimum: num(v.days_minimum, 0),
    weekly_volume: num(v.weekly_volume, 0),
    direction: ['at_least', 'at_most', 'band'].includes(v.direction) ? v.direction : 'at_least',
    band_low: num(v.band_low),
    band_high: num(v.band_high),
    off: !!v.off,
  };
}

/** Does one day's value make the day count? */
export function dayHits(value, v) {
  if (value === null || value === undefined || !Number.isFinite(value)) return false;
  if (v.direction === 'at_most') return value <= v.day_threshold;
  if (v.direction === 'band') return (v.band_low === null || value >= v.band_low) && (v.band_high === null || value <= v.band_high);
  return value >= v.day_threshold && value > 0;
}

const cap = (x) => Math.max(0, Math.min(1, x));

/**
 * Score one week.
 *   days:    [{ date, value }] for the days of the week that are inside the season (value may be null)
 *   version: a target version or tracker standard
 *   today:   'YYYY-MM-DD'; days after it are "still to come"
 * A week cut short by a season boundary scales its days minimum and volume by days-in-season / 7
 * (days rounded up).
 * Returns null when the version is off.
 */
export function scoreWeek(days, version, today = '9999-12-31') {
  const v = normVersion(version);
  if (v.off) return null;
  const scale = days.length / 7;
  const daysMin = v.days_minimum > 0 ? Math.max(1, Math.ceil(v.days_minimum * scale - 1e-9)) : 0;
  const volume = v.weekly_volume > 0 ? v.weekly_volume * scale : 0;

  const hits = days.map((d) => dayHits(d.value, v));
  const daysHit = hits.filter(Boolean).length;
  const total = days.reduce((a, d) => a + (Number.isFinite(d.value) ? d.value : 0), 0);
  const remaining = days.filter((d) => d.date > today).length;
  const inProgress = remaining > 0 || days.some((d) => d.date === today);

  const terms = [];
  let dayTerm = null;
  let volTerm = null;
  if (daysMin > 0) { dayTerm = cap(daysHit / daysMin); terms.push(dayTerm); }
  if (volume > 0) {
    volTerm = v.direction === 'at_most' ? (total <= volume ? 1 : cap(volume / total)) : cap(total / volume);
    terms.push(volTerm);
  }
  // Neither term set: score the share of days that hit.
  const score = terms.length ? terms.reduce((a, b) => a + b, 0) / terms.length : (days.length ? daysHit / days.length : 0);

  let status;
  if (score >= 0.9999) status = 'met';
  else if (inProgress) status = 'to_go';
  else status = 'missed';

  return {
    score, dayTerm, volTerm, daysHit, daysMin, total, volume, hits, remaining, inProgress, status,
    daysToGo: Math.max(0, daysMin - daysHit),
    volumeToGo: v.direction === 'at_most' ? 0 : Math.max(0, volume - total),
    daysMinMet: daysMin === 0 || daysHit >= daysMin,
  };
}

/**
 * Weighted average that skips missing parts and shares their weight out proportionally.
 * parts: [{ key, weight, score }] where score is 0..1 or null (no data / not applicable).
 * Returns { score (0..1, or null if nothing had data), used: [keys], skipped: [keys], effective: {key: share} }.
 */
export function combine(parts) {
  const used = parts.filter((p) => p.weight > 0 && p.score !== null && p.score !== undefined && Number.isFinite(p.score));
  const skipped = parts.filter((p) => p.weight > 0 && !used.includes(p)).map((p) => p.key);
  const total = used.reduce((a, p) => a + p.weight, 0);
  if (!total) return { score: null, used: [], skipped, effective: {} };
  const effective = {};
  for (const p of used) effective[p.key] = p.weight / total;
  return { score: used.reduce((a, p) => a + p.score * p.weight, 0) / total, used: used.map((p) => p.key), skipped, effective };
}

export const avg = (xs) => {
  const v = xs.filter((x) => x !== null && x !== undefined && Number.isFinite(x));
  return v.length ? v.reduce((a, b) => a + b, 0) / v.length : null;
};

export const BUCKETS = ['main_quest', 'arc', 'routine'];
export const BUCKET_LABEL = { main_quest: 'Main quest', arc: 'Arc', routine: 'Routine' };

/**
 * Season goals score: bucket weights (Main quest 50, Arcs 35, Routines 15 by default) shared equally
 * among the goals in each bucket. A bucket with no scored goal drops out and the others rescale.
 * goals: [{ bucket, score }] (score null = no active target this week)
 */
export function seasonGoalsScore(goals, buckets) {
  const parts = BUCKETS.map((b) => ({ key: b, weight: Number(buckets?.[b]) || 0, score: avg(goals.filter((g) => g.bucket === b).map((g) => g.score)) }));
  return combine(parts);
}

/** Body composition: full marks at or under the target, falling to zero at `zero_at` (linear). */
export function bodyScore(value, standard) {
  if (value === null || value === undefined || !Number.isFinite(value)) return null;
  const target = Number(standard?.target);
  const zero = Number(standard?.zero_at);
  if (!Number.isFinite(target)) return null;
  const atMost = (standard?.direction ?? 'at_most') === 'at_most';
  if (atMost ? value <= target : value >= target) return 1;
  if (!Number.isFinite(zero) || zero === target) return 0;
  return cap((zero - value) / (zero - target));
}

/** 0.8036 -> 80 */
export const pct = (x) => (x === null || x === undefined ? null : Math.round(x * 100));
