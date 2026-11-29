// Editors for everything that changes season by season. Nothing here is hard-coded: seasons, goals,
// targets, tracker standards, weights, tasks and reminder times are all records.
//
// Rule for changes: values are never edited in place. A change makes a new version that starts on a
// chosen Monday (earliest: next week, or the season's first week if it has not started), with a reason.
// Changes made before a season starts are part of its setup and need no reason.

import { h } from '../util.js';
import { openSheet, toast, field, numInput, segmented, switchRow } from '../components.js';
import * as life from './store.js';
import {
  versionAt, METRICS, TRACKERS, TRACKER_LABEL, TRACKER_METRIC, COMPONENTS, COMPONENT_LABEL, checkWeights, checkBuckets, checkVersion,
  checkSeason, checkTask, earliestEffectiveWeek, seasonWeeks, copySeason, DEFAULT_WEIGHTS, DEFAULT_FLOORS, DEFAULT_BUCKETS,
} from './model.js';
import { weightsAt } from './engine.js';
import { templateToRecords } from './template.js';
import { BUCKETS, BUCKET_LABEL } from './score.js';
import { istParts, weekStart, fmtWeek, addDays, WEEKDAYS, fmtDMY } from './dates.js';
import { describeVersion, confirmBox } from './ui.js';

const today = () => istParts().date;
const problemsBox = () => h('div', { class: 'form-error', role: 'alert' });
const showProblems = (box, list) => { box.replaceChildren(...list.map((p) => h('p', {}, p))); return list.length === 0; };
const seasonOf = (goalId) => { const g = life.get(goalId); return g ? life.get(g.season_id) : null; };
const isSetup = (season, eff) => today() < season.start && eff === weekStart(season.start);

/** A select of Mondays a new version may start on. */
function weekSelect(season, preferred) {
  const earliest = earliestEffectiveWeek(season, today());
  const weeks = seasonWeeks(season).filter((w) => w >= earliest);
  const sel = h('select', {}, weeks.map((w) => h('option', { value: w }, `From ${fmtWeek(w)}`)));
  if (!weeks.length) sel.append(h('option', { value: '' }, 'The season has no weeks left'));
  sel.value = weeks.includes(preferred) ? preferred : weeks[0] ?? '';
  return sel;
}

function versionFields(v = {}, { unit = '', metric = 'manual' } = {}) {
  const m = METRICS[metric];
  const thr = numInput(v.day_threshold ?? 1);
  const days = numInput(v.days_minimum ?? '');
  const vol = numInput(v.weekly_volume ?? '');
  const dir = segmented([{ value: 'at_least', label: 'At least' }, { value: 'at_most', label: 'At most' }], v.direction ?? 'at_least', () => {}, 'Direction');
  const off = switchRow('Switched off for these weeks', !!v.off);
  const u = unit || m?.unit || '';
  const el = h('div', { class: 'stack-s' },
    m?.boolean ? null : field(`A day counts at (${u})`, thr, 'For example 60 minutes, or 1 session.'),
    h('div', { class: 'grid2' }, field('Days minimum', days, 'Days that must count'), field(`Weekly volume (${u})`, vol, 'Total for the week; blank = days only')),
    m?.boolean ? null : dir,
    off.el);
  return {
    el,
    read: () => ({
      day_threshold: m?.boolean ? 1 : Number(thr.value) || 1,
      days_minimum: Number(days.value) || 0,
      weekly_volume: Number(vol.value) || 0,
      direction: m?.boolean ? 'at_least' : dir.get(),
      off: off.input.checked,
    }),
  };
}

