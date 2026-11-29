// Bottom sheets used from several Life OS screens: logging, details, the weekly check-in, notes, fixes.

import { h } from '../util.js';
import { openSheet, toast, field, numInput, nav } from '../components.js';
import * as life from './store.js';
import { scoreWeekFull, weightsAt, standardAt, dayValue } from './engine.js';
import { versionAt, METRICS, TRACKER_LABEL, COMPONENTS, seasonForDate } from './model.js';
import { addDays, fmtDay, fmtWeek, weekStart, istParts, nextWeekStart, fmtDM } from './dates.js';
import { BUCKET_LABEL, BUCKETS } from './score.js';
import { describeVersion, resultLine, statusText, scoreText, componentLabel, bar, COMPONENT_COLOR, fmtN, chip } from './ui.js';
import { openVersionEditor, openStandardEditor, openWeightsEditor } from './editors.js';

const today = () => istParts().date;

// ---- manual log -------------------------------------------------------------------------------------
export function openLogSheet(target, date = today()) {
  openSheet(target.name, (close) => {
    const wrap = h('div', { class: 'form' });
    const dateIn = h('input', { type: 'date', value: date, max: today() });
    const amount = numInput('', { placeholder: target.unit || 'amount' });
    const note = h('input', { type: 'text', placeholder: 'Note (optional)', maxlength: 200 });
    const listBox = h('div', {});
    const presets = (target.presets?.length ? target.presets : [15, 30, 60]).map(Number).filter((x) => x > 0);

    const add = (amt) => {
      const n = Number(String(amt).replace(',', '.'));
      if (!Number.isFinite(n) || n <= 0) { toast('Enter an amount above 0', 'bad'); return; }
      life.save({ id: life.newId(), kind: 'log', target_id: target.id, date: dateIn.value || today(), amount: n, note: note.value.trim() });
      toast(`Logged ${fmtN(n)} ${target.unit || ''} for ${fmtDay(dateIn.value || today())}`.trim());
      close();
    };
    const renderList = () => {
      const logs = life.list('log', (l) => l.target_id === target.id && l.date === dateIn.value).sort((a, b) => a.created_at.localeCompare(b.created_at));
      const total = logs.reduce((a, l) => a + (Number(l.amount) || 0), 0);
      listBox.replaceChildren(logs.length ? h('div', { class: 'stack-s' },
        h('p', { class: 'eyebrow' }, `${fmtDay(dateIn.value)} · ${fmtN(total)} ${target.unit || ''}`),
        h('div', { class: 'group' }, logs.map((l) => h('div', { class: 'row' },
          h('span', { class: 'row-main' }, h('span', { class: 'row-label' }, `${fmtN(l.amount)} ${target.unit || ''}`), l.note ? h('span', { class: 'entry-sub' }, l.note) : null),
          h('button', { class: 'link-btn danger-link', type: 'button', onclick: () => { life.remove(l.id); renderList(); toast('Deleted'); } }, 'Delete'))))) : h('p', { class: 'hint' }, `Nothing logged for ${fmtDay(dateIn.value)} yet.`));
    };
    dateIn.addEventListener('change', renderList);
    wrap.append(
      field('Day', dateIn, 'Back-fill any past day.'),
      h('div', { class: 'preset-row' }, presets.map((p) => h('button', { class: 'btn preset', type: 'button', onclick: () => add(p) }, `+${fmtN(p)}`, h('small', {}, target.unit || '')))),
      h('div', { class: 'grid2' }, field(`Other amount (${target.unit || 'amount'})`, amount), field('Note', note)),
      h('button', { class: 'btn primary block', type: 'button', onclick: () => add(amount.value) }, 'Log it'),
      listBox);
    renderList();
    setTimeout(() => amount.focus({ preventScroll: true }), 50);
    return wrap;
  });
}

