// Home: this week's Life Score, its parts, every goal with its 7-day strip, today's tasks, what is
// logged today, and the weekly check-in card when it is open.

import { h } from '../../util.js';
import { nav, toast } from '../../components.js';
import * as life from '../store.js';
import * as food from '../../store.js';
import { scoreWeekFull, scoreRange, checkinDue, changeMarkers } from '../engine.js';
import { seasonForDate, seasonWeeks, seasonState, COMPONENTS, TRACKER_LABEL } from '../model.js';
import { tasksForDay, taskDoneId } from '../tasks.js';
import { weekStart, addDays, istParts, fmtWeek, fmtDay, WEEKDAYS_LONG, fmtDM } from '../dates.js';
import { BUCKET_LABEL } from '../score.js';
import {
  weekStrip, bar, resultLine, statusText, scoreText, describeVersion, COMPONENT_COLOR, goalColor, componentLabel,
  sparkline, chip, pct, fmtN,
} from '../ui.js';
import { openLogSheet, openTargetDetail, openComponentDetail, openCheckin } from '../sheets.js';
import { openNewSeason } from '../editors.js';
import { TRACK, trackersFor, loggedText } from '../track-sheets.js';

function greeting(min) {
  if (min < 12 * 60) return 'Good morning';
  if (min < 17 * 60) return 'Good afternoon';
  return 'Good evening';
}