// ---- seasons ------------------------------------------------------------------------------------------
export function openSeasonEditor(season = null) {
  const all = life.list('season');
  openSheet(season ? 'Edit season' : 'New season', (close) => {
    const name = h('input', { type: 'text', value: season?.name ?? '', placeholder: 'January 2027', maxlength: 60 });
    const start = h('input', { type: 'date', value: season?.start ?? '' });
    const end = h('input', { type: 'date', value: season?.end ?? '' });
    const thr = numInput(season?.counts_threshold ?? 80);
    const tr = {};
    const box = problemsBox();
    const trackerRows = TRACKERS.map((t) => { tr[t] = switchRow(TRACKER_LABEL[t], season ? !!season.trackers?.[t] : t !== 'steps'); return tr[t].el; });
    return h('div', { class: 'form' },
      field('Name', name),
      h('div', { class: 'grid2' }, field('Starts', start), field('Ends', end)),
      h('p', { class: 'hint' }, 'Any length and any dates (a few days either side of a month is fine). Weeks run Monday to Sunday; a week cut short by the season scales its targets down.'),
      h('div', { class: 'card inset' }, h('p', { class: 'eyebrow' }, 'Trackers this season'), trackerRows,
        h('p', { class: 'hint' }, 'A tracker that is on always carries at least its floor weight in the Life Score.')),
      field('Week counts when season goals reach (%)', thr, 'And the Main quest days minimum is met.'),
      box,
      h('button', { class: 'btn primary block', type: 'button', onclick: () => {
        const next = { ...(season ?? { id: life.newId(), kind: 'season', status: 'draft' }), name: name.value.trim(), start: start.value, end: end.value,
          trackers: Object.fromEntries(TRACKERS.map((t) => [t, tr[t].input.checked])), counts_threshold: Math.max(0, Math.min(100, Number(thr.value) || 80)) };
        if (!showProblems(box, checkSeason(next, all))) return;
        life.save(next);
        if (!season) ensureDefaults(next);
        toast(season ? 'Season saved' : 'Draft season created');
        close();
      } }, season ? 'Save' : 'Create draft'));
  });
}

/** A blank season still needs weights and standards to score; give it the defaults (editable). */
function ensureDefaults(season) {
  const ws = weekStart(season.start);
  const recs = [{ id: life.newId(), kind: 'weights', season_id: season.id, effective_week: ws, weights: { ...DEFAULT_WEIGHTS, steps: 0 }, floors: { ...DEFAULT_FLOORS }, buckets: { ...DEFAULT_BUCKETS }, reason: 'Defaults', initial: true }];
  for (const t of TRACKERS) {
    recs.push(t === 'body'
      ? { id: life.newId(), kind: 'standard', season_id: season.id, tracker: t, effective_week: ws, direction: 'at_most', target: 16, zero_at: 22, reason: 'Defaults', initial: true }
      : { id: life.newId(), kind: 'standard', season_id: season.id, tracker: t, effective_week: ws, day_threshold: t === 'steps' ? 8000 : 1, days_minimum: t === 'training' ? 0 : 5, weekly_volume: t === 'training' ? 4 : 0, reason: 'Defaults', initial: true });
  }
  life.saveMany(recs);
}

export function switchOnSeason(season) {
  const problems = checkSeason({ ...season, status: 'live' }, life.list('season'));
  if (problems.length) { toast(problems[0], 'bad'); return false; }
  life.save({ ...season, status: 'live' });
  toast(`${season.name} is on`);
  return true;
}

export async function loadSeasonFromFile(url, { file = null } = {}) {
  try {
    const tpl = file ? JSON.parse(await file.text()) : await (await fetch(url, { cache: 'no-store' })).json();
    if (!tpl?.season?.start || !Array.isArray(tpl.goals)) throw new Error('That file is not a season file.');
    const recs = templateToRecords(tpl, life.newId, { status: 'draft' });
    const season = recs[0];
    const existing = life.list('season').find((s) => s.name === season.name && s.start === season.start);
    if (existing) { toast(`"${season.name}" is already loaded.`, 'bad'); return null; }
    life.saveMany(recs);
    const on = checkSeason({ ...season, status: 'live' }, life.list('season')).length === 0;
    if (on) life.save({ ...season, status: 'live' });
    toast(on ? `${season.name} loaded and switched on` : `${season.name} loaded as a draft (its dates overlap another season)`);
    return season;
  } catch (e) {
    toast(e.message || 'Could not read that file', 'bad');
    return null;
  }
}

