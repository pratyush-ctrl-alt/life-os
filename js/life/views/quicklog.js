// (+) Log: a grid of quick-log buttons, one per tracker and by-hand target of the season, each opening a
// bottom sheet. A date pill allows back-fill. Food keeps its own Add flow (a tile links to it).

import { h } from '../../util.js';
import { nav, largeTitle, toast } from '../../components.js';
import { setDay } from '../../day-state.js';
import * as life from '../store.js';
import { seasonForDate } from '../model.js';
import { tasksForDay, taskDoneId } from '../tasks.js';
import { istParts, fmtDay } from '../dates.js';
import { iconSquare, goalColor, fmtN } from '../ui.js';
import { openLogSheet, openNoteSheet } from '../sheets.js';
import { TRACK, trackersFor, loggedText, openEntry } from '../track-sheets.js';
import { describeManual } from '../manual.js';

export function createQuickLogView() {
  const el = h('section', { class: 'view life', id: 'view-quick', 'aria-label': 'Log' });
  let date = null; // null = today
  const dateIn = h('input', { type: 'date', class: 'date-input', onchange: () => { date = dateIn.value && dateIn.value < istParts().date ? dateIn.value : null; render(); } });

  function render() {
    const today = istParts().date;
    const d = date ?? today;
    dateIn.value = d;
    dateIn.max = today;
    const ctx = life.context(today);
    const season = seasonForDate(ctx.seasons, d);
    const goals = season ? ctx.goals.filter((g) => g.season_id === season.id) : [];
    const manual = goals.flatMap((g, gi) => ctx.targets.filter((t) => t.goal_id === g.id && t.source === 'manual').map((t) => ({ t, g, color: goalColor(gi) })));
    const tasks = tasksForDay(ctx.tasks, d, season, ctx.done);

    const tiles = trackersFor(season).map((k) => h('button', { class: 'ql-tile', type: 'button', onclick: () => TRACK[k].open(d) },
      iconSquare(TRACK[k].label, TRACK[k].color), h('span', { class: 'ql-name' }, TRACK[k].label),
      h('span', { class: 'ql-sub' }, loggedText(k, d) || { sleep: 'Hours slept', training: 'Type and minutes', body: 'Body fat, weight', steps: 'Steps that day' }[k])));
    for (const { t, g, color } of manual) {
      const amt = ctx.logs.get(t.id)?.get(d) ?? 0;
      tiles.push(h('button', { class: 'ql-tile', type: 'button', onclick: () => openLogSheet(t, d) },
        iconSquare(g.name, color), h('span', { class: 'ql-name' }, t.name), h('span', { class: 'ql-sub' }, amt ? `${fmtN(amt)} ${t.unit} ${d === today ? 'today' : 'that day'}` : g.name)));
    }
    tiles.push(h('button', { class: 'ql-tile', type: 'button', onclick: () => { setDay(d); nav.go('log'); } },
      iconSquare('F', 'var(--c-food)'), h('span', { class: 'ql-name' }, 'Food'), h('span', { class: 'ql-sub' }, 'Describe, photo, saved…')));
    tiles.push(h('button', { class: 'ql-tile', type: 'button', onclick: () => openNoteSheet(null, { date: d }) },
      iconSquare('N', 'var(--c-tasks)'), h('span', { class: 'ql-name' }, 'Note'), h('span', { class: 'ql-sub' }, 'Journal, any day')));

    const logs = life.list('log', (l) => l.date === d).sort((a, b) => a.created_at.localeCompare(b.created_at));
    const tName = (id) => ctx.targets.find((t) => t.id === id);
    el.replaceChildren(...[
      largeTitle('Log', d === today ? 'Today' : fmtDay(d), h('label', { class: 'date-pill-wrap' }, h('span', { class: 'sr-only' }, 'Day'), dateIn)),
      d !== today ? h('button', { class: 'link-btn back-today', type: 'button', onclick: () => { date = null; render(); } }, 'Back to today') : null,
      !season ? h('p', { class: 'hint' }, 'No season covers this day, so there are no goals or season tasks here. Everything else can still be logged.') : null,
      h('div', { class: 'ql-grid' }, tiles),
      tasks.length ? h('div', { class: 'stack' }, h('h2', { class: 'section-title' }, 'Tasks', h('span', { class: 'hint' }, fmtDay(d))),
        h('div', { class: 'group' }, tasks.map((row) => {
          const id = taskDoneId(row.task.id, d);
          return h('button', { class: `row task-row${row.doneToday ? ' done' : ''}`, type: 'button', 'aria-pressed': String(row.doneToday), onclick: () => {
            if (row.doneToday) life.remove(id); else life.save({ id, kind: 'task_done', task_id: row.task.id, date: d });
            toast(row.doneToday ? 'Unticked' : 'Done');
          } }, h('span', { class: 'tick' }), h('span', { class: 'row-main' }, h('span', { class: 'row-label' }, row.task.name), h('span', { class: 'entry-sub' }, row.weekly ? (row.done && !row.doneToday ? 'Done earlier this week' : 'Once this week') : row.task.reminder_time ? `Reminder ${row.task.reminder_time}` : 'Every day')));
        }))) : null,
      logs.length ? h('div', { class: 'stack' }, h('h2', { class: 'section-title' }, 'Logged', h('span', { class: 'hint' }, fmtDay(d))),
        h('div', { class: 'group' }, logs.map((l) => {
          if (l.metric) {
            const k = Object.values(TRACK).find((x) => x.metric === l.metric);
            return h('button', { class: 'row', type: 'button', onclick: () => openEntry(l) },
              h('span', { class: 'row-main' }, h('span', { class: 'row-label' }, k?.label ?? l.metric), l.note ? h('span', { class: 'entry-sub' }, l.note) : null),
              h('span', { class: 'row-value' }, describeManual(l)), h('span', { class: 'chev' }));
          }
          const t = tName(l.target_id);
          return h('button', { class: 'row', type: 'button', onclick: () => t && openLogSheet(t, d) },
            h('span', { class: 'row-main' }, h('span', { class: 'row-label' }, t?.name ?? 'Deleted target'), l.note ? h('span', { class: 'entry-sub' }, l.note) : null),
            h('span', { class: 'row-value' }, `${fmtN(l.amount)} ${t?.unit ?? ''}`), h('span', { class: 'chev' }));
        }))) : null].filter(Boolean));
  }

  return { el, title: 'Log', update: render, onShow: render };
}
