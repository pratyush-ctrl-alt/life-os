// Bottom sheets for logging the trackers by hand: sleep, workouts, body measurements and steps.

import { h } from '../util.js';
import { openSheet, toast, field, numInput } from '../components.js';
import * as life from './store.js';
import { manualId, checkManual, toMinutes, readNum, fmtDuration, describeManual, WORKOUT_TYPES } from './manual.js';
import { fmtDay, istParts } from './dates.js';

const today = () => istParts().date;

/** Save one entry, or show what is wrong with it. Returns true when saved. */
function store(entry, box) {
  const problems = checkManual(entry, today());
  box.replaceChildren(...problems.map((p) => h('p', {}, p)));
  if (problems.length) return false;
  life.save({ kind: 'log', ...entry });
  toast(`Saved for ${fmtDay(entry.date)}: ${describeManual(entry)}`);
  return true;
}

/**
 * Sheet for something logged once a day. `build(current)` returns { els, read } where read() gives the
 * values to save; it is called again when the day changes, so the boxes always show that day's entry.
 */
function dailySheet({ title, metric, date, dayHint, build }) {
  openSheet(title, (close) => {
    const dateIn = h('input', { type: 'date', value: date, max: today() });
    const box = h('div', { class: 'form-error', role: 'alert' });
    const holder = h('div', { class: 'form' });
    const render = () => {
      const cur = life.get(manualId(metric, dateIn.value));
      const save = (vals) => { if (store({ id: manualId(metric, dateIn.value), metric, date: dateIn.value, ...vals }, box)) close(); };
      const { els, read } = build(cur, save);
      box.replaceChildren();
      holder.replaceChildren(...els, box,
        h('button', { class: 'btn primary block', type: 'button', onclick: () => save(read()) }, cur ? 'Update' : 'Save'),
        ...(cur ? [h('button', { class: 'btn danger-outline block', type: 'button', onclick: () => { life.remove(cur.id); toast('Deleted'); close(); } }, 'Delete this entry')] : []));
    };
    dateIn.addEventListener('change', render);
    render();
    return h('div', { class: 'form' }, field('Day', dateIn, dayHint), holder);
  });
}

export function openSleepSheet(date = today()) {
  dailySheet({
    title: 'Sleep', metric: 'sleep', date, dayHint: 'The day you woke up. Last night’s sleep goes under today.',
    build: (cur, save) => {
      const hrs = numInput(cur ? Math.floor(cur.minutes / 60) : '', { placeholder: '7' });
      const mins = numInput(cur ? cur.minutes % 60 : '', { placeholder: '30' });
      return {
        els: [
          h('div', { class: 'preset-row' }, [6, 7, 7.5, 8].map((x) => h('button', { class: 'btn preset', type: 'button', onclick: () => save({ minutes: x * 60 }) }, String(x), h('small', {}, 'hours')))),
          h('div', { class: 'grid2' }, field('Hours', hrs), field('Minutes', mins))],
        read: () => ({ minutes: toMinutes(hrs.value, mins.value) }),
      };
    },
  });
}

export function openStepsSheet(date = today()) {
  dailySheet({
    title: 'Steps', metric: 'steps', date,
    build: (cur) => {
      const count = numInput(cur?.count ?? '', { placeholder: '8000', inputmode: 'numeric' });
      return { els: [field('Steps that day', count)], read: () => ({ count: count.value.trim() ? Number(count.value.replace(/[,\s]/g, '')) : null }) };
    },
  });
}

export function openBodySheet(date = today()) {
  dailySheet({
    title: 'Body', metric: 'body', date,
    build: (cur) => {
      const fat = numInput(cur?.body_fat ?? '');
      const weight = numInput(cur?.weight ?? '');
      const lean = numInput(cur?.lean_mass ?? '');
      return {
        els: [h('p', { class: 'hint' }, 'Fill in what you measured and leave the rest empty. The Life Score uses body fat only.'),
          h('div', { class: 'grid2' }, field('Body fat (%)', fat), field('Weight (kg)', weight)), field('Lean mass (kg)', lean)],
        read: () => ({ body_fat: readNum(fat.value), weight: readNum(weight.value), lean_mass: readNum(lean.value) }),
      };
    },
  });
}

