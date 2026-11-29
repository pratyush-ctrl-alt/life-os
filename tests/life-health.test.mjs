// Apple Health: ingest parsing, idempotent keys, Apple Workout + Heavy dedupe, sleep nights.
import test from 'node:test';
import assert from 'node:assert/strict';
import { normalizeIngest, mergeWorkouts, sleepNights, asleepBy, latestSample, stepsByDay, covered } from '../js/life/health.js';
import { istParts, toIst, weekStart, weekday, addDays, fmtWeek } from '../js/life/dates.js';

const NOW = new Date('2026-12-02T03:00:00Z'); // 08:30 IST, Wed 2 Dec

test('dates: weeks run Monday to Sunday', () => {
  assert.equal(weekStart('2026-12-06'), '2026-11-30');
  assert.equal(weekday('2026-11-30'), 0);
  assert.equal(weekday('2027-01-03'), 6);
  assert.equal(fmtWeek('2026-11-30'), '30 Nov – 6 Dec');
});

test('dates: IST conversion crosses midnight correctly', () => {
  assert.deepEqual(istParts(new Date('2026-11-29T18:45:00Z')), { date: '2026-11-30', minutes: 15, time: '00:15', weekday: 0 });
  assert.equal(toIst('2026-11-30T23:10:00+05:30').minutes, 23 * 60 + 10);
});

test('ingest accepts the text-line format a Shortcut builds', () => {
  const r = normalizeIngest({
    workouts: '2026-12-01T07:00:00+05:30 | 2026-12-01T08:05:00+05:30 | | Heavy | Traditional Strength Training\n2026-12-01T07:02:00+05:30 | 2026-12-01T08:00:00+05:30 | 58 | Apple Watch | Strength',
    sleep: '2026-11-30T23:20:00+05:30 | 2026-12-01T03:00:00+05:30 | Core | Apple Watch\n2026-11-30T22:50:00+05:30 | 2026-12-01T06:30:00+05:30 | In Bed | Apple Watch',
    body_fat: '2026-12-01T09:00:00+05:30 | | 0.183 | InBody',
    steps: '2026-12-01 | | 9,450 | Health\n2026-12-02 | | 0 | Health',
    days: 3,
  }, NOW);
  const types = r.samples.map((s) => s.type);
  assert.deepEqual(types, ['workout', 'workout', 'sleep', 'sleep', 'body_fat', 'steps']);
  assert.equal(r.samples[0].value, 65); // worked out from start and end
  assert.equal(r.samples[1].value, 58);
  assert.equal(r.samples[3].meta.stage, 'in_bed');
  assert.equal(r.samples[4].value, 18.3); // fraction to percent
  assert.equal(r.samples[5].value, 9450);
  assert.equal(r.bad, 1); // the zero-step day
  assert.equal(r.from, '2026-11-30');
  assert.equal(r.to, '2026-12-02');
});

test('ingest accepts JSON objects and drops broken rows', () => {
  const r = normalizeIngest({ workouts: [{ start: '2026-12-01T18:00:00+05:30', duration_min: 40, source: 'Apple Watch', type: 'Running' }, { start: 'nope' }] }, NOW);
  assert.equal(r.samples.length, 1);
  assert.equal(r.samples[0].end_at, '2026-12-01T13:10:00.000Z');
  assert.equal(r.bad, 1);
});

test('running the same payload twice gives identical sample keys (so upserts never duplicate)', () => {
  const p = { workouts: '2026-12-01T07:00:00+05:30 | 2026-12-01T08:00:00+05:30 | | Heavy | Strength' };
  const key = (s) => `${s.type}|${s.start_at}|${s.end_at}|${s.source}`;
  assert.deepEqual(normalizeIngest(p, NOW).samples.map(key), normalizeIngest(p, NOW).samples.map(key));
});

const W = (start, end, source, type = '') => ({ type: 'workout', start_at: new Date(start).toISOString(), end_at: new Date(end).toISOString(), source, value: 0, meta: { workout_type: type } });