export function openNewSeason() {
  const seasons = life.list('season').sort((a, b) => b.start.localeCompare(a.start));
  const last = seasons[0];
  openSheet('New season', (close) => {
    const fileIn = h('input', { type: 'file', accept: 'application/json,.json', hidden: true, onchange: async () => { if (fileIn.files[0]) { await loadSeasonFromFile(null, { file: fileIn.files[0] }); close(); } } });
    const name = h('input', { type: 'text', placeholder: 'January 2027', maxlength: 60 });
    const start = h('input', { type: 'date', value: last ? addDays(last.end, 1) : '' });
    const end = h('input', { type: 'date', value: last ? addDays(last.end, 28) : '' });
    const box = problemsBox();
    return h('div', { class: 'form' },
      last ? h('div', { class: 'card inset' },
        h('p', { class: 'card-title' }, `Copy ${last.name}`),
        h('p', { class: 'hint' }, 'Goals, targets (at their latest values), tracker standards, weights and season tasks are copied into a draft. Change anything before switching it on.'),
        field('Name', name), h('div', { class: 'grid2' }, field('Starts', start), field('Ends', end)), box,
        h('button', { class: 'btn primary block', type: 'button', onclick: () => {
          const draft = { id: 'x', name: name.value.trim(), start: start.value, end: end.value, status: 'draft' };
          if (!showProblems(box, checkSeason(draft, []))) return;
          life.saveMany(copySeason(last, life.all(), { name: draft.name, start: draft.start, end: draft.end, newId: life.newId }));
          toast('Draft season created'); close();
        } }, 'Create draft from copy')) : null,
      h('button', { class: 'btn block', type: 'button', onclick: () => { close(); openSeasonEditor(null); } }, 'Start from scratch'),
      h('button', { class: 'btn block', type: 'button', onclick: async () => { await loadSeasonFromFile('seed/2026-12-december.json'); close(); } }, 'Load December 2026 (file)'),
      h('button', { class: 'btn block', type: 'button', onclick: () => fileIn.click() }, 'Load a season file from this phone'), fileIn);
  });
}

// ---- goals --------------------------------------------------------------------------------------------
export function openGoalEditor(season, goal = null) {
  openSheet(goal ? 'Edit goal' : 'New goal', (close) => {
    const name = h('input', { type: 'text', value: goal?.name ?? '', placeholder: 'GMAT', maxlength: 60 });
    const why = h('input', { type: 'text', value: goal?.why ?? '', placeholder: 'Why it matters (optional)', maxlength: 200 });
    const bucket = segmented(BUCKETS.map((b) => ({ value: b, label: BUCKET_LABEL[b] })), goal?.bucket ?? 'routine', () => {}, 'Bucket');
    const box = problemsBox();
    let confirming = null;
    const wrap = h('div', { class: 'form' },
      field('Name', name), h('div', { class: 'field' }, h('span', { class: 'field-label' }, 'Bucket (effort, not priority)'), bucket),
      h('p', { class: 'hint' }, 'Main quest: one per season. Arc: a big commitment. Routine: a baseline to keep.'), field('Why', why), box,
      h('button', { class: 'btn primary block', type: 'button', onclick: () => {
        const b = bucket.get();
        const problems = [];
        if (!name.value.trim()) problems.push('The goal needs a name.');
        if (b === 'main_quest' && life.list('goal', (g) => g.season_id === season.id && g.bucket === 'main_quest' && g.id !== goal?.id).length) problems.push('This season already has a Main quest. Make this an Arc, or change the other one first.');
        if (!showProblems(box, problems)) return;
        const sort = goal?.sort ?? life.list('goal', (g) => g.season_id === season.id).length;
        life.save({ ...(goal ?? { id: life.newId(), kind: 'goal', season_id: season.id }), name: name.value.trim(), bucket: b, why: why.value.trim(), sort });
        toast('Goal saved'); close();
      } }, 'Save goal'));
    if (goal) {
      wrap.append(h('button', { class: 'btn danger-outline block', type: 'button', onclick: (e) => {
        if (confirming) return;
        confirming = confirmBox(`Delete "${goal.name}" and its targets? Past weeks will no longer show it.`, 'Delete', () => {
          life.saveMany([goal, ...life.list('target', (t) => t.goal_id === goal.id)].map((r) => ({ ...r, deleted: true })));
          toast('Goal deleted'); close();
        }, () => { confirming.remove(); confirming = null; });
        e.currentTarget.after(confirming);
      } }, 'Delete goal'));
    }
    return wrap;
  });
}