// ---- a target's week in detail ----------------------------------------------------------------------
export function openTargetDetail(t, week) {
  const metric = t.metric ?? t.version?.source ?? t.target.source;
  openSheet(t.target.name, (close) => {
    const r = t.result;
    const m = METRICS[metric];
    const versions = (life.list('target_version', (v) => v.target_id === t.target.id)).sort((a, b) => a.effective_week.localeCompare(b.effective_week));
    const src = metric === 'manual' ? 'Logged by hand' : metric.startsWith('food') ? 'From the Food screens (calorie target and band in Settings)' : metric.startsWith('training') ? 'From Apple Health. One gym session recorded by both Apple Workout and Heavy counts once.' : metric.startsWith('sleep') ? `From Apple Health. A night counts when sleep starts by ${life.settings().health.sleep_cutoff} (Settings).` : 'From Apple Health';
    const season = week.season;
    return h('div', { class: 'form' },
      h('div', { class: 'card inset' },
        h('p', { class: 'td-rule' }, describeVersion(t.version, { unit: t.target.unit, metric })),
        h('p', { class: 'hint' }, src),
        r ? h('p', { class: 'td-res' }, `${resultLine(r, t.target.unit)} · ${statusText(r)}`) : h('p', { class: 'hint' }, t.noData ? 'No Apple Health sync covers this week yet, so it is left out rather than scored 0.' : 'Not scored this week.')),
      t.days?.length ? h('div', { class: 'group' }, t.days.map((d, i) => h('div', { class: 'row' },
        h('span', { class: 'row-main' }, h('span', { class: 'row-label' }, fmtDay(d.date))),
        h('span', { class: 'row-value' }, d.date > week.dates[week.dates.length - 1] || d.date > today() ? 'to come' : d.value === null ? 'no data' : m?.boolean ? (d.value ? 'counts' : 'no') : `${fmtN(d.value)} ${t.target.unit}`),
        r?.hits?.[i] ? chip('✓', 'accent') : null,
        metric !== 'manual' && d.date <= today() ? h('button', { class: 'link-btn', type: 'button', onclick: () => { close(); openOverrideSheet(metric, d.date, t.target.name); } }, 'Fix') : null))) : null,
      h('p', { class: 'eyebrow' }, 'Versions'),
      h('div', { class: 'group' }, versions.map((v) => h('div', { class: 'row' }, h('span', { class: 'row-main' },
        h('span', { class: 'row-label' }, `From ${fmtWeek(v.effective_week)}`),
        h('span', { class: 'entry-sub' }, describeVersion(v, { unit: t.target.unit, metric: v.source || t.target.source })),
        v.reason ? h('span', { class: 'entry-sub reason' }, v.reason) : null)))),
      metric === 'manual' ? h('button', { class: 'btn block', type: 'button', onclick: () => { close(); openLogSheet(t.target); } }, 'Log time') : null,
      season && season.end >= today() ? h('button', { class: 'btn block', type: 'button', onclick: () => { close(); openVersionEditor(t.target); } }, 'Change this target') : null);
  });
}

// ---- manual fix for an automatic day (e.g. lights out without the Watch on) ---------------------------
export function openOverrideSheet(metric, date, label = '') {
  const id = `${metric}:${date}`;
  const cur = life.get(id);
  const m = METRICS[metric];
  openSheet(`Fix ${fmtDay(date)}`, (close) => {
    const val = numInput(cur ? cur.value : '', { placeholder: m?.unit ?? '' });
    return h('div', { class: 'form' },
      h('p', { class: 'hint' }, `${label || m?.label}: replace what ${metric.startsWith('food') ? 'the Food log' : 'Apple Health'} says for this day. Use it when the data is wrong (for example, lights out on time but the Watch was charging).`),
      m?.boolean
        ? h('div', { class: 'row-btns' },
          h('button', { class: 'btn primary', type: 'button', onclick: () => { life.save({ id, kind: 'override', metric, date, value: 1 }); toast('Saved: counts'); close(); } }, 'Counts'),
          h('button', { class: 'btn', type: 'button', onclick: () => { life.save({ id, kind: 'override', metric, date, value: 0 }); toast('Saved: does not count'); close(); } }, 'Does not count'))
        : h('div', { class: 'stack-s' }, field(`Value (${m?.unit ?? ''})`, val), h('button', { class: 'btn primary block', type: 'button', onclick: () => {
          const n = Number(val.value);
          if (!Number.isFinite(n) || n < 0) { toast('Enter a number', 'bad'); return; }
          life.save({ id, kind: 'override', metric, date, value: n }); toast('Saved'); close();
        } }, 'Save')),
      cur ? h('button', { class: 'btn danger-outline block', type: 'button', onclick: () => { life.remove(id); toast('Back to the automatic value'); close(); } }, 'Remove the fix') : null);
  });
}