export function createHomeView() {
  const el = h('section', { class: 'view life', id: 'view-home', 'aria-label': 'Home' });

  function render() {
    const now = istParts();
    const today = now.date;
    const ctx = life.context(today);
    const ws = weekStart(today);
    const season = seasonForDate(ctx.seasons, today) ?? null;
    const week = scoreWeekFull(ctx, ws);
    const s = week.season;
    const nodes = [];

    // Header
    const wkIdx = s ? seasonWeeks(s).indexOf(ws) + 1 : 0;
    const wkTotal = s ? seasonWeeks(s).length : 0;
    nodes.push(h('div', { class: 'home-head' },
      h('p', { class: 'eyebrow-date' }, `${WEEKDAYS_LONG[now.weekday]}, ${fmtDM(today)}${s ? ` · ${s.name} · week ${wkIdx} of ${wkTotal}` : ''}`),
      h('h1', {}, greeting(now.minutes))));

    // No season yet
    if (!s) {
      const upcoming = ctx.seasons.filter((x) => seasonState(x, today) === 'upcoming').sort((a, b) => a.start.localeCompare(b.start))[0];
      const drafts = ctx.seasons.filter((x) => x.status === 'draft');
      nodes.push(h('div', { class: 'card hero-empty' },
        h('h2', { class: 'card-title' }, upcoming ? `${upcoming.name} starts ${fmtDay(upcoming.start)}` : 'No season running'),
        h('p', { class: 'hint' }, upcoming
          ? 'Scores start in its first week. You can still adjust goals, targets and tasks before then.'
          : drafts.length ? `You have a draft season (${drafts[0].name}). Open Season to check it and switch it on.` : 'A season holds your goals, targets, tracker standards, weights and tasks. You can log sleep, workouts and food without one.'),
        h('div', { class: 'row-btns' },
          !upcoming && !drafts.length ? h('button', { class: 'btn primary', type: 'button', onclick: () => openNewSeason() }, 'New season') : null,
          h('button', { class: 'btn', type: 'button', onclick: () => nav.go('season') }, 'Open Season'))));
    }

    // Check-in card (first, while open)
    const due = checkinDue(ctx, now);
    if (due) {
      nodes.push(h('button', { class: 'card checkin-card', type: 'button', onclick: () => openCheckin(due.ws) },
        h('div', { class: 'ci-top' }, h('span', { class: 'ci-title' }, 'Weekly check-in'), due.late ? chip('Late', 'warn') : chip('Open', 'accent')),
        h('p', { class: 'ci-sub' }, `${fmtWeek(due.ws)} · about 5 minutes. Scores are filled in; add three short notes.`),
        h('span', { class: 'btn primary small' }, 'Start check-in')));
    }

    if (s) {
      // Hero: Life Score
      const weeks = scoreRange(ctx, addDays(ws, -7 * 7), ws).filter((w) => w.season);
      const last = weeks.length > 1 ? weeks[weeks.length - 2] : null;
      const lastScore = last?.score ?? null;
      const prevScore = weeks.length > 2 ? weeks[weeks.length - 3].score : null;
      const delta = lastScore !== null && prevScore !== null ? pct(lastScore) - pct(prevScore) : null;
      const markers = new Set(changeMarkers(ctx).filter((m) => m.kind !== 'checkin').map((m) => m.ws));
      nodes.push(h('div', { class: 'card hero-score', role: 'button', tabindex: '0', onclick: () => nav.go('insights') },
        h('div', { class: 'hs-top' },
          h('div', { class: 'hs-num-wrap' },
            h('span', { class: 'hs-label' }, 'Life Score'),
            h('div', { class: 'hs-num' }, h('span', { class: 'big' }, scoreText(week.score)), h('span', { class: 'of' }, '/100')),
            h('span', { class: 'hs-sub' }, week.inProgress ? 'this week so far' : 'this week')),
          h('div', { class: 'hs-side' },
            sparkline(weeks.map((w) => (w.score === null ? null : pct(w.score))), 'var(--accent)', { w: 120, h: 44 }),
            h('span', { class: 'hs-last' }, lastScore === null ? 'No full week yet' : `Last week ${pct(lastScore)}`,
              delta !== null && delta !== 0 ? h('span', { class: `delta ${delta > 0 ? 'up' : 'down'}` }, `${delta > 0 ? '▲' : '▼'} ${Math.abs(delta)}`) : null),
            markers.has(ws) ? h('span', { class: 'hs-mark' }, 'Targets changed this week') : null)),
        bar(week.score ?? 0, undefined, 'var(--accent)', { cls: 'thick' }),
        h('div', { class: 'hs-foot' },
          week.counts ? chip('Week counts', 'accent') : chip(week.inProgress ? 'Counts when Main quest days are met and goals ≥ ' + Math.round(week.threshold * 100) + '%' : 'Week did not count', ''),
          week.life.skipped.length ? h('span', { class: 'hint' }, `Not logged yet: ${week.life.skipped.map(componentLabel).join(', ')} (weight shared out)`) : null)));

      // Components
      nodes.push(h('div', { class: 'card comp-card' },
        h('div', { class: 'card-head' }, h('h2', { class: 'card-title' }, 'What makes it up'), h('span', { class: 'hint' }, 'weight')),
        h('div', { class: 'comp-list' }, COMPONENTS.filter((c) => week.weights[c] > 0).map((c) => {
          const part = week.parts.find((p) => p.key === c);
          const tr = week.trackers[c];
          const noData = part.score === null;
          let sub = '';
          if (c === 'goals') sub = `${week.goals.filter((g) => g.score !== null).length} goals scored`;
          else if (c === 'tasks') sub = week.tasks.due ? `${week.tasks.done} of ${week.tasks.due} done` : 'Nothing due yet';
          else if (c === 'body') sub = tr?.scan ? `${tr.scan.value}% on ${fmtDM(tr.scan.date)}` : 'No body fat logged this season';
          else if (tr?.result) sub = resultLine(tr.result);
          else if (tr?.noData) sub = 'Nothing logged this week';
          return h('button', { class: 'comp-row', type: 'button', onclick: () => openComponentDetail(c, week) },
            h('span', { class: 'comp-dot', style: `background:${COMPONENT_COLOR[c]}` }),
            h('span', { class: 'comp-main' },
              h('span', { class: 'comp-name' }, componentLabel(c)),
              h('span', { class: 'comp-sub' }, sub)),
            h('span', { class: 'comp-bar' }, noData ? h('span', { class: 'nodata' }, 'not logged') : bar(part.score, undefined, COMPONENT_COLOR[c])),
            h('span', { class: 'comp-val' }, noData ? '–' : scoreText(part.score)),
            h('span', { class: 'comp-w' }, `${week.weights[c]}`));
        }))));

      // Goals
      const goalsCard = h('div', { class: 'stack' }, h('h2', { class: 'section-title' }, 'Season goals', h('span', { class: 'hint' }, scoreText(week.seasonGoals.score) + (week.seasonGoals.score === null ? '' : '%'))));
      week.goals.forEach((g, gi) => {
        const color = goalColor(gi);
        goalsCard.append(h('div', { class: 'card goal-card' },
          h('div', { class: 'goal-head' },
            h('span', { class: 'goal-name' }, g.goal.name),
            chip(BUCKET_LABEL[g.goal.bucket] ?? g.goal.bucket, g.goal.bucket === 'main_quest' ? 'accent' : ''),
            h('span', { class: 'goal-score' }, g.score === null ? '–' : `${scoreText(g.score)}%`)),
          g.targets.map((t) => {
            const r = t.result;
            const off = t.off || !t.version;
            return h('button', { class: 'target-row', type: 'button', onclick: () => (t.target.source === 'manual' && !off ? openLogSheet(t.target, today) : openTargetDetail(t, week)) },
              h('div', { class: 'tr-top' },
                h('span', { class: 'tr-name' }, t.target.name),
                h('span', { class: `tr-status ${r?.status ?? ''}` }, off ? 'Off this week' : t.noData ? 'Not logged' : statusText(r))),
              off ? h('p', { class: 'hint' }, t.version ? 'Switched off for this week' : 'Starts in a later week') : [
                weekStrip(ws, t, { today, inSeason: (d) => d >= s.start && d <= s.end }),
                r?.volume ? h('div', { class: 'tr-vol' }, bar(r.total, r.volume, color), h('span', {}, `${fmtN(r.total)} of ${fmtN(r.volume)} ${t.target.unit}`)) : null,
                h('p', { class: 'tr-rule' }, describeVersion(t.version, { unit: t.target.unit, metric: t.metric })),
              ]);
          })));
      });
      if (!week.goals.length) goalsCard.append(h('div', { class: 'card' }, h('p', { class: 'empty' }, 'No goals in this season yet.'), h('button', { class: 'btn', type: 'button', onclick: () => nav.go('season') }, 'Add goals')));
      nodes.push(goalsCard);
    }

    // Today's tasks (every-season tasks show even between seasons)
    const tasks = tasksForDay(ctx.tasks, today, season, ctx.done);
    if (tasks.length) {
      nodes.push(h('div', { class: 'stack' }, h('h2', { class: 'section-title' }, 'Today', h('span', { class: 'hint' }, `${tasks.filter((t) => t.done).length} of ${tasks.length} done`)),
        h('div', { class: 'group' }, tasks.map((row) => taskRow(row, today)))));
    }

    // What is logged today: one tap to fill a gap
    const foodToday = food.entriesOn(today).length;
    const logRow = (label, text, onclick) => h('button', { class: 'row', type: 'button', onclick }, h('span', { class: `sdot ${text ? 'ok' : 'idle'}` }),
      h('span', { class: 'row-main' }, h('span', { class: 'row-label' }, label), h('span', { class: 'entry-sub' }, text || 'Not logged today')), h('span', { class: 'chev' }));
    nodes.push(h('div', { class: 'stack' }, h('h2', { class: 'section-title' }, 'Logged today'), h('div', { class: 'group' },
      trackersFor(season).filter((k) => k !== 'body').map((k) => logRow(TRACK[k].label, loggedText(k, today), () => TRACK[k].open(today))),
      logRow('Food', foodToday ? `${foodToday} ${foodToday === 1 ? 'entry' : 'entries'}` : '', () => nav.go('today')))));

    el.replaceChildren(...nodes);
  }

  function taskRow(row, today) {
    const t = row.task;
    const id = taskDoneId(t.id, today);
    const goal = t.supports_goal_id ? life.get(t.supports_goal_id) : null;
    return h('button', { class: `row task-row${row.done ? ' done' : ''}`, type: 'button', 'aria-pressed': String(row.done), onclick: () => {
      if (row.weekly && row.done && !row.doneToday) { toast('Done earlier this week. Untick it on that day in Log.'); return; }
      if (row.doneToday) life.remove(id); else life.save({ id, kind: 'task_done', task_id: t.id, date: today });
    } },
    h('span', { class: 'tick' }),
    h('span', { class: 'row-main' }, h('span', { class: 'row-label' }, t.name),
      h('span', { class: 'entry-sub' }, [row.weekly ? 'This week' : null, t.reminder_time ? `Reminder ${t.reminder_time}` : null, goal ? `Supports ${goal.name}` : null].filter(Boolean).join(' · '))));
  }

  return { el, title: 'Home', update: render, onShow: render };
}

export { TRACKER_LABEL };
