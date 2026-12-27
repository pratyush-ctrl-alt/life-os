// The Life Score engine against a sample season: versions per week, missing data, weights, week counts.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { templateToRecords } from '../js/life/template.js';
import { buildContext, scoreWeekFull, changeMarkers, behindPace } from '../js/life/engine.js';
import { checkWeights, checkVersion, checkSeason, copySeason, versionAt, seasonForWeek, earliestEffectiveWeek, mergeSettings, suggestSeasonDates, seasonRecords, freshStartRecords } from '../js/life/model.js';
import { tasksForDay, weekTasks, doneSet } from '../js/life/tasks.js';
import { dueNotifications, inWindow } from '../js/life/notify.js';
import { istParts, addDays } from '../js/life/dates.js';
import { pct } from '../js/life/score.js';

const TPL = JSON.parse(readFileSync(new URL('./fixtures/season.json', import.meta.url)));
let n = 0;
const newId = () => `id${++n}`;
const base = () => { n = 0; return templateToRecords(TPL, newId); };
const find = (recs, kind, name) => recs.find((r) => r.kind === kind && r.name === name);
const FOOD_SETTINGS = { calorie_target: 2000, calorie_band_pct: 10 };

function ctxFor(records, { today = '2026-12-06', food = [], tracked = [] } = {}) {
  return buildContext({ records: [...records, ...tracked], food: { entries: food, settings: FOOD_SETTINGS }, today });
}
const log = (target, date, amount) => ({ id: newId(), kind: 'log', target_id: target.id, date, amount });
const meal = (date, kcal) => ({ id: newId(), date, kcal, deleted: false });
const W = (date, minutes = 60) => ({ id: newId(), kind: 'log', metric: 'workout', type: 'Running', date, minutes });
const night = (date, hours) => ({ id: `sleep:${date}`, kind: 'log', metric: 'sleep', date, minutes: hours * 60 });
const WEEK1 = ['2026-11-30', '2026-12-01', '2026-12-02', '2026-12-03', '2026-12-04', '2026-12-05', '2026-12-06'];

test('seed loads into one season with goals, targets, versions, standards, weights and tasks', () => {
  const r = base();
  const count = (k) => r.filter((x) => x.kind === k).length;
  assert.equal(count('season'), 1);
  assert.equal(count('goal'), 4);
  assert.equal(count('target'), 5);
  assert.equal(count('target_version'), 11);
  assert.equal(count('standard'), 5);
  assert.equal(count('weights'), 1);
  assert.equal(count('task'), 3);
  assert.equal(find(r, 'task', 'Medicines').season_id, null); // carries across seasons
  assert.equal(find(r, 'task', 'Foam rolling').supports_goal_id, find(r, 'goal', 'Body').id);
  assert.equal(r.find((x) => x.kind === 'weights').weights.tasks, 0);
});

test('the right version applies each week (race week, normal, away)', () => {
  const r = base();
  const t = find(r, 'target', 'Training sessions');
  const vs = r.filter((x) => x.kind === 'target_version' && x.target_id === t.id);
  assert.equal(versionAt(vs, '2026-11-30').weekly_volume, 3);
  assert.equal(versionAt(vs, '2026-12-07').weekly_volume, 5);
  assert.equal(versionAt(vs, '2026-12-14').weekly_volume, 5);
  assert.equal(versionAt(vs, '2026-12-21').weekly_volume, 3);
  assert.equal(versionAt(vs, '2026-11-23'), null);
});

test('a full week 1: GMAT 80%, Family off, trackers scored, Life Score assembled', () => {
  const r = base();
  const gmat = find(r, 'target', 'Study minutes');
  const recs = [...r, log(gmat, '2026-11-30', 120), log(gmat, '2026-12-02', 120), log(gmat, '2026-12-04', 120)];
  const food = WEEK1.slice(0, 5).map((d) => meal(d, 2000)); // 5 days within target
  const tracked = [W('2026-11-30'), W('2026-12-02'), W('2026-12-05'), ...WEEK1.map((d, i) => night(d, i < 5 ? 7.5 : 6))];
  const wk = scoreWeekFull(ctxFor(recs, { today: '2026-12-07', food, tracked }), '2026-11-30');
  const g = (name) => wk.goals.find((x) => x.goal.name === name);
  assert.equal(pct(g('GMAT').score), 80);
  assert.equal(g('Family').score, null); // off in Bangalore weeks
  assert.equal(g('Body').score, 1); // 5 calorie days, 3 sessions (race week)
  assert.equal(g('Sleep').score, 1); // 4 nights of 7 h needed
  assert.equal(wk.trackers.food.score, 1);
  assert.equal(pct(wk.trackers.training.score), 75); // 3 of 4 sessions
  assert.equal(wk.trackers.body.noData, true); // no scan this season yet: skipped
  assert.ok(wk.life.skipped.includes('body'));
  assert.equal(wk.mainDaysMet, false); // GMAT 3 of 4 days
  assert.equal(wk.counts, false);
  // goals: (0.8*50 + 1*35 + 1*15) / 100 = 0.9
  assert.equal(pct(wk.seasonGoals.score), 90);
  // life: (40*0.9 + 20*1 + 20*0.75 + 15*1) / 95
  assert.equal(pct(wk.score), Math.round(((40 * 0.9 + 20 + 15 + 15) / 95) * 100));
});

