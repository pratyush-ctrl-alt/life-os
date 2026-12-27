// Hand-logged sleep, workouts, body and steps; week maths; and the demo data.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { toMinutes, fmtDuration, checkManual, describeManual, manualDays, latestBody } from '../js/life/manual.js';
import { istParts, weekStart, weekday, addDays, fmtWeek } from '../js/life/dates.js';
import { buildDemo } from '../js/life/demo.js';
import { buildContext, scoreWeekFull } from '../js/life/engine.js';

test('dates: weeks run Monday to Sunday, and IST crosses midnight correctly', () => {
  assert.equal(weekStart('2026-12-06'), '2026-11-30');
  assert.equal(weekday('2027-01-03'), 6);
  assert.equal(addDays('2026-12-31', 1), '2027-01-01');
  assert.equal(fmtWeek('2026-11-30'), '30 Nov – 6 Dec');
  assert.deepEqual(istParts(new Date('2026-11-29T18:45:00Z')), { date: '2026-11-30', minutes: 15, time: '00:15', weekday: 0 });
});

test('sleep duration: hours and minutes, decimals and commas', () => {
  assert.equal(toMinutes('7', '30'), 450);
  assert.equal(toMinutes('7.5', ''), 450);
  assert.equal(toMinutes('7,5', ''), 450);
  assert.equal(toMinutes('', '45'), 45);
  assert.equal(toMinutes('', ''), null);
  assert.ok(Number.isNaN(toMinutes('abc', '')));
  assert.ok(Number.isNaN(toMinutes('-1', '')));
  assert.equal(fmtDuration(450), '7 h 30 min');
  assert.equal(fmtDuration(60), '1 h');
  assert.equal(fmtDuration(45), '45 min');
});

test('bad entries are refused in plain English', () => {
  const day = { date: '2027-01-01' };
  const ok = (e, today = '2027-01-01') => checkManual({ ...day, ...e }, today).length === 0;
  assert.ok(ok({ metric: 'sleep', minutes: 450 }));
  for (const minutes of [null, NaN, 0, 1441]) assert.ok(!ok({ metric: 'sleep', minutes }));
  assert.ok(!ok({ metric: 'sleep', minutes: 450 }, '2026-12-31'), 'future day');
  assert.ok(!ok({ metric: 'workout', minutes: null }));
  assert.ok(ok({ metric: 'body', body_fat: null, weight: 74.2, lean_mass: null }));
  assert.ok(!ok({ metric: 'body', body_fat: null, weight: null, lean_mass: null }));
  assert.ok(!ok({ metric: 'body', body_fat: 0.18, weight: null, lean_mass: null }));
  assert.ok(!ok({ metric: 'body', body_fat: NaN, weight: null, lean_mass: null }));
  assert.ok(ok({ metric: 'steps', count: 9000 }));
  assert.ok(!ok({ metric: 'steps', count: null }));
});

test('entries become per-day numbers', () => {
  const d = manualDays([
    { metric: 'sleep', date: '2027-01-01', minutes: 450 },
    { metric: 'workout', date: '2027-01-01', type: 'Strength', minutes: 60 },
    { metric: 'workout', date: '2027-01-01', type: 'Running', minutes: 30 },
    { metric: 'steps', date: '2027-01-01', count: 9000 },
    { metric: 'body', date: '2027-01-05', body_fat: 17.5, weight: null },
    { metric: 'body', date: '2027-01-02', body_fat: 18, weight: 74 },
    { target_id: 't1', date: '2027-01-01', amount: 60 },
  ]);
  assert.equal(d.sleep.get('2027-01-01'), 7.5);
  assert.deepEqual(d.training.get('2027-01-01'), { sessions: 2, minutes: 90 });
  assert.equal(d.steps.get('2027-01-01'), 9000);
  assert.deepEqual(latestBody(d.body, 'body_fat', '2027-01-01', '2027-01-31'), { date: '2027-01-05', value: 17.5 });
  assert.deepEqual(latestBody(d.body, 'weight', '2027-01-01', '2027-01-31'), { date: '2027-01-02', value: 74 });
  assert.equal(describeManual({ metric: 'workout', type: 'Running', minutes: 45 }), 'Running, 45 min');
});

test('demo data scores, whatever the date', () => {
  const tpl = JSON.parse(readFileSync(new URL('../seed/demo-season.json', import.meta.url)));
  for (const today of ['2026-12-27', '2027-03-01']) {
    const ctx = buildContext({ records: Object.values(buildDemo(tpl, today).records), today });
    const wk = scoreWeekFull(ctx, addDays(weekStart(today), -7));
    assert.equal(wk.season.name, 'Demo season');
    assert.ok(wk.score > 0);
    assert.equal(wk.trackers.sleep.days.length, 7);
    assert.ok(wk.goals.every((g) => g.score !== null));
  }
});
