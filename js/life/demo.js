// Demo mode: the December season file, moved so that it started two weeks ago, plus made-up logs,
// task ticks and Apple Health samples. Generated on the phone; never sent anywhere.

import { templateToRecords } from './template.js';
import { addDays, weekStart, daysBetween, dateRange } from './dates.js';

let n = 0;
const id = () => `demo-${++n}`;

// A small deterministic random generator, so the demo looks the same every time.
function rng(seed) {
  let s = seed;
  return () => { s = (s * 1103515245 + 12345) % 2147483648; return s / 2147483648; };
}

const at = (date, hm) => new Date(`${date}T${hm}:00+05:30`).toISOString();
const plus = (iso, min) => new Date(Date.parse(iso) + min * 60000).toISOString();

export function buildDemo(tpl, today) {
  n = 0;
  const start = addDays(weekStart(today), -14);
  const shift = daysBetween(tpl.season.start, start);
  const moved = JSON.parse(JSON.stringify(tpl));
  moved.season.start = start;
  moved.season.end = addDays(tpl.season.end, shift);
  for (const g of moved.goals) for (const t of g.targets) for (const v of t.versions) v.effective_week = addDays(v.effective_week, shift);
  const recs = templateToRecords(moved, id);
  const rand = rng(7);
  const target = (name) => recs.find((r) => r.kind === 'target' && r.name === name);
  const gmat = target('Study minutes');
  const tasks = recs.filter((r) => r.kind === 'task');
  const days = dateRange(start, today);

  for (const d of days) {
    if (d === today) continue;
    if (rand() < 0.62) recs.push({ id: id(), kind: 'log', target_id: gmat.id, date: d, amount: [30, 45, 60, 60, 90, 120][Math.floor(rand() * 6)], note: '' });
    for (const t of tasks) {
      if (t.schedule.type === 'weekly') { if (d === addDays(weekStart(d), 5)) recs.push({ id: `${t.id}:${d}`, kind: 'task_done', task_id: t.id, date: d }); continue; }
      if (rand() < 0.75) recs.push({ id: `${t.id}:${d}`, kind: 'task_done', task_id: t.id, date: d });
    }
  }
  recs.push({ id: id(), kind: 'log', target_id: gmat.id, date: today, amount: 45, note: 'Quant, data sufficiency' });
  recs.push({ id: id(), kind: 'note', date: addDays(start, 5), text: 'Race day. 21K done in 2:04. Legs gone for two days.', goal_id: null });
  const now = new Date().toISOString();
  const records = {};
  for (const r of recs) records[r.id] = { ...r, created_at: now, updated_at: now, deleted: false };

  // Apple Health: gym mornings (some recorded twice: Watch and Heavy), runs, sleep, a body fat scan.
  const samples = [];
  for (const d of days) {
    if (d >= today) break;
    const wd = (daysBetween(start, d) % 7);
    if ([0, 2, 4].includes(wd) && rand() < 0.85) {
      const s = at(d, '07:00');
      samples.push({ type: 'workout', start_at: s, end_at: plus(s, 62), source: 'Heavy', value: 62, unit: 'min', meta: { workout_type: 'Strength' } });
      if (rand() < 0.7) samples.push({ type: 'workout', start_at: plus(s, 2), end_at: plus(s, 60), source: 'Apple Watch', value: 58, unit: 'min', meta: { workout_type: 'Traditional Strength Training' } });
    }
    if (wd === 5) { const s = at(d, '06:15'); samples.push({ type: 'workout', start_at: s, end_at: plus(s, 75), source: 'Apple Watch', value: 75, unit: 'min', meta: { workout_type: 'Running' } }); }
    const bed = ['22:55', '23:10', '23:20', '23:40', '00:15'][Math.floor(rand() * 5)];
    const nightDate = bed < '12:00' ? addDays(d, 1) : d;
    const s = at(nightDate, bed);
    samples.push({ type: 'sleep', start_at: s, end_at: plus(s, 410), source: 'Apple Watch', value: 410, unit: 'min', meta: { stage: 'core' } });
  }
  samples.push({ type: 'body_fat', start_at: at(addDays(start, 3), '09:00'), end_at: at(addDays(start, 3), '09:00'), source: 'InBody', value: 18.1, unit: '%', meta: {} });
  samples.push({ type: 'weight', start_at: at(addDays(start, 3), '09:00'), end_at: at(addDays(start, 3), '09:00'), source: 'InBody', value: 74.2, unit: 'kg', meta: {} });
  const runs = days.filter((d) => d < today).map((d) => ({ at: at(addDays(d, 1), '08:00'), from: addDays(d, -2), to: d }));
  return { records, health: { samples, runs }, fetchedAt: Date.now() };
}