test('week counts when the Main quest days minimum is met and goals are at least 80%', () => {
  const r = base();
  const gmat = find(r, 'target', 'Study minutes');
  const recs = [...r, ...WEEK1.slice(0, 4).map((d) => log(gmat, d, 105))];
  const wk = scoreWeekFull(ctxFor(recs, { today: '2026-12-07', tracked: [W('2026-11-30'), W('2026-12-01'), W('2026-12-02'), ...WEEK1.map((d) => night(d, 8))], food: WEEK1.map((d) => meal(d, 2000)) }), '2026-11-30');
  assert.equal(wk.mainDaysMet, true);
  assert.equal(wk.counts, true);
});

test('sleep not logged all week is left out, not zero; no workouts logged is zero', () => {
  const r = base();
  const none = scoreWeekFull(ctxFor(r, { today: '2026-12-07' }), '2026-11-30');
  assert.equal(none.trackers.sleep.noData, true);
  assert.equal(none.goals.find((g) => g.goal.name === 'Sleep').score, null);
  assert.ok(none.life.skipped.includes('sleep'));
  assert.equal(none.trackers.training.score, 0);
  const one = scoreWeekFull(ctxFor(r, { today: '2026-12-07', tracked: [night('2026-12-01', 8)] }), '2026-11-30');
  assert.equal(pct(one.trackers.sleep.score), 20); // 1 of 5 nights: once you log, gaps count
});

test('body fat: the latest entry with a body fat value in the season is scored', () => {
  const r = base();
  const b = (date, body_fat, weight = null) => ({ id: `body:${date}`, kind: 'log', metric: 'body', date, body_fat, weight });
  const wk = scoreWeekFull(ctxFor(r, { today: '2026-12-07', tracked: [b('2026-11-20', 15), b('2026-12-01', 19), b('2026-12-03', null, 74)] }), '2026-11-30');
  assert.deepEqual(wk.trackers.body.scan, { date: '2026-12-01', value: 19 });
  assert.equal(wk.trackers.body.score, 0.5);
});

test('a January season set up in the last week of December scores from its first partial week', () => {
  const draft = { start: '2027-01-01', end: '2027-01-31', status: 'draft' };
  for (const today of ['2026-12-27', '2026-12-28', '2026-12-31', '2027-01-02']) assert.equal(earliestEffectiveWeek(draft, today), '2026-12-28', today);
  const live = { ...draft, status: 'live' };
  assert.equal(earliestEffectiveWeek(live, '2026-12-30'), '2026-12-28');
  assert.equal(earliestEffectiveWeek(live, '2027-01-13'), '2027-01-18');
  assert.equal(earliestEffectiveWeek(live, '2027-01-13', { isNew: true }), '2027-01-11');
  assert.deepEqual(suggestSeasonDates('2026-12-27'), { start: '2027-01-01', end: '2027-01-31', name: 'January 2027' });
  assert.deepEqual(suggestSeasonDates('2027-02-03'), { start: '2027-02-01', end: '2027-02-28', name: 'February 2027' });
});

test('deleting a season takes its own records only; a fresh start keeps settings only', () => {
  const r = base();
  const gmat = find(r, 'target', 'Study minutes');
  const all = [...r, log(gmat, '2026-12-01', 60), night('2026-12-01', 8), W('2026-12-01'), { id: 'n1', kind: 'note', date: '2026-12-01', text: 'x' }, { id: 'settings', kind: 'settings' }];
  const gone = new Set(seasonRecords(find(r, 'season', 'December 2026'), all).map((x) => x.id));
  assert.deepEqual(all.filter((x) => !gone.has(x.id)).map((x) => x.name ?? x.metric ?? x.kind).sort(), ['Medicines', 'note', 'settings', 'sleep', 'workout']);
  assert.deepEqual(all.filter((x) => !freshStartRecords(all).includes(x)).map((x) => x.id), ['settings']);
});