// ---- one Life Score component explained -------------------------------------------------------------
export function openComponentDetail(c, week) {
  openSheet(componentLabel(c), (close) => {
    const part = week.parts.find((p) => p.key === c);
    const share = week.life.effective[c];
    const season = week.season;
    const ctx = life.context();
    const rows = [];
    rows.push(h('div', { class: 'card inset' },
      h('div', { class: 'cd-top' }, h('span', { class: 'cd-score' }, part.score === null ? 'No data' : `${scoreText(part.score)}%`),
        h('span', { class: 'hint' }, `Weight ${week.weights[c]}${share !== undefined && Math.abs(share * 100 - week.weights[c]) > 0.5 ? ` (counts as ${Math.round(share * 100)} this week, after sharing out missing parts)` : ''}`)),
      part.score !== null ? bar(part.score, undefined, COMPONENT_COLOR[c]) : null));
    if (c === 'goals') {
      rows.push(h('p', { class: 'hint' }, `Buckets: ${BUCKETS.map((b) => `${BUCKET_LABEL[b]} ${week.buckets[b]}`).join(', ')}, shared equally among the goals in each. An empty bucket drops out.`));
      rows.push(h('div', { class: 'group' }, week.goals.map((g) => h('div', { class: 'row' }, h('span', { class: 'row-main' }, h('span', { class: 'row-label' }, g.goal.name), h('span', { class: 'entry-sub' }, BUCKET_LABEL[g.goal.bucket])), h('span', { class: 'row-value' }, g.score === null ? 'off' : `${scoreText(g.score)}%`)))));
      rows.push(h('p', { class: 'hint' }, `The week counts when the Main quest's days minimum is met and this score is at least ${Math.round(week.threshold * 100)}%.`));
    } else if (c === 'tasks') {
      rows.push(h('p', { class: 'hint' }, `${week.tasks.done} of ${week.tasks.due} due tasks done so far. A weekly task counts once.`));
    } else {
      const tr = week.trackers[c];
      const std = standardAt(ctx, season, c, week.ws);
      rows.push(h('p', { class: 'td-rule' }, `Standard: ${describeVersion(std, { metric: tr?.metric, unit: c === 'sleep' ? 'nights' : c === 'training' ? 'sessions' : c === 'food' ? 'days' : '' })}`));
      if (c === 'body') rows.push(h('p', { class: 'hint' }, tr?.scan ? `Latest scan in this season: ${tr.scan.value}% on ${fmtDM(tr.scan.date)} (${tr.scan.source}). Each week carries the latest scan until the next.` : 'No InBody scan in this season yet, so this part is skipped and its weight shared out.'));
      else if (tr?.result) rows.push(h('p', { class: 'hint' }, `${resultLine(tr.result)} · ${statusText(tr.result)}`));
      else if (tr?.noData) rows.push(h('p', { class: 'hint' }, 'No Apple Health sync covers this week, so this part shows "no data" and its weight is shared out instead of scoring 0.'));
      if (season && season.end >= today()) rows.push(h('button', { class: 'btn block', type: 'button', onclick: () => { close(); openStandardEditor(season, c); } }, `Change the ${TRACKER_LABEL[c].toLowerCase()} standard`));
    }
    if (season && season.end >= today()) rows.push(h('button', { class: 'btn block', type: 'button', onclick: () => { close(); openWeightsEditor(season); } }, 'Change weights'));
    return h('div', { class: 'form' }, rows);
  });
}

