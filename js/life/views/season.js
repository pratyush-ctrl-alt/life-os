// Season: the season overview, then editors for goals, targets and their versions, tracker standards,
// weights, tasks and reminders; the check-in and notes timeline; past seasons; New season; Settings.

import { h } from '../../util.js';
import { nav, largeTitle, segmented } from '../../components.js';
import * as life from '../store.js';
import { versionAt, METRICS, seasonState, seasonWeeks, TRACKERS, TRACKER_LABEL, TRACKER_METRIC, COMPONENTS, COMPONENT_LABEL } from '../model.js';
import { weightsAt, standardAt, scoreWeekFull } from '../engine.js';
import { describeSchedule } from '../tasks.js';
import { istParts, weekStart, fmtWeek, fmtDay, fmtDMY } from '../dates.js';
import { BUCKETS, BUCKET_LABEL } from '../score.js';
import { describeVersion, chip, scoreText, goalColor } from '../ui.js';
import {
  openSeasonEditor, openGoalEditor, openTargetEditor, openVersionEditor, openStandardEditor, openWeightsEditor, openTaskEditor,
  openNewSeason, switchOnSeason, fmtSeasonDates,
} from '../editors.js';
import { openCheckin, openNoteSheet } from '../sheets.js';

let pickedId = null;

const STATE_LABEL = { draft: 'Draft', upcoming: 'Upcoming', current: 'Running', past: 'Archived' };

