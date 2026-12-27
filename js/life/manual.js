// Everything the trackers need, typed in by hand: sleep, workouts, body measurements and steps.
// Pure functions. Each entry is a record of kind 'log' with a `metric` (logs without one belong to a
// season target and hold target_id + amount instead):
//   sleep     { date, minutes }                          one per day; date = the day you woke up
//   workout   { date, type, minutes, note }              any number per day
//   body      { date, body_fat, weight, lean_mass }      one per day; at least one value
//   steps     { date, count }                            one per day
// One-per-day entries use the id "<metric>:<date>", so saving a day again replaces it.

export const MANUAL = ['sleep', 'workout', 'body', 'steps'];
export const WORKOUT_TYPES = ['Strength', 'Running', 'Walking', 'Cycling', 'Swimming', 'Football', 'Yoga', 'Other'];
export const manualId = (metric, date) => `${metric}:${date}`;

/** '' -> null, "7,5" -> 7.5, anything that is not a number -> NaN. */
export function readNum(v) {
  const t = String(v ?? '').trim().replace(',', '.');
  return t === '' ? null : Number(t);
}

/** Hours + minutes boxes -> total minutes. "7.5" hours works too. NaN when unreadable. */
export function toMinutes(hours, mins) {
  const a = readNum(hours);
  const b = readNum(mins);
  if (a === null && b === null) return null;
  if (a < 0 || b < 0) return NaN;
  return Math.round((a ?? 0) * 60 + (b ?? 0));
}

/** 450 -> "7 h 30 min" */
export function fmtDuration(min) {
  const h = Math.floor(min / 60);
  const m = Math.round(min % 60);
  return [h ? `${h} h` : '', m || !h ? `${m} min` : ''].filter(Boolean).join(' ');
}

const BODY_RANGE = { body_fat: ['Body fat', 2, 70], weight: ['Weight', 20, 400], lean_mass: ['Lean mass', 10, 300] };

/** Check an entry before saving. Returns plain-English problems (empty = fine). */
export function checkManual(e, today) {
  const p = [];
  if (!/^\d{4}-\d{2}-\d{2}$/.test(e.date ?? '')) p.push('Pick a day.');
  else if (e.date > today) p.push('That day has not happened yet.');
  if (e.metric === 'sleep' && !(e.minutes > 0 && e.minutes <= 1440)) p.push('Enter how long you slept, up to 24 hours.');
  if (e.metric === 'workout' && !(e.minutes > 0 && e.minutes <= 1440)) p.push('Enter how many minutes it lasted.');
  if (e.metric === 'steps' && !(Number.isInteger(e.count) && e.count >= 0)) p.push('Enter the step count as a whole number.');
  if (e.metric === 'body') {
    const given = Object.keys(BODY_RANGE).filter((k) => e[k] !== null && e[k] !== undefined);
    if (!given.length) p.push('Enter at least one measurement.');
    for (const k of given) {
      const [label, lo, hi] = BODY_RANGE[k];
      if (!(e[k] >= lo && e[k] <= hi)) p.push(`${label} should be between ${lo} and ${hi}.`);
    }
  }
  return p;
}

/** One line describing an entry, e.g. "Running, 45 min". */
export function describeManual(e) {
  if (e.metric === 'sleep') return fmtDuration(e.minutes);
  if (e.metric === 'workout') return `${e.type || 'Workout'}, ${fmtDuration(e.minutes)}`;
  if (e.metric === 'steps') return `${Number(e.count).toLocaleString('en-IN')} steps`;
  if (e.metric === 'body') return [e.body_fat != null ? `${e.body_fat}% fat` : '', e.weight != null ? `${e.weight} kg` : '', e.lean_mass != null ? `${e.lean_mass} kg lean` : ''].filter(Boolean).join(' · ');
  return '';
}

/** Per-day lookups for the engine: sleep hours, steps, workouts; body measurements oldest first. */
export function manualDays(logs) {
  const sleep = new Map();
  const steps = new Map();
  const training = new Map();
  const body = [];
  for (const l of logs) {
    if (l.metric === 'sleep') sleep.set(l.date, (Number(l.minutes) || 0) / 60);
    else if (l.metric === 'steps') steps.set(l.date, Number(l.count) || 0);
    else if (l.metric === 'body') body.push(l);
    else if (l.metric === 'workout') {
      const cur = training.get(l.date) ?? { sessions: 0, minutes: 0 };
      cur.sessions++; cur.minutes += Number(l.minutes) || 0;
      training.set(l.date, cur);
    }
  }
  body.sort((a, b) => a.date.localeCompare(b.date));
  return { sleep, steps, training, body };
}

/** The latest entry holding `field` within [from, to], as { date, value }, or null. */
export function latestBody(body, field, from, to) {
  const hit = body.filter((b) => b[field] != null && b.date >= from && b.date <= to).pop();
  return hit ? { date: hit.date, value: Number(hit[field]) } : null;
}