// ---- targets ------------------------------------------------------------------------------------------
export function openTargetEditor(goal, target = null) {
  const season = life.get(goal.season_id);
  openSheet(target ? 'Edit target' : 'New target', (close) => {
    const name = h('input', { type: 'text', value: target?.name ?? '', placeholder: 'Study minutes', maxlength: 60 });
    const source = h('select', { disabled: !!target }, h('option', { value: 'manual' }, 'Logged by hand'), Object.entries(METRICS).map(([k, m]) => h('option', { value: k }, m.label)));
    source.value = target?.source ?? 'manual';
    const unit = h('input', { type: 'text', value: target?.unit ?? 'min', maxlength: 20 });
    const presets = h('input', { type: 'text', value: (target?.presets ?? [30, 60]).join(', '), placeholder: '30, 60, 90' });
    const box = problemsBox();
    let vf = versionFields({}, { unit: unit.value, metric: source.value });
    const vfHolder = h('div', {}, vf.el);
    const eff = weekSelect(season);
    const syncUnit = () => {
      const m = METRICS[source.value];
      if (m) unit.value = m.unit;
      vf = versionFields(vf.read(), { unit: unit.value, metric: source.value });
      vfHolder.replaceChildren(vf.el);
    };
    source.addEventListener('change', syncUnit);
    const els = [field('Name', name), field('Measured by', source, target ? 'The source cannot change. Make a new target instead.' : 'A tracker metric fills in by itself; "by hand" appears on the Log screen.'),
      h('div', { class: 'grid2' }, field('Unit', unit), field('Quick buttons on Log', presets, 'By-hand targets only'))];
    if (!target) els.push(h('div', { class: 'card inset' }, h('p', { class: 'eyebrow' }, 'Target values'), field('Starts', eff), vfHolder));
    els.push(box, h('button', { class: 'btn primary block', type: 'button', onclick: () => {
      const problems = [];
      if (!name.value.trim()) problems.push('The target needs a name.');
      const pre = presets.value.split(/[,\s]+/).map(Number).filter((x) => Number.isFinite(x) && x > 0).slice(0, 4);
      const t = { ...(target ?? { id: life.newId(), kind: 'target', goal_id: goal.id, source: source.value }), name: name.value.trim(), unit: unit.value.trim(), presets: pre };
      const recs = [t];
      if (!target) {
        const v = { id: life.newId(), kind: 'target_version', target_id: t.id, effective_week: eff.value, ...vf.read(), reason: 'New target', initial: true };
        problems.push(...checkVersion(v, null, { initial: true }));
        recs.push(v);
      }
      if (!showProblems(box, problems)) return;
      life.saveMany(recs);
      toast('Target saved'); close();
    } }, 'Save target'));
    if (target) {
      els.push(h('button', { class: 'btn block', type: 'button', onclick: () => { close(); openVersionEditor(target); } }, 'Change its values'));
      els.push(h('button', { class: 'btn danger-outline block', type: 'button', onclick: () => { life.remove(target.id); toast('Target deleted'); close(); } }, 'Delete target'));
    }
    return h('div', { class: 'form' }, els);
  });
}