export function createSeasonView() {
  const el = h('section', { class: 'view life', id: 'view-season', 'aria-label': 'Season' });

  function render() {
    const today = istParts().date;
    const ctx = life.context(today);
    const seasons = ctx.seasons.slice().sort((a, b) => b.start.localeCompare(a.start));
    const current = seasons.find((s) => seasonState(s, today) === 'current');
    const s = seasons.find((x) => x.id === pickedId) ?? current ?? seasons.find((x) => seasonState(x, today) === 'upcoming') ?? seasons.find((x) => x.status === 'draft') ?? seasons[0];
    const settingsBtn = h('button', { class: 'round-btn gear', type: 'button', 'aria-label': 'Settings', onclick: () => nav.go('settings') }, gearIcon());

    if (!s) {
      el.replaceChildren(largeTitle('Season', 'Nothing set up yet', settingsBtn),
        h('div', { class: 'card' }, h('p', {}, 'A season is a stretch of weeks (any length) with its own goals, targets, tracker standards, Life Score weights and tasks.'),
          h('button', { class: 'btn primary block', type: 'button', onclick: () => openNewSeason() }, 'New season')));
      return;
    }
    const state = seasonState(s, today);
    const ro = state === 'past';
    const weeks = seasonWeeks(s);
    const curWs = weekStart(today);
    const viewWs = state === 'current' ? curWs : state === 'past' ? weeks[weeks.length - 1] : weeks[0];
    const wkIdx = weeks.indexOf(curWs) + 1;

    // Picker
    const picker = seasons.length > 1 ? h('select', { class: 'season-pick', 'aria-label': 'Season', onchange: (e) => { pickedId = e.target.value; render(); } },
      seasons.map((x) => h('option', { value: x.id }, `${x.name} (${STATE_LABEL[seasonState(x, today)]})`))) : null;
    if (picker) picker.value = s.id;

    const nodes = [largeTitle(s.name, `${fmtSeasonDates(s)} · ${weeks.length} weeks${state === 'current' ? ` · week ${wkIdx}` : ''}`, settingsBtn)];
    if (picker) nodes.push(picker);

    // Overview
    nodes.push(h('div', { class: 'card season-ov' },
      h('div', { class: 'ov-top' }, chip(STATE_LABEL[state], state === 'current' ? 'accent' : state === 'draft' ? 'warn' : ''),
        h('span', { class: 'hint' }, `Trackers: ${TRACKERS.filter((t) => s.trackers?.[t]).map((t) => TRACKER_LABEL[t]).join(', ') || 'none'}`)),
      h('p', { class: 'hint' }, `A week counts when the Main quest's days minimum is met and season goals reach ${s.counts_threshold ?? 80}%.`),
      ro ? h('p', { class: 'hint' }, 'This season has ended. It is kept read-only for the year-end review; notes can still be added.') : null,
      h('div', { class: 'row-btns' },
        !ro ? h('button', { class: 'btn small', type: 'button', onclick: () => openSeasonEditor(s) }, 'Edit season') : null,
        s.status === 'draft' ? h('button', { class: 'btn small primary', type: 'button', onclick: () => { if (switchOnSeason(s)) render(); } }, 'Switch on') : null,
        h('button', { class: 'btn small', type: 'button', onclick: () => openNewSeason() }, 'New season'))));

    // Goals and targets
    const goals = ctx.goals.filter((g) => g.season_id === s.id);
    const goalsBox = h('div', { class: 'stack' }, h('h2', { class: 'section-title' }, 'Goals and targets', !ro ? h('button', { class: 'link-btn', type: 'button', onclick: () => openGoalEditor(s) }, 'Add goal') : null));
    for (const b of BUCKETS) {
      const gs = goals.filter((g) => g.bucket === b);
      if (!gs.length) continue;
      goalsBox.append(h('p', { class: 'eyebrow' }, BUCKET_LABEL[b]));
      for (const g of gs) {
        const gi = goals.indexOf(g);
        const targets = ctx.targets.filter((t) => t.goal_id === g.id);
        goalsBox.append(h('div', { class: 'group' },
          h('button', { class: 'row goal-row', type: 'button', disabled: ro, onclick: () => openGoalEditor(s, g) },
            h('span', { class: 'goal-bar', style: `background:${goalColor(gi)}` }),
            h('span', { class: 'row-main' }, h('span', { class: 'row-label strong' }, g.name), g.why ? h('span', { class: 'entry-sub' }, g.why) : null), !ro ? h('span', { class: 'chev' }) : null),
          targets.map((t) => {
            const vs = ctx.versions.get(t.id) ?? [];
            const now = versionAt(vs, viewWs);
            const later = vs.filter((v) => v.effective_week > viewWs).sort((a, b2) => a.effective_week.localeCompare(b2.effective_week));
            return h('button', { class: 'row', type: 'button', onclick: () => (ro ? null : openVersionEditor(t)) },
              h('span', { class: 'row-main' },
                h('span', { class: 'row-label' }, t.name, h('span', { class: 'src' }, t.source === 'manual' ? 'own log' : `from ${METRICS[t.source]?.tracker ?? 'tracker'}`)),
                h('span', { class: 'entry-sub' }, now ? describeVersion(now, { unit: t.unit, metric: now.source || t.source }) : 'Starts later'),
                later.map((v) => h('span', { class: 'entry-sub sched' }, `From ${fmtWeek(v.effective_week)}: ${describeVersion(v, { unit: t.unit, metric: v.source || t.source })}${v.reason ? ` (${v.reason})` : ''}`))),
              !ro ? h('span', { class: 'chev' }) : null);
          }),
          !ro ? h('div', { class: 'row-actions' },
            h('button', { class: 'link-btn', type: 'button', onclick: () => openTargetEditor(g) }, 'Add target'),
            targets.length ? h('button', { class: 'link-btn', type: 'button', onclick: () => pickTarget(targets, g) }, 'Rename / delete a target') : null) : null));
      }
    }
    if (!goals.length) goalsBox.append(h('div', { class: 'card' }, h('p', { class: 'empty' }, 'No goals yet.')));
    nodes.push(goalsBox);

    // Tracker standards
    nodes.push(h('div', { class: 'stack' }, h('h2', { class: 'section-title' }, 'Tracker standards'), h('p', { class: 'hint' }, 'What a good week looks like for each tracker.'),
      h('div', { class: 'group' }, TRACKERS.filter((t) => s.trackers?.[t]).map((t) => {
        const std = standardAt(ctx, s, t, viewWs);
        return h('button', { class: 'row', type: 'button', onclick: () => (ro ? null : openStandardEditor(s, t)) },
          h('span', { class: 'row-main' }, h('span', { class: 'row-label' }, TRACKER_LABEL[t]),
            h('span', { class: 'entry-sub' }, std ? describeVersion(std, { metric: TRACKER_METRIC[t], unit: { food: 'days', training: 'sessions', sleep: 'h', steps: 'steps' }[t] }) : 'Not set')),
          !ro ? h('span', { class: 'chev' }) : null);
      }))));

    // Weights
    const w = weightsAt(ctx, s, viewWs);
    nodes.push(h('div', { class: 'stack' }, h('h2', { class: 'section-title' }, 'Life Score weights'),
      h('button', { class: 'card weights-card', type: 'button', onclick: () => (ro ? null : openWeightsEditor(s)) },
        h('div', { class: 'wbar' }, COMPONENTS.filter((c) => w.weights[c] > 0).map((c) => h('span', { class: 'wseg', style: `flex:${w.weights[c]};background:var(--c-${c})`, title: COMPONENT_LABEL[c] }))),
        h('div', { class: 'wlegend' }, COMPONENTS.map((c) => h('span', { class: `wl${w.weights[c] > 0 ? '' : ' zero'}` }, h('span', { class: 'comp-dot', style: `background:var(--c-${c})` }), `${COMPONENT_LABEL[c]} ${w.weights[c]}`))),
        h('span', { class: 'hint' }, `Goal buckets: ${BUCKETS.map((b) => `${BUCKET_LABEL[b]} ${w.buckets[b]}`).join(' · ')}${!ro ? ' · tap to change' : ''}`))));

    // Tasks
    const tasks = ctx.tasks.filter((t) => !t.season_id || t.season_id === s.id);
    nodes.push(h('div', { class: 'stack' }, h('h2', { class: 'section-title' }, 'Tasks and reminders', !ro ? h('button', { class: 'link-btn', type: 'button', onclick: () => openTaskEditor(s) }, 'Add task') : null),
      h('div', { class: 'group' }, tasks.length ? tasks.map((t) => {
        const g = t.supports_goal_id ? life.get(t.supports_goal_id) : null;
        return h('button', { class: 'row', type: 'button', onclick: () => openTaskEditor(s, t) },
          h('span', { class: 'row-main' }, h('span', { class: `row-label${t.active === false ? ' muted' : ''}` }, t.name),
            h('span', { class: 'entry-sub' }, [describeSchedule(t.schedule), t.reminder_time ? `reminder ${t.reminder_time}` : 'no reminder', g ? `supports ${g.name}` : null, !t.season_id ? 'every season' : null, t.active === false ? 'paused' : null].filter(Boolean).join(' · '))),
          h('span', { class: 'chev' }));
      }) : h('p', { class: 'row empty' }, 'No tasks yet.'))));

    // Timeline: check-ins, changes, notes
    const items = [];
    for (const c of ctx.checkins.values()) if (c.season_id === s.id || (c.week_start >= weekStart(s.start) && c.week_start <= s.end)) items.push({ at: c.week_start, sort: c.completed_at ?? c.week_start, kind: 'checkin', rec: c });
    for (const [tid, vs] of ctx.versions) {
      const t = ctx.targets.find((x) => x.id === tid);
      if (!t || !goals.some((g) => g.id === t.goal_id)) continue;
      for (const v of vs) if (!v.initial) items.push({ at: v.effective_week, sort: v.created_at ?? v.effective_week, kind: 'change', title: `${t.name} changed`, rec: v, desc: describeVersion(v, { unit: t.unit, metric: v.source || t.source }) });
    }
    for (const st of ctx.standards.filter((x) => x.season_id === s.id && !x.initial)) items.push({ at: st.effective_week, sort: st.created_at ?? st.effective_week, kind: 'change', title: `${TRACKER_LABEL[st.tracker]} standard changed`, rec: st, desc: describeVersion(st, { metric: TRACKER_METRIC[st.tracker] }) });
    for (const wt of ctx.weights.filter((x) => x.season_id === s.id && !x.initial)) items.push({ at: wt.effective_week, sort: wt.created_at ?? wt.effective_week, kind: 'change', title: 'Weights changed', rec: wt, desc: COMPONENTS.map((c) => `${COMPONENT_LABEL[c]} ${wt.weights[c]}`).join(', ') });
    for (const n of ctx.notes.filter((x) => x.date >= s.start && x.date <= s.end)) items.push({ at: n.date, sort: n.date, kind: 'note', rec: n });
    items.sort((a, b) => b.at.localeCompare(a.at) || String(b.sort).localeCompare(String(a.sort)));
    const pastWeeks = weeks.filter((x) => x < curWs || (x === curWs && istParts().weekday === 6));
    const missing = pastWeeks.filter((x) => !ctx.checkins.get(x)?.completed_at);
    nodes.push(h('div', { class: 'stack' }, h('h2', { class: 'section-title' }, 'Timeline', h('button', { class: 'link-btn', type: 'button', onclick: () => openNoteSheet() }, 'Add note')),
      missing.length ? h('div', { class: 'group' }, missing.map((x) => h('button', { class: 'row', type: 'button', onclick: () => openCheckin(x) }, h('span', { class: 'row-main' }, h('span', { class: 'row-label' }, `Check-in for ${fmtWeek(x)}`), h('span', { class: 'entry-sub' }, 'Not done yet')), chip('Open', 'warn')))) : null,
      h('div', { class: 'timeline' }, items.length ? items.map((it) => timelineItem(it)) : h('p', { class: 'hint' }, 'Check-ins, changes with their reasons, and notes collect here.'))));

    // Archive
    const past = seasons.filter((x) => seasonState(x, today) === 'past' && x.id !== s.id);
    if (past.length) {
      nodes.push(h('div', { class: 'stack' }, h('h2', { class: 'section-title' }, 'Past seasons'), h('div', { class: 'group' }, past.map((x) => h('button', { class: 'row', type: 'button', onclick: () => { pickedId = x.id; render(); window.scrollTo(0, 0); } },
        h('span', { class: 'row-main' }, h('span', { class: 'row-label' }, x.name), h('span', { class: 'entry-sub' }, fmtSeasonDates(x))), h('span', { class: 'chev' }))))));
    }
    nodes.push(h('button', { class: 'btn block', type: 'button', onclick: () => nav.go('settings') }, 'Settings'));
    el.replaceChildren(...nodes);
  }

  function timelineItem(it) {
    if (it.kind === 'checkin') {
      const c = it.rec;
      return h('button', { class: 'tl-item', type: 'button', onclick: () => openCheckin(c.week_start) }, h('span', { class: 'tl-dot checkin' }),
        h('span', { class: 'tl-body' }, h('span', { class: 'tl-title' }, `Check-in · ${fmtWeek(c.week_start)}`, c.late ? chip('late', 'warn') : null, c.snapshot?.life !== undefined && c.snapshot?.life !== null ? chip(`Score ${scoreText(c.snapshot.life)}`) : null),
          c.went_right ? h('span', { class: 'tl-text' }, `Right: ${c.went_right}`) : null,
          c.went_wrong ? h('span', { class: 'tl-text' }, `Wrong: ${c.went_wrong}`) : null,
          c.messed_up ? h('span', { class: 'tl-text' }, `Messed up: ${c.messed_up}`) : null));
    }
    if (it.kind === 'note') {
      return h('button', { class: 'tl-item', type: 'button', onclick: () => openNoteSheet(it.rec) }, h('span', { class: 'tl-dot note' }),
        h('span', { class: 'tl-body' }, h('span', { class: 'tl-title' }, `Note · ${fmtDay(it.rec.date)}`), h('span', { class: 'tl-text' }, it.rec.text)));
    }
    return h('div', { class: 'tl-item' }, h('span', { class: 'tl-dot change' }),
      h('span', { class: 'tl-body' }, h('span', { class: 'tl-title' }, `${it.title} · from ${fmtWeek(it.at)}`), h('span', { class: 'tl-text' }, it.desc), it.rec.reason ? h('span', { class: 'tl-text reason' }, `Reason: ${it.rec.reason}`) : null));
  }

  function pickTarget(targets, goal) {
    import('../../components.js').then(({ openSheet }) => openSheet('Which target?', (close) => h('div', { class: 'group' }, targets.map((t) => h('button', { class: 'row', type: 'button', onclick: () => { close(); openTargetEditor(goal, t); } }, h('span', { class: 'row-main' }, h('span', { class: 'row-label' }, t.name)), h('span', { class: 'chev' }))))));
  }

  return { el, title: 'Season', update: render, onShow: render };
}

function gearIcon() {
  const ns = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(ns, 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('aria-hidden', 'true');
  for (const d of ['M4 7h10', 'M18 7h2', 'M4 17h2', 'M10 17h10', 'M16 4v6', 'M8 14v6']) {
    const p = document.createElementNS(ns, 'path');
    p.setAttribute('d', d);
    svg.append(p);
  }
  return svg;
}

export { segmented, fmtDMY, scoreWeekFull };
