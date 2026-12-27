// Demo mode: the sample season (seed/demo-season.json), moved so that it started two weeks ago, plus
// made-up entries of every kind you can log by hand. Generated on the phone; never sent anywhere.

import { templateToRecords } from './template.js';
import { manualId } from './manual.js';
import { addDays, weekStart, daysBetween, dateRange, weekday } from './dates.js';

// A small deterministic random generator, so the demo looks the same every time.
function rng(seed) {
  let s = seed;
  return () => { s = (s * 1103515245 + 12345) % 2147483648; return s / 2147483648; };
}

export function buildDemo(tpl, today) {
  let n = 0;
  const id = () => `demo-${++n}`;
  const rand = rng(7);
  const pick = (list) => list[Math.floor(rand() * list.length)];
  const start = addDays(weekStart(today), -14);
  const recs = templateToRecords(tpl, id, { start, end: addDays(start, daysBetween(tpl.season.start, tpl.season.end)) });
  const target = recs.find((r) => r.kind === 'target' && r.source === 'manual');
  const tasks = recs.filter((r) => r.kind === 'task');
  const log = (rec) => recs.push({ kind: 'log', ...rec });

  for (const date of dateRange(start, today)) {
    log({ id: manualId('sleep', date), metric: 'sleep', date, minutes: pick([375, 405, 420, 440, 450, 480]) });
    if (date === today) continue; // the rest of today is yours to fill in
    if (rand() < 0.62) log({ id: id(), target_id: target.id, date, amount: pick([30, 45, 60, 90]), note: '' });
    const wd = weekday(date);
    if ([0, 2, 4].includes(wd) && rand() < 0.85) log({ id: id(), metric: 'workout', date, type: 'Strength', minutes: 60, note: '' });
    if (wd === 5) log({ id: id(), metric: 'workout', date, type: 'Running', minutes: 45, note: '' });
    for (const t of tasks) {
      const due = t.schedule.type === 'weekly' ? wd === 5 : rand() < 0.75;
      if (due) recs.push({ id: `${t.id}:${date}`, kind: 'task_done', task_id: t.id, date });
    }
  }
  const scan = addDays(start, 3);
  log({ id: manualId('body', scan), metric: 'body', date: scan, body_fat: 20, weight: 70, lean_mass: null });
  recs.push({ id: id(), kind: 'note', date: addDays(start, 5), text: 'Sample note. Anything you add in Demo mode stays on this phone.', goal_id: null });

  const now = new Date().toISOString();
  return { records: Object.fromEntries(recs.map((r) => [r.id, { ...r, created_at: now, updated_at: now, deleted: false }])), fetchedAt: Date.now() };
}
