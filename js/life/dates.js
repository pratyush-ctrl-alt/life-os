// Week and time maths for the Life OS. Pure functions on 'YYYY-MM-DD' strings.
//
// Weeks run Monday to Sunday. Weekdays are numbered Monday = 0 ... Sunday = 6 everywhere in js/life.
// All arithmetic is done in UTC on calendar dates, so it gives the same answer on the phone and in
// the Cloudflare Worker (which runs in UTC). "Now" is turned into IST (Asia/Kolkata, UTC+5:30, no
// daylight saving) with istParts().

export const IST_OFFSET_MIN = 330;
export const WEEKDAYS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
export const WEEKDAYS_LONG = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'];
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

const pad = (n) => String(n).padStart(2, '0');
export const isYmd = (s) => /^\d{4}-\d{2}-\d{2}$/.test(String(s ?? ''));

function utc(s) {
  const [y, m, d] = s.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d));
}
const fromUtc = (d) => `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}`;

export function addDays(s, n) {
  const d = utc(s);
  d.setUTCDate(d.getUTCDate() + n);
  return fromUtc(d);
}
/** Whole days from a to b (b - a). */
export const daysBetween = (a, b) => Math.round((utc(b) - utc(a)) / 86400000);
/** Monday = 0 ... Sunday = 6. */
export const weekday = (s) => (utc(s).getUTCDay() + 6) % 7;
export const weekStart = (s) => addDays(s, -weekday(s));
export const weekEnd = (s) => addDays(weekStart(s), 6);
export const weekDays = (ws) => Array.from({ length: 7 }, (_, i) => addDays(ws, i));
export const nextWeekStart = (s) => addDays(weekStart(s), 7);

/** Monday starts of every week that overlaps [from, to], oldest first. */
export function weeksOverlapping(from, to) {
  const out = [];
  for (let w = weekStart(from); w <= to; w = addDays(w, 7)) out.push(w);
  return out;
}

/** Dates from a to b inclusive. */
export function dateRange(a, b) {
  const out = [];
  for (let d = a; d <= b; d = addDays(d, 1)) out.push(d);
  return out;
}

/** "HH:MM" -> minutes after midnight, or null. */
export function hmToMin(t) {
  const m = /^(\d{1,2}):(\d{2})$/.exec(String(t ?? '').trim());
  if (!m) return null;
  const h = Number(m[1]);
  const min = Number(m[2]);
  return h < 24 && min < 60 ? h * 60 + min : null;
}
export const minToHm = (m) => `${pad(Math.floor((((m % 1440) + 1440) % 1440) / 60))}:${pad((((m % 1440) + 1440) % 1440) % 60)}`;

/** Current IST date, time and weekday. `now` is a Date (default: now). */
export function istParts(now = new Date()) {
  const d = new Date(now.getTime() + IST_OFFSET_MIN * 60000);
  const date = fromUtc(d);
  const minutes = d.getUTCHours() * 60 + d.getUTCMinutes();
  return { date, minutes, time: minToHm(minutes), weekday: weekday(date) };
}

/**
 * An ISO timestamp (any offset, e.g. Shortcuts' "2026-11-29T23:10:00+05:30") as an IST calendar
 * date and minutes after that date's midnight. Returns null for anything unparseable.
 */
export function toIst(iso) {
  const t = Date.parse(String(iso ?? ''));
  if (!Number.isFinite(t)) return null;
  const p = istParts(new Date(t));
  return { date: p.date, minutes: p.minutes, ms: t };
}

export function fmtDay(s) {
  const d = utc(s);
  return `${WEEKDAYS[weekday(s)]} ${d.getUTCDate()} ${MONTHS[d.getUTCMonth()]}`;
}
export function fmtDM(s) {
  const d = utc(s);
  return `${d.getUTCDate()} ${MONTHS[d.getUTCMonth()]}`;
}
/** "30 Nov – 6 Dec" */
export const fmtWeek = (ws) => `${fmtDM(ws)} – ${fmtDM(addDays(ws, 6))}`;
export function fmtDMY(s) {
  const d = utc(s);
  return `${d.getUTCDate()} ${MONTHS[d.getUTCMonth()]} ${d.getUTCFullYear()}`;
}