// ---- weekly check-in --------------------------------------------------------------------------------
export function openCheckin(ws) {
  const id = `checkin:${ws}`;
  const ctx = life.context();
  const week = scoreWeekFull(ctx, ws);
  const existing = life.get(id);
  const draftKey = `life.checkin.draft.${ws}`;
  let draft = {};
  try { draft = JSON.parse(localStorage.getItem(draftKey) || '{}'); } catch { /* none */ }
  openSheet(`Check-in · ${fmtWeek(ws)}`, (close) => {
    if (!week.season) return h('p', { class: 'hint' }, 'This week is outside every season.');
    const ta = (k, label, ph) => {
      const t = h('textarea', { rows: 3, placeholder: ph, maxlength: 2000 }, '');
      t.value = existing?.[k] ?? draft[k] ?? '';
      t.addEventListener('input', () => { draft[k] = t.value; try { localStorage.setItem(draftKey, JSON.stringify(draft)); } catch { /* ignore */ } });
      return [k, field(label, t), t];
    };
    const fields = [ta('went_right', 'What went right', 'One or two lines'), ta('went_wrong', 'What went wrong', 'One or two lines'), ta('messed_up', 'Where I messed up', 'Honest, short')];
    const next = nextWeekStart(ws) > nextWeekStart(today()) ? nextWeekStart(ws) : nextWeekStart(today());
    const goals = week.goals.flatMap((g) => g.targets.map((t) => ({ g, t })));
    return h('div', { class: 'form' },
      h('div', { class: 'card inset ci-summary' },
        h('div', { class: 'cd-top' }, h('span', { class: 'cd-score' }, `${scoreText(week.score)}`), h('span', { class: 'hint' }, `Life Score${week.inProgress ? ' so far' : ''} · ${week.counts ? 'week counts' : 'week does not count'}`)),
        h('div', { class: 'ci-parts' }, COMPONENTS.filter((c) => week.weights[c] > 0).map((c) => {
          const p = week.parts.find((x) => x.key === c);
          return h('span', { class: 'ci-part' }, h('span', { class: 'comp-dot', style: `background:${COMPONENT_COLOR[c]}` }), `${componentLabel(c)} ${p.score === null ? '–' : scoreText(p.score)}`);
        })),
        h('div', { class: 'group' }, goals.map(({ g, t }) => h('div', { class: 'row' },
          h('span', { class: 'row-main' }, h('span', { class: 'row-label' }, `${g.goal.name}: ${t.target.name}`), h('span', { class: 'entry-sub' }, t.result ? resultLine(t.result, t.target.unit) : t.off ? 'Off' : 'No data')),
          h('span', { class: 'row-value' }, t.result ? `${scoreText(t.result.score)}%` : '–'))))),
      fields.map((f) => f[1]),
      h('details', { class: 'help' }, h('summary', {}, `Adjust next week (from ${fmtDM(next)})`),
        h('p', { class: 'hint' }, 'Each change becomes a new version with your reason. Past weeks keep the values they had.'),
        h('div', { class: 'group' },
          goals.map(({ g, t }) => h('button', { class: 'row', type: 'button', onclick: () => openVersionEditor(t.target, { effective: next }) }, h('span', { class: 'row-main' }, h('span', { class: 'row-label' }, t.target.name), h('span', { class: 'entry-sub' }, g.goal.name)), h('span', { class: 'chev' }))),
          Object.values(week.trackers).filter((x) => x.on).map((x) => h('button', { class: 'row', type: 'button', onclick: () => openStandardEditor(week.season, x.tracker, { effective: next }) }, h('span', { class: 'row-main' }, h('span', { class: 'row-label' }, `${TRACKER_LABEL[x.tracker]} standard`)), h('span', { class: 'chev' }))),
          h('button', { class: 'row', type: 'button', onclick: () => openWeightsEditor(week.season, { effective: next }) }, h('span', { class: 'row-main' }, h('span', { class: 'row-label' }, 'Life Score weights')), h('span', { class: 'chev' })))),
      h('button', { class: 'btn primary block big', type: 'button', onclick: () => {
        const vals = Object.fromEntries(fields.map(([k, , t]) => [k, t.value.trim()]));
        if (!vals.went_right && !vals.went_wrong && !vals.messed_up) { toast('Write at least one line', 'bad'); return; }
        const t = today();
        const dueDate = addDays(ws, Number(life.settings().checkin.day ?? 6));
        life.save({
          id, kind: 'checkin', season_id: week.season.id, week_start: ws, ...vals,
          completed_at: existing?.completed_at ?? new Date().toISOString(), late: existing?.late ?? t > dueDate,
          snapshot: { life: week.score, goals: week.seasonGoals.score, counts: week.counts, parts: Object.fromEntries(week.parts.map((p) => [p.key, p.score])) },
        });
        try { localStorage.removeItem(draftKey); } catch { /* ignore */ }
        toast(existing ? 'Check-in updated' : 'Check-in saved');
        close();
      } }, existing ? 'Update check-in' : 'Complete check-in'));
  });
}

// ---- notes -------------------------------------------------------------------------------------------
export function openNoteSheet(note = null, { date: defDate = null } = {}) {
  openSheet(note ? 'Note' : 'New note', (close) => {
    const ctx = life.context();
    const date = h('input', { type: 'date', value: note?.date ?? defDate ?? today(), max: today() });
    const text = h('textarea', { rows: 6, placeholder: 'A trip reflection, a decision, anything worth keeping', maxlength: 5000 });
    text.value = note?.text ?? '';
    const season = seasonForDate(ctx.seasons, note?.date ?? defDate ?? today());
    const goal = h('select', {}, h('option', { value: '' }, 'No goal'), ctx.goals.filter((g) => !season || g.season_id === season.id).map((g) => h('option', { value: g.id }, g.name)));
    goal.value = note?.goal_id ?? '';
    return h('div', { class: 'form' }, field('Date', date), field('Note', text), field('Goal (optional)', goal),
      h('button', { class: 'btn primary block', type: 'button', onclick: () => {
        if (!text.value.trim()) { toast('Write something first', 'bad'); return; }
        life.save({ ...(note ?? {}), id: note?.id ?? life.newId(), kind: 'note', date: date.value || today(), text: text.value.trim(), goal_id: goal.value || null });
        toast('Note saved'); close();
      } }, 'Save note'),
      note ? h('button', { class: 'btn danger-outline block', type: 'button', onclick: () => { life.remove(note.id); toast('Note deleted'); close(); } }, 'Delete note') : null);
  });
}

export { versionAt, weightsAt, dayValue, weekStart, nav };