export function openWorkoutSheet(date = today(), entry = null) {
  openSheet(entry ? 'Edit workout' : 'Workout', (close) => {
    const dateIn = h('input', { type: 'date', value: entry?.date ?? date, max: today() });
    const last = life.list('log', (l) => l.metric === 'workout').sort((a, b) => b.created_at.localeCompare(a.created_at))[0];
    const type = h('select', {}, WORKOUT_TYPES.map((t) => h('option', { value: t }, t)));
    type.value = entry?.type ?? last?.type ?? WORKOUT_TYPES[0];
    const mins = numInput(entry?.minutes ?? '', { placeholder: '45' });
    const note = h('input', { type: 'text', value: entry?.note ?? '', placeholder: 'Optional', maxlength: 200 });
    const box = h('div', { class: 'form-error', role: 'alert' });
    const list = h('div', {});
    const save = (minutes) => {
      if (store({ id: entry?.id ?? life.newId(), metric: 'workout', date: dateIn.value, type: type.value, minutes, note: note.value.trim() }, box)) close();
    };
    const renderList = () => {
      const others = life.list('log', (l) => l.metric === 'workout' && l.date === dateIn.value && l.id !== entry?.id);
      list.replaceChildren(...(others.length ? [h('p', { class: 'eyebrow' }, `Already logged for ${fmtDay(dateIn.value)}`),
        h('div', { class: 'group' }, others.map((l) => h('button', { class: 'row', type: 'button', onclick: () => { close(); openWorkoutSheet(l.date, l); } },
          h('span', { class: 'row-main' }, h('span', { class: 'row-label' }, l.type)), h('span', { class: 'row-value' }, fmtDuration(l.minutes)), h('span', { class: 'chev' }))))] : []));
    };
    dateIn.addEventListener('change', renderList);
    renderList();
    return h('div', { class: 'form' }, field('Day', dateIn), field('Type', type),
      !entry ? h('div', { class: 'preset-row' }, [30, 45, 60, 90].map((m) => h('button', { class: 'btn preset', type: 'button', onclick: () => save(m) }, String(m), h('small', {}, 'min')))) : null,
      h('div', { class: 'grid2' }, field('Minutes', mins), field('Note', note)), box,
      h('button', { class: 'btn primary block', type: 'button', onclick: () => save(readNum(mins.value)) }, entry ? 'Update' : 'Save'),
      entry ? h('button', { class: 'btn danger-outline block', type: 'button', onclick: () => { life.remove(entry.id); toast('Deleted'); close(); } }, 'Delete workout') : null,
      list);
  });
}

/** The by-hand trackers: label, tile letter, colour and sheet. Keys match season.trackers. */
export const TRACK = {
  sleep: { metric: 'sleep', label: 'Sleep', color: 'var(--c-sleep)', open: openSleepSheet },
  training: { metric: 'workout', label: 'Workout', color: 'var(--c-training)', open: openWorkoutSheet },
  body: { metric: 'body', label: 'Body', color: 'var(--c-body)', open: openBodySheet },
  steps: { metric: 'steps', label: 'Steps', color: 'var(--c-steps)', open: openStepsSheet },
};
/** Open the sheet to change an existing tracker entry. */
export const openEntry = (l) => (l.metric === 'workout' ? openWorkoutSheet(l.date, l) : Object.values(TRACK).find((t) => t.metric === l.metric)?.open(l.date));

/** What is logged for a tracker on a day, as one line ('' = nothing). */
export function loggedText(key, date) {
  return life.list('log', (l) => l.metric === TRACK[key].metric && l.date === date).map(describeManual).join('; ');
}
/** Trackers to offer: the season's, or all but steps when no season is running. */
export const trackersFor = (season) => Object.keys(TRACK).filter((k) => (season ? season.trackers?.[k] : k !== 'steps'));