test('changing a target mid-season leaves past weeks unchanged', () => {
  const r = base();
  const gmat = find(r, 'target', 'Study minutes');
  const recs = [...r, log(gmat, '2026-11-30', 120), log(gmat, '2026-12-02', 120), log(gmat, '2026-12-04', 120)];
  const before = pct(scoreWeekFull(ctxFor(recs, { today: '2026-12-09' }), '2026-11-30').goals[0].score);
  const change = { id: newId(), kind: 'target_version', target_id: gmat.id, effective_week: '2026-12-14', day_threshold: 30, days_minimum: 3, weekly_volume: 180, reason: 'Exam booked later; lighter week' };
  const after = scoreWeekFull(ctxFor([...recs, change], { today: '2026-12-09' }), '2026-11-30');
  assert.equal(pct(after.goals[0].score), before);
  const markers = changeMarkers(ctxFor([...recs, change], { today: '2026-12-09' }));
  assert.ok(markers.some((m) => m.ws === '2026-12-14' && m.reason === 'Exam booked later; lighter week'));
});

test('the week in progress shows "to go"', () => {
  const r = base();
  const gmat = find(r, 'target', 'Study minutes');
  const wk = scoreWeekFull(ctxFor([...r, log(gmat, '2026-11-30', 60)], { today: '2026-12-02' }), '2026-11-30');
  const t = wk.goals[0].targets[0].result;
  assert.equal(wk.inProgress, true);
  assert.equal(t.status, 'to_go');
  assert.equal(t.daysToGo, 3);
  assert.equal(wk.counts, false);
  const behind = behindPace(scoreWeekFull(ctxFor(r, { today: '2026-12-03' }), '2026-11-30'), '2026-12-03');
  assert.ok(behind.some((b) => b.target.name === 'Study minutes'));
});

test('weights: must total 100 and keep tracker floors', () => {
  const on = { food: true, training: true, sleep: true, body: true, steps: false };
  const floors = { food: 5, training: 5, sleep: 5, body: 5, steps: 5 };
  assert.deepEqual(checkWeights({ goals: 40, food: 20, training: 20, sleep: 15, body: 5, steps: 0, tasks: 0 }, floors, on), []);
  assert.ok(checkWeights({ goals: 40, food: 20, training: 20, sleep: 15, body: 0, steps: 0, tasks: 5 }, floors, on).some((p) => /floor/.test(p)));
  assert.ok(checkWeights({ goals: 40, food: 20, training: 20, sleep: 15, body: 10, steps: 0, tasks: 0 }, floors, on).some((p) => /add up to 105/.test(p)));
  assert.ok(checkWeights({ goals: 35, food: 20, training: 20, sleep: 15, body: 5, steps: 5, tasks: 0 }, floors, on).some((p) => /switched off/.test(p)));
});

test('versions: a reason is required, and the Main quest cannot go to zero or off', () => {
  const prev = { days_minimum: 4, weekly_volume: 420 };
  assert.ok(checkVersion({ effective_week: '2026-12-14', days_minimum: 3, weekly_volume: 300 }, prev, {}).some((p) => /reason/.test(p)));
  assert.deepEqual(checkVersion({ effective_week: '2026-12-14', days_minimum: 3, weekly_volume: 300, reason: 'Travel' }, prev, { isMainQuest: true }), []);
  assert.ok(checkVersion({ effective_week: '2026-12-14', days_minimum: 0, weekly_volume: 300, reason: 'x' }, prev, { isMainQuest: true }).length);
  assert.ok(checkVersion({ effective_week: '2026-12-14', off: true, reason: 'x' }, prev, { isMainQuest: true }).length);
});

test('changes made during a week take effect next week; a season not started yet starts in week 1', () => {
  const season = { start: '2026-11-30', end: '2027-01-03' };
  assert.equal(earliestEffectiveWeek(season, '2026-12-02'), '2026-12-07');
  assert.equal(earliestEffectiveWeek(season, '2026-11-29'), '2026-11-30');
});

test('seasons: dates are free, but two live seasons cannot overlap; weeks belong to the season with most days', () => {
  const a = { id: 'a', name: 'Dec', start: '2026-11-30', end: '2027-01-03', status: 'live' };
  assert.ok(checkSeason({ id: 'b', name: 'Jan', start: '2027-01-02', end: '2027-01-31', status: 'live' }, [a]).length);
  assert.deepEqual(checkSeason({ id: 'b', name: 'Jan', start: '2027-01-06', end: '2027-02-07', status: 'live' }, [a]), []);
  const b = { id: 'b', name: 'Jan', start: '2027-01-06', end: '2027-02-07', status: 'live' };
  assert.equal(seasonForWeek([a, b], '2027-01-04').id, 'b'); // Mon 4 Jan: 5 days in Jan season
  assert.equal(seasonForWeek([a, b], '2026-12-28').id, 'a');
});