/** A new version of a target: new values from a chosen week, with a reason. */
export function openVersionEditor(target, { effective = null } = {}) {
  const goal = life.get(target.goal_id);
  const season = seasonOf(target.goal_id);
  if (!season) { toast('That target has no season', 'bad'); return; }
  openSheet(`Change: ${target.name}`, (close) => {
    const versions = life.list('target_version', (v) => v.target_id === target.id);
    const eff = weekSelect(season, effective);
    const cur = () => versionAt(versions, eff.value) ?? versions.sort((a, b) => a.effective_week.localeCompare(b.effective_week))[0];
    let vf = versionFields(cur() ?? {}, { unit: target.unit, metric: cur()?.source || target.source });
    const holder = h('div', {}, vf.el);
    const now = h('p', { class: 'hint' });
    const refresh = () => {
      const c = cur();
      now.textContent = `Until then: ${describeVersion(c, { unit: target.unit, metric: c?.source || target.source })}`;
      vf = versionFields(c ?? {}, { unit: target.unit, metric: c?.source || target.source });
      holder.replaceChildren(vf.el);
    };
    eff.addEventListener('change', refresh);
    refresh();
    const reason = h('input', { type: 'text', placeholder: 'Why (required), e.g. away from home', maxlength: 200 });
    const box = problemsBox();
    const isMain = goal?.bucket === 'main_quest';
    return h('div', { class: 'form' },
      field('Starts', eff, 'Changes made during a week start next week, so a bad day cannot lower this week’s bar. You can also schedule a later week.'),
      now, holder,
      isMain ? h('p', { class: 'hint' }, 'Main quest: it can be reduced, never set to zero or switched off.') : null,
      field('Reason', reason), box,
      h('button', { class: 'btn primary block', type: 'button', onclick: () => {
        const prev = cur();
        const initial = isSetup(season, eff.value);
        const v = { id: life.newId(), kind: 'target_version', target_id: target.id, effective_week: eff.value, ...vf.read(), source: prev?.source, reason: reason.value.trim() || (initial ? 'Setup' : ''), initial };
        if (!v.source) delete v.source;
        if (!showProblems(box, checkVersion(v, prev, { isMainQuest: isMain, initial }))) return;
        life.save(v);
        toast(`Saved from ${fmtWeek(v.effective_week)}`); close();
      } }, 'Save change'));
  });
}

// ---- tracker standards ---------------------------------------------------------------------------------
export function openStandardEditor(season, tracker, { effective = null } = {}) {
  openSheet(`${TRACKER_LABEL[tracker]} standard`, (close) => {
    const all = life.list('standard', (s) => s.season_id === season.id && s.tracker === tracker);
    const eff = weekSelect(season, effective);
    const cur = () => versionAt(all, eff.value) ?? all[0];
    const reason = h('input', { type: 'text', placeholder: 'Why (required)', maxlength: 200 });
    const box = problemsBox();
    let read;
    const holder = h('div', {});
    const build = () => {
      const c = cur() ?? {};
      if (tracker === 'body') {
        const target = numInput(c.target ?? 16);
        const zero = numInput(c.zero_at ?? 22);
        holder.replaceChildren(h('div', { class: 'grid2' }, field('Full marks at or below (% body fat)', target), field('Zero at (% body fat)', zero)),
          h('p', { class: 'hint' }, 'Scored from the latest InBody scan in the season, straight line between the two.'));
        read = () => ({ direction: 'at_most', target: Number(target.value), zero_at: Number(zero.value) });
      } else {
        const unit = { food: 'days', training: 'sessions', sleep: 'nights', steps: 'steps' }[tracker];
        const vf = versionFields(c, { unit, metric: TRACKER_METRIC[tracker] });
        holder.replaceChildren(vf.el);
        read = vf.read;
      }
    };
    eff.addEventListener('change', build);
    build();
    const what = { food: 'A day counts when food is logged and calories are within the target ± band (Food targets in Settings).', training: 'Sessions from Apple Health, Apple Workout and Heavy merged.', sleep: 'A night counts when sleep starts by the cut-off in Settings.', steps: 'Daily steps from Apple Health.', body: '' }[tracker];
    return h('div', { class: 'form' }, h('p', { class: 'hint' }, `What a good week looks like. ${what}`), field('Starts', eff), holder, field('Reason', reason), box,
      h('button', { class: 'btn primary block', type: 'button', onclick: () => {
        const vals = read();
        const initial = isSetup(season, eff.value);
        const problems = [];
        if (!eff.value) problems.push('Pick the week it starts.');
        if (!initial && !reason.value.trim()) problems.push('Give a reason for the change.');
        if (tracker === 'body' && (!Number.isFinite(vals.target) || !Number.isFinite(vals.zero_at) || vals.zero_at <= vals.target)) problems.push('"Zero at" must be above the full-marks value.');
        if (tracker !== 'body' && !vals.off && !vals.days_minimum && !vals.weekly_volume) problems.push('Set a days minimum, a weekly volume, or both.');
        if (!showProblems(box, problems)) return;
        life.save({ id: life.newId(), kind: 'standard', season_id: season.id, tracker, effective_week: eff.value, ...vals, reason: reason.value.trim() || 'Setup', initial });
        toast('Standard saved'); close();
      } }, 'Save standard'));
  });
}

