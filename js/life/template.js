// Turns a season file (seed/*.json, or a season exported from the app) into records.
// The file format is friendlier than raw records: goals hold their targets, targets hold their versions.

import { weekStart } from './dates.js';
import { TRACKERS } from './model.js';

export function templateToRecords(tpl, newId, overrides = {}) {
  const s = { ...tpl.season, ...overrides };
  const ws = weekStart(s.start);
  const season = { id: newId(), kind: 'season', name: s.name, start: s.start, end: s.end, status: s.status ?? 'live', trackers: { food: true, training: true, sleep: true, body: true, steps: false, ...(s.trackers ?? {}) }, counts_threshold: s.counts_threshold ?? 80 };
  const out = [season];
  const goalIds = {};
  (tpl.goals ?? []).forEach((g, gi) => {
    const gid = newId();
    goalIds[g.key ?? g.name] = gid;
    out.push({ id: gid, kind: 'goal', season_id: season.id, name: g.name, bucket: g.bucket, why: g.why ?? '', sort: gi });
    for (const t of g.targets ?? []) {
      const tid = newId();
      out.push({ id: tid, kind: 'target', goal_id: gid, name: t.name, source: t.source ?? 'manual', unit: t.unit ?? '', presets: t.presets ?? [] });
      (t.versions ?? []).forEach((v, vi) => {
        const { effective_week, ...vals } = v;
        out.push({ id: newId(), kind: 'target_version', target_id: tid, effective_week: weekStart(effective_week ?? ws), ...vals, initial: vi === 0 });
      });
    }
  });
  for (const st of tpl.standards ?? []) {
    if (!TRACKERS.includes(st.tracker)) continue;
    const { effective_week, ...vals } = st;
    out.push({ id: newId(), kind: 'standard', season_id: season.id, effective_week: weekStart(effective_week ?? ws), ...vals, initial: !effective_week || weekStart(effective_week) === ws });
  }
  if (tpl.weights) out.push({ id: newId(), kind: 'weights', season_id: season.id, effective_week: ws, ...tpl.weights, initial: true });
  (tpl.tasks ?? []).forEach((t, i) => {
    out.push({
      id: newId(), kind: 'task', season_id: t.every_season ? null : season.id, name: t.name, schedule: t.schedule ?? { type: 'daily' },
      reminder_time: t.reminder_time ?? '', supports_goal_id: t.supports ? goalIds[t.supports] ?? null : null, active: true, sort: i,
    });
  });
  return out;
}
