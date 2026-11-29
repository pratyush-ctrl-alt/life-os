// Trends: Life Score by week, per component and per target, across the season or all history.
// Markers under the line show where a target, standard or weights changed, and check-ins; tap one to
// read its reason.

import { h } from '../../util.js';
import { largeTitle, segmented, openSheet } from '../../components.js';
import * as life from '../store.js';
import { scoreRange, changeMarkers } from '../engine.js';
import { seasonForDate, liveSeasons, COMPONENTS } from '../model.js';
import { istParts, weekStart, fmtDM, fmtWeek, addDays } from '../dates.js';
import { scoreChart, sparkline, scoreText, componentLabel, COMPONENT_COLOR, pct, chip } from '../ui.js';

let range = 'season';

export function createInsightsView() {
  const el = h('section', { class: 'view life', id: 'view-insights', 'aria-label': 'Trends' });

  function render() {
    const today = istParts().date;
    const ctx = life.context(today);
    const ws = weekStart(today);
    const seasons = liveSeasons(ctx.seasons).sort((a, b) => a.start.localeCompare(b.start));
    const cur = seasonForDate(ctx.seasons, today) ?? seasons.filter((s) => s.start <= today).pop() ?? seasons[0];
    const seg = segmented([{ value: 'season', label: cur ? cur.name : 'Season' }, { value: 'all', label: 'All history' }], range, (v) => { range = v; render(); }, 'Range');
    if (!seasons.length) {
      el.replaceChildren(largeTitle('Trends'), h('div', { class: 'card' }, h('p', { class: 'empty' }, 'Trends appear once a season is running.')));
      return;
    }
    const from = range === 'season' && cur ? weekStart(cur.start) : weekStart(seasons[0].start);
    const to = range === 'season' && cur ? (weekStart(cur.end) < ws ? weekStart(cur.end) : ws) : ws;
    const weeks = scoreRange(ctx, from, to).filter((w) => w.season);
    const markersAll = changeMarkers(ctx);
    const markers = new Map();
    weeks.forEach((w, i) => { const m = markersAll.filter((x) => x.ws === w.ws); if (m.length) markers.set(i, m); });

    const points = weeks.map((w) => ({ label: fmtDM(w.ws), value: w.score === null ? null : pct(w.score), counts: w.counts, current: w.inProgress }));
    const counted = weeks.filter((w) => w.counts).length;
    const done = weeks.filter((w) => !w.inProgress);
    const avg = done.length ? Math.round(done.reduce((a, w) => a + (w.score ?? 0) * 100, 0) / done.filter((w) => w.score !== null).length || 0) : null;

    const chartCard = h('div', { class: 'card' },
      h('div', { class: 'card-head' }, h('h2', { class: 'card-title' }, 'Life Score by week'), h('span', { class: 'hint' }, `${counted} of ${done.length} weeks counted`)),
      scoreChart(points, { markers, onMarker: (list) => openMarkers(list) }),
      h('div', { class: 'legend-line' }, h('span', { class: 'lg' }, h('span', { class: 'lg-dot filled' }), 'week counted'), h('span', { class: 'lg' }, h('span', { class: 'lg-dot' }), 'did not count'), h('span', { class: 'lg' }, h('span', { class: 'lg-tri' }), 'change or check-in (tap)')),
      avg !== null && Number.isFinite(avg) ? h('p', { class: 'hint' }, `Average over finished weeks: ${avg}`) : null);

    // Per component: sparkline + latest
    const compCard = h('div', { class: 'group' }, COMPONENTS.filter((c) => weeks.some((w) => w.weights[c] > 0)).map((c) => {
      const vals = weeks.map((w) => { const p = w.parts.find((x) => x.key === c); return p?.score === null || p?.score === undefined || !(w.weights[c] > 0) ? null : pct(p.score); });
      const last = [...vals].reverse().find((v) => v !== null);
      return h('div', { class: 'row comp-trend' }, h('span', { class: 'comp-dot', style: `background:${COMPONENT_COLOR[c]}` }),
        h('span', { class: 'row-main' }, h('span', { class: 'row-label' }, componentLabel(c))), sparkline(vals, COMPONENT_COLOR[c]), h('span', { class: 'row-value num' }, last ?? '–'));
    }));

    // Per target: one row per target, one cell per week
    const tgtRows = [];
    const names = new Map();
    for (const w of weeks) for (const g of w.goals) for (const t of g.targets) names.set(t.target.id, `${g.goal.name}: ${t.target.name}`);
    for (const [id, name] of names) {
      tgtRows.push(h('tr', {}, h('th', {}, name), weeks.map((w) => {
        const t = w.goals.flatMap((g) => g.targets).find((x) => x.target.id === id);
        const s = t?.result?.score;
        return h('td', { class: `cell ${s === undefined || s === null ? 'none' : s >= 0.9999 ? 'full' : s >= 0.6 ? 'mid' : 'low'}` }, s === undefined || s === null ? (t?.off ? 'off' : '–') : scoreText(s));
      })));
    }
    const table = h('div', { class: 'card' }, h('h2', { class: 'card-title' }, 'Targets by week'),
      h('div', { class: 'scroll' }, h('table', { class: 'tbl heat' },
        h('thead', {}, h('tr', {}, h('th', {}, ''), weeks.map((w) => h('th', {}, fmtDM(w.ws))))),
        h('tbody', {}, tgtRows,
          h('tr', { class: 'sum' }, h('th', {}, 'Life Score'), weeks.map((w) => h('td', {}, scoreText(w.score), w.counts ? h('span', { class: 'cnt' }, '✓') : null)))))),
      h('p', { class: 'hint' }, 'Each week is scored with the targets that applied that week.'));

    const weekList = h('div', { class: 'group' }, weeks.slice().reverse().map((w) => h('div', { class: 'row' },
      h('span', { class: 'row-main' }, h('span', { class: 'row-label' }, fmtWeek(w.ws)), h('span', { class: 'entry-sub' }, [w.season.name, w.inProgress ? 'in progress' : null, w.checkin?.completed_at ? `check-in${w.checkin.late ? ' (late)' : ''}` : null].filter(Boolean).join(' · '))),
      w.counts ? chip('counted', 'accent') : null, h('span', { class: 'row-value num strong' }, scoreText(w.score)))));

    el.replaceChildren(largeTitle('Trends', range === 'season' && cur ? `${cur.name}` : 'All seasons'), seg, chartCard,
      h('h2', { class: 'section-title' }, 'Parts of the score'), compCard, table, h('h2', { class: 'section-title' }, 'Weeks'), weekList);
  }

  function openMarkers(list) {
    openSheet(`Week of ${fmtDM(list[0].ws)}`, () => h('div', { class: 'group' }, list.map((m) => h('div', { class: 'row' }, h('span', { class: 'row-main' },
      h('span', { class: 'row-label' }, m.kind === 'checkin' ? 'Check-in' : m.label),
      h('span', { class: 'entry-sub reason' }, m.kind === 'checkin' ? [m.record.went_right && `Right: ${m.record.went_right}`, m.record.went_wrong && `Wrong: ${m.record.went_wrong}`, m.record.messed_up && `Messed up: ${m.record.messed_up}`].filter(Boolean).join('\n') : m.reason || 'No reason given'))))));
  }

  return { el, title: 'Trends', update: render, onShow: render };
}

export { addDays };