// ---- Life Score weights ---------------------------------------------------------------------------------
export function openWeightsEditor(season, { effective = null } = {}) {
  openSheet('Life Score weights', (close) => {
    const ctx = life.context();
    const eff = weekSelect(season, effective);
    const inputs = {};
    const floorIns = {};
    const bucketIns = {};
    const total = h('span', { class: 'w-total' });
    const box = problemsBox();
    const reason = h('input', { type: 'text', placeholder: 'Why (required)', maxlength: 200 });
    const on = (c) => c === 'goals' || c === 'tasks' || !!season.trackers?.[c];
    const holder = h('div', { class: 'stack-s' });
    const upd = () => {
      const t = COMPONENTS.reduce((a, c) => a + (Number(inputs[c].value) || 0), 0);
      total.textContent = `Total ${t}`;
      total.className = `w-total ${t === 100 ? 'ok' : 'bad'}`;
    };
    const build = () => {
      const w = weightsAt(ctx, season, eff.value || weekStart(season.start));
      holder.replaceChildren(
        h('div', { class: 'group' }, COMPONENTS.map((c) => {
          inputs[c] = numInput(on(c) ? w.weights[c] : 0, { class: 'w-in', disabled: !on(c), oninput: upd });
          return h('label', { class: 'row w-row' }, h('span', { class: 'row-main' }, h('span', { class: 'row-label' }, COMPONENT_LABEL[c]),
            h('span', { class: 'entry-sub' }, !on(c) ? 'Tracker off this season' : c === 'goals' || c === 'tasks' ? 'No floor' : `Floor ${w.floors[c]}`)), inputs[c]);
        })),
        h('details', { class: 'help' }, h('summary', {}, 'Floors and goal buckets'),
          h('p', { class: 'hint' }, 'Every tracker that is on keeps at least its floor, so it always counts for something.'),
          h('div', { class: 'grid3' }, TRACKERS.map((t) => { floorIns[t] = numInput(w.floors[t]); return field(`${TRACKER_LABEL[t]} floor`, floorIns[t]); })),
          h('p', { class: 'hint' }, 'Season goals score: bucket weights, shared equally among the goals in each bucket.'),
          h('div', { class: 'grid3' }, BUCKETS.map((b) => { bucketIns[b] = numInput(w.buckets[b]); return field(BUCKET_LABEL[b], bucketIns[b]); }))));
      upd();
    };
    eff.addEventListener('change', build);
    build();
    return h('div', { class: 'form' }, field('Starts', eff), h('div', { class: 'w-head' }, h('span', { class: 'hint' }, 'Must add up to 100.'), total), holder, field('Reason', reason), box,
      h('button', { class: 'btn primary block', type: 'button', onclick: () => {
        const weights = Object.fromEntries(COMPONENTS.map((c) => [c, Number(inputs[c].value) || 0]));
        const floors = { goals: 0, tasks: 0, ...Object.fromEntries(TRACKERS.map((t) => [t, Number(floorIns[t].value) || 0])) };
        const buckets = Object.fromEntries(BUCKETS.map((b) => [b, Number(bucketIns[b].value) || 0]));
        const initial = isSetup(season, eff.value);
        const problems = [...checkWeights(weights, floors, season.trackers), ...checkBuckets(buckets)];
        if (!eff.value) problems.push('Pick the week it starts.');
        if (!initial && !reason.value.trim()) problems.push('Give a reason for the change.');
        if (!showProblems(box, problems)) return;
        life.save({ id: life.newId(), kind: 'weights', season_id: season.id, effective_week: eff.value, weights, floors, buckets, reason: reason.value.trim() || 'Setup', initial });
        toast('Weights saved'); close();
      } }, 'Save weights'));
  });
}