test('one gym session recorded by Apple Workout and Heavy counts once', () => {
  const s = mergeWorkouts([
    W('2026-12-01T07:00:00+05:30', '2026-12-01T08:05:00+05:30', 'Heavy', 'Strength'),
    W('2026-12-01T07:02:00+05:30', '2026-12-01T08:00:00+05:30', 'Apple Watch', 'Traditional Strength Training'),
  ]);
  assert.equal(s.length, 1);
  assert.deepEqual(s[0].sources.sort(), ['Apple Watch', 'Heavy']);
  assert.equal(s[0].minutes, 65);
  assert.equal(s[0].date, '2026-12-01');
});

test('two separate sessions the same day stay two; same app back to back stays two', () => {
  const s = mergeWorkouts([
    W('2026-12-01T07:00:00+05:30', '2026-12-01T08:00:00+05:30', 'Heavy'),
    W('2026-12-01T18:00:00+05:30', '2026-12-01T18:40:00+05:30', 'Apple Watch', 'Running'),
    W('2026-12-01T08:00:00+05:30', '2026-12-01T08:30:00+05:30', 'Heavy'),
  ]);
  assert.equal(s.length, 3);
});

test('short workouts can be ignored', () => {
  assert.equal(mergeWorkouts([W('2026-12-01T07:00:00+05:30', '2026-12-01T07:08:00+05:30', 'Apple Watch')], { minMinutes: 15 }).length, 0);
});

const S = (start, end, stage = 'core', source = 'Apple Watch') => ({ type: 'sleep', start_at: new Date(start).toISOString(), end_at: new Date(end).toISOString(), source, meta: { stage } });

test('sleep: the night belongs to the evening it started; asleep-by uses the cut-off', () => {
  const n = sleepNights([
    S('2026-11-30T23:20:00+05:30', '2026-12-01T02:00:00+05:30'),
    S('2026-12-01T02:20:00+05:30', '2026-12-01T06:40:00+05:30', 'deep'),
    S('2026-11-30T22:30:00+05:30', '2026-12-01T07:00:00+05:30', 'in_bed'), // in bed never counts
    S('2026-12-02T00:10:00+05:30', '2026-12-02T07:00:00+05:30'), // after midnight: night of 1 Dec
  ]);
  assert.equal(n.get('2026-11-30').start, 23 * 60 + 20);
  assert.equal(n.get('2026-11-30').hours, 7);
  assert.equal(asleepBy(n.get('2026-11-30'), '23:30'), 1);
  assert.equal(n.get('2026-12-01').start, 1440 + 10);
  assert.equal(asleepBy(n.get('2026-12-01'), '23:30'), 0);
  assert.equal(asleepBy(n.get('2026-12-01'), '00:30'), 1);
  assert.equal(asleepBy(undefined), null);
});

test('sleep: an afternoon nap is not a night', () => {
  assert.equal(sleepNights([S('2026-12-01T15:30:00+05:30', '2026-12-01T16:30:00+05:30')]).size, 0);
});

test('latest scan within the season and steps by day', () => {
  const samples = [
    { type: 'body_fat', start_at: '2026-10-03T03:30:00.000Z', value: 18.3, source: 'InBody' },
    { type: 'body_fat', start_at: '2026-12-10T03:30:00.000Z', value: 17.6, source: 'InBody' },
    { type: 'steps', start_at: '2026-11-30T18:30:00.000Z', value: 9000, source: 'Health' },
  ];
  assert.equal(latestSample(samples, 'body_fat', '2026-11-30', '2026-12-06'), null);
  assert.equal(latestSample(samples, 'body_fat', '2026-11-30', '2026-12-13').value, 17.6);
  assert.equal(stepsByDay(samples).get('2026-12-01'), 9000);
});

test('coverage: a run covering part of a week counts', () => {
  assert.equal(covered([{ at: 'x', from: '2026-12-04', to: '2026-12-06' }], '2026-11-30', '2026-12-06'), true);
  assert.equal(covered([{ at: 'x', from: '2026-12-08', to: '2026-12-10' }], '2026-11-30', '2026-12-06'), false);
  assert.equal(addDays('2026-12-31', 1), '2027-01-01');
});
