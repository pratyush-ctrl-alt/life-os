// Recurring tasks: which are due when, and how many were done. Pure functions.
// schedule: { type: 'daily' } | { type: 'days', days: [0..6] (Mon 0 ... Sun 6) } | { type: 'weekly' }
// A weekly task is due once per week and is done when it is ticked on any day of that week.

import { weekday, weekStart, addDays, WEEKDAYS } from './dates.js';

export const taskDoneId = (taskId, date) => `${taskId}:${date}`;

/** Is a task in force on a date (active, and either for every season or for the season covering the date)? */
export function taskApplies(task, date, season) {
  if (task.active === false) return false;
  if (!task.season_id) return true;
  return !!season && task.season_id === season.id && season.start <= date && date <= season.end;
}

/** Is a task due on this particular day? (Weekly tasks are "due this week", see weekDue.) */
export function dueOnDay(task, date) {
  const s = task.schedule ?? { type: 'daily' };
  if (s.type === 'days') return (s.days ?? []).includes(weekday(date));
  if (s.type === 'weekly') return false;
  return true;
}

export const doneSet = (doneRecords) => new Set(doneRecords.filter((r) => !r.deleted).map((r) => taskDoneId(r.task_id, r.date)));

/** Tasks to show for a date: due that day, plus weekly tasks of that week (done or not). */
export function tasksForDay(tasks, date, season, done) {
  const ws = weekStart(date);
  return tasks
    .filter((t) => taskApplies(t, date, season))
    .filter((t) => t.schedule?.type === 'weekly' || dueOnDay(t, date))
    .map((t) => {
      const weekly = t.schedule?.type === 'weekly';
      const doneToday = done.has(taskDoneId(t.id, date));
      const doneThisWeek = weekly && Array.from({ length: 7 }, (_, i) => addDays(ws, i)).some((d) => done.has(taskDoneId(t.id, d)));
      return { task: t, weekly, done: weekly ? doneThisWeek : doneToday, doneToday };
    })
    .sort((a, b) => Number(a.done) - Number(b.done) || (a.task.reminder_time || '99').localeCompare(b.task.reminder_time || '99') || (a.task.sort ?? 0) - (b.task.sort ?? 0));
}

/**
 * Tasks done / tasks due for the days of a week up to and including `upTo`.
 * Returns { due, done, score (0..1 or null when nothing was due) }.
 */
export function weekTasks(tasks, days, season, done, upTo = '9999-12-31') {
  let due = 0;
  let got = 0;
  const past = days.filter((d) => d <= upTo);
  for (const t of tasks) {
    const applicable = days.filter((d) => taskApplies(t, d, season));
    if (!applicable.length) continue;
    if (t.schedule?.type === 'weekly') {
      due++;
      if (applicable.some((d) => done.has(taskDoneId(t.id, d)))) got++;
      continue;
    }
    for (const d of past) {
      if (!taskApplies(t, d, season) || !dueOnDay(t, d)) continue;
      due++;
      if (done.has(taskDoneId(t.id, d))) got++;
    }
  }
  return { due, done: got, score: due ? got / due : null };
}

export function describeSchedule(s) {
  if (!s || s.type === 'daily') return 'Every day';
  if (s.type === 'weekly') return 'Once a week';
  const days = (s.days ?? []).slice().sort();
  if (days.length === 7) return 'Every day';
  if (days.join() === '0,1,2,3,4') return 'Weekdays';
  if (days.join() === '5,6') return 'Weekends';
  return days.map((d) => WEEKDAYS[d]).join(', ');
}