// ---- tasks ------------------------------------------------------------------------------------------------
export function openTaskEditor(season, task = null) {
  openSheet(task ? 'Edit task' : 'New task', (close) => {
    const ctx = life.context();
    const name = h('input', { type: 'text', value: task?.name ?? '', placeholder: 'Foam rolling', maxlength: 60 });
    const s = task?.schedule ?? { type: 'daily' };
    const dayBtns = WEEKDAYS.map((d, i) => h('button', { type: 'button', class: 'daychip', 'aria-pressed': String((s.days ?? []).includes(i)), onclick: (e) => e.currentTarget.setAttribute('aria-pressed', String(e.currentTarget.getAttribute('aria-pressed') !== 'true')) }, d.slice(0, 2)));
    const daysRow = h('div', { class: 'daychips' }, dayBtns);
    const remindDay = h('select', {}, WEEKDAYS.map((d, i) => h('option', { value: i }, `Remind on ${d}`)));
    remindDay.value = String(s.remind_day ?? 6);
    const type = segmented([{ value: 'daily', label: 'Every day' }, { value: 'days', label: 'Some days' }, { value: 'weekly', label: 'Weekly' }], s.type, (v) => { daysRow.hidden = v !== 'days'; remindDay.hidden = v !== 'weekly'; }, 'Repeats');
    daysRow.hidden = s.type !== 'days';
    remindDay.hidden = s.type !== 'weekly';
    const time = h('input', { type: 'time', value: task?.reminder_time ?? '' });
    const goal = h('select', {}, h('option', { value: '' }, 'Stands alone'), ctx.goals.filter((g) => g.season_id === season?.id).map((g) => h('option', { value: g.id }, `Supports ${g.name}`)));
    goal.value = task?.supports_goal_id ?? '';
    const every = switchRow('Carry across all seasons', task ? !task.season_id : false);
    const active = switchRow('Active', task ? task.active !== false : true);
    const box = problemsBox();
    return h('div', { class: 'form' },
      field('Name', name),
      h('div', { class: 'field' }, h('span', { class: 'field-label' }, 'Repeats'), type), daysRow, remindDay,
      field('Reminder (optional)', time, 'A notification at this time if it is not ticked yet. Clear it for no reminder.'),
      season ? field('Linked goal', goal) : null, every.el, active.el,
      h('p', { class: 'hint' }, 'Tasks carry no Life Score weight unless you give the Tasks part a weight.'), box,
      h('button', { class: 'btn primary block', type: 'button', onclick: () => {
        const t = type.get();
        const schedule = t === 'days' ? { type: 'days', days: dayBtns.map((b, i) => (b.getAttribute('aria-pressed') === 'true' ? i : -1)).filter((i) => i >= 0) } : t === 'weekly' ? { type: 'weekly', remind_day: Number(remindDay.value) } : { type: 'daily' };
        const next = { ...(task ?? { id: life.newId(), kind: 'task', sort: life.list('task').length }), name: name.value.trim(), schedule, reminder_time: time.value || '',
          supports_goal_id: goal.value || null, season_id: every.input.checked ? null : season?.id ?? task?.season_id ?? null, active: active.input.checked };
        if (!showProblems(box, checkTask(next))) return;
        life.save(next);
        toast('Task saved'); close();
      } }, 'Save task'),
      task ? h('button', { class: 'btn danger-outline block', type: 'button', onclick: () => { life.remove(task.id); toast('Task deleted'); close(); } }, 'Delete task') : null);
  });
}

export const fmtSeasonDates = (s) => `${fmtDMY(s.start)} – ${fmtDMY(s.end)}`;
