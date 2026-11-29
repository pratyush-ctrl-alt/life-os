// Which reminders are due right now. Pure function, run by the Cloudflare Worker's cron trigger
// every few minutes. A reminder fires once: its key is recorded after sending and never sent again.

import { hmToMin, weekStart, addDays, WEEKDAYS } from './dates.js';
import { tasksForDay } from './tasks.js';
import { seasonForDate } from './model.js';

/** True when `time` ("HH:MM") falls in (now - windowMin, now]. */
export function inWindow(time, nowMin, windowMin) {
  const t = hmToMin(time);
  if (t === null) return false;
  return t <= nowMin && t > nowMin - windowMin;
}

/**
 * ctx:      a context from engine.buildContext (records, tasks, done, checkins, settings)
 * now:      istParts(...) -> { date, minutes, weekday }
 * sent:     Set of keys already sent
 * paceList: optional list from engine.behindPace for this week
 * Returns [{ key, title, body, url }].
 */
export function dueNotifications(ctx, now, sent, { windowMin = 30, paceList = null } = {}) {
  const out = [];
  const s = ctx.settings;
  const add = (n) => { if (!sent.has(n.key) && !out.some((x) => x.key === n.key)) out.push(n); };

  // Weekly check-in: on its day at its time, and a follow-up later the same day if still not done.
  const ws = weekStart(now.date);
  const done = !!ctx.checkins.get(ws)?.completed_at;
  if (s.push.checkin && !done && now.weekday === Number(s.checkin.day)) {
    if (inWindow(s.checkin.time, now.minutes, windowMin)) add({ key: `checkin:${ws}`, title: 'Weekly check-in', body: 'About 5 minutes: scores are filled in, add three short notes.', url: '/#checkin' });
    if (s.checkin.followup && inWindow(s.checkin.followup, now.minutes, windowMin)) add({ key: `checkin2:${ws}`, title: 'Check-in still open', body: 'This week’s check-in is not done yet.', url: '/#checkin' });
  }

  // Task reminders: each task with a reminder time, due today and not done yet.
  if (s.push.tasks) {
    const season = seasonForDate(ctx.seasons, now.date);
    for (const row of tasksForDay(ctx.tasks, now.date, season, ctx.done)) {
      const t = row.task;
      if (!t.reminder_time || row.done) continue;
      if (row.weekly && now.weekday !== Number(t.schedule?.remind_day ?? 6)) continue;
      if (inWindow(t.reminder_time, now.minutes, windowMin)) add({ key: `task:${t.id}:${now.date}`, title: t.name, body: row.weekly ? 'Not done yet this week.' : 'Reminder', url: '/#home' });
    }
  }

  // Mid-week pace nudge: one message listing what is behind.
  if (s.push.pace && paceList?.length && now.weekday === Number(s.push.pace_day) && inWindow(s.push.pace_time, now.minutes, windowMin)) {
    const lines = paceList.slice(0, 4).map(({ target, result: r }) => {
      const bits = [];
      if (r.daysMin) bits.push(`${r.daysHit} of ${r.daysMin} days`);
      if (r.volume) bits.push(`${Math.round(r.total)} of ${Math.round(r.volume)} ${target.unit || ''}`.trim());
      return `${target.name}: ${bits.join(', ')}`;
    });
    add({ key: `pace:${ws}`, title: `Behind pace (${WEEKDAYS[now.weekday]})`, body: lines.join('\n'), url: '/#home' });
  }
  return out;
}

export const sentWindowStart = (date) => addDays(date, -8);