test('new season copies the latest values as a draft', () => {
  const r = base();
  const src = r.find((x) => x.kind === 'season');
  const copy = copySeason(src, r, { name: 'January 2027', start: '2027-01-04', end: '2027-01-31', newId });
  const s = copy.find((x) => x.kind === 'season');
  assert.equal(s.status, 'draft');
  const gmatV = copy.find((x) => x.kind === 'target_version' && x.day_threshold === 30 && x.weekly_volume === 210);
  assert.ok(gmatV, 'away-week GMAT values carried over');
  assert.equal(gmatV.effective_week, '2027-01-04');
  assert.equal(copy.filter((x) => x.kind === 'task').length, 2); // Medicines is every-season, not copied
});

test('tasks: due today, weekly once per week, done / due', () => {
  const r = base();
  const season = r.find((x) => x.kind === 'season');
  const tasks = r.filter((x) => x.kind === 'task');
  const med = find(r, 'task', 'Medicines');
  const call = find(r, 'task', 'Call extended family');
  const done = doneSet([{ task_id: med.id, date: '2026-12-01' }, { task_id: call.id, date: '2026-12-03' }]);
  const day = tasksForDay(tasks, '2026-12-04', season, done);
  assert.equal(day.length, 3);
  assert.equal(day.find((x) => x.task.id === call.id).done, true);
  const wk = weekTasks(tasks, WEEK1, season, done, '2026-12-02');
  assert.equal(wk.due, 3 + 3 + 1); // medicines x3, foam rolling x3, weekly call
  assert.equal(wk.done, 2);
});

test('notifications: check-in Sunday 10:00, task reminder once, nothing when done', () => {
  const r = base();
  const ctx = ctxFor(r, { today: '2026-12-06' });
  const sun1000 = istParts(new Date('2026-12-06T04:31:00Z')); // 10:01 IST Sunday
  const due = dueNotifications(ctx, sun1000, new Set());
  assert.deepEqual(due.map((d) => d.key), ['checkin:2026-11-30']);
  assert.deepEqual(dueNotifications(ctx, sun1000, new Set(['checkin:2026-11-30'])), []);
  const med = find(r, 'task', 'Medicines');
  const night = istParts(new Date('2026-12-02T17:05:00Z')); // 22:35 IST
  assert.deepEqual(dueNotifications(ctx, night, new Set()).map((d) => d.key), [`task:${med.id}:2026-12-02`]);
  const ctxDone = ctxFor([...r, { id: 'd', kind: 'task_done', task_id: med.id, date: '2026-12-02' }], { today: '2026-12-02' });
  assert.deepEqual(dueNotifications(ctxDone, night, new Set()), []);
  assert.equal(inWindow('10:00', 10 * 60 + 29, 30), true);
  assert.equal(inWindow('10:00', 10 * 60 + 30, 30), false);
});

test('settings: defaults fill gaps, and old Apple Health settings are ignored', () => {
  const s = mergeSettings({ checkin: { time: '09:30' }, health: { sleep_cutoff: '23:30' } });
  assert.equal(s.checkin.day, 6);
  assert.equal(s.checkin.time, '09:30');
  assert.equal(s.health, undefined);
});

test('check-in opens Sunday 10:00 for that week, stays open, and is late after Sunday', async () => {
  const { checkinDue } = await import('../js/life/engine.js');
  const r = base();
  const ctx = ctxFor(r, { today: '2026-12-06' });
  assert.equal(checkinDue(ctx, { date: '2026-12-06', minutes: 9 * 60 + 59 }), null);
  assert.deepEqual(checkinDue(ctx, { date: '2026-12-06', minutes: 10 * 60 }), { ws: '2026-11-30', late: false, dueDate: '2026-12-06' });
  assert.deepEqual(checkinDue(ctx, { date: '2026-12-08', minutes: 600 }), { ws: '2026-11-30', late: true, dueDate: '2026-12-06' });
  const done = ctxFor([...r, { id: 'checkin:2026-11-30', kind: 'checkin', week_start: '2026-11-30', completed_at: '2026-12-06T05:00:00Z' }], { today: '2026-12-08' });
  assert.equal(checkinDue(done, { date: '2026-12-08', minutes: 600 }), null);
  assert.equal(checkinDue(ctx, { date: '2026-11-29', minutes: 700 }), null, 'no check-in before the season');
});
