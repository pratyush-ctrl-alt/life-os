// Scoring rules from the spec: days minimum plus weekly volume, capped terms, roll-ups.
import test from 'node:test';
import assert from 'node:assert/strict';
import { scoreWeek, combine, seasonGoalsScore, bodyScore, pct } from '../js/life/score.js';
import { addDays } from '../js/life/dates.js';

const week = (values, ws = '2026-11-30') => values.map((value, i) => ({ date: addDays(ws, i), value }));
const GMAT = { day_threshold: 60, days_minimum: 4, weekly_volume: 420 };

test('GMAT on 3 days, 6 hours, against 4 days and 7 hours scores 80%', () => {
  const r = scoreWeek(week([120, 0, 120, 0, 120, 0, 0]), GMAT);
  assert.equal(r.daysHit, 3);
  assert.equal(r.total, 360);
  assert.equal(pct(r.score), 80);
  assert.equal(r.status, 'missed');
});

test('cramming 7 hours into 2 days scores 75%', () => {
  const r = scoreWeek(week([210, 0, 0, 210, 0, 0, 0]), GMAT);
  assert.equal(pct(r.score), 75);
  assert.equal(r.volTerm, 1);
  assert.equal(r.dayTerm, 0.5);
});

test('every term is capped at 100%, so extra volume cannot cover missing days', () => {
  const r = scoreWeek(week([600, 600, 0, 0, 0, 0, 0]), GMAT);
  assert.equal(pct(r.score), 75);
});

test('a day under the threshold does not count but its minutes do', () => {
  const r = scoreWeek(week([59, 59, 59, 59, 59, 59, 59]), GMAT);
  assert.equal(r.daysHit, 0);
  assert.equal(pct(r.volTerm), 98);
});

test('days-only targets use just the days term', () => {
  const r = scoreWeek(week([1, 1, 0, 1, 0, 0, 0]), { day_threshold: 1, days_minimum: 4 });
  assert.equal(r.volTerm, null);
  assert.equal(pct(r.score), 75);
});

test('a week in progress says "to go", never "missed"', () => {
  const r = scoreWeek(week([60, 0, 0, null, null, null, null]), GMAT, '2026-12-02');
  assert.equal(r.status, 'to_go');
  assert.equal(r.daysToGo, 3);
  assert.equal(r.volumeToGo, 360);
});

test('met when both terms are full', () => {
  assert.equal(scoreWeek(week([60, 60, 60, 60, 60, 60, 60]), GMAT).status, 'met');
});

test('a version switched off scores nothing (null)', () => {
  assert.equal(scoreWeek(week([60, 60, 60, 60, 60, 60, 60]), { ...GMAT, off: true }), null);
});

test('a week cut short by the season scales the minimum and volume', () => {
  const days = week([60, 60, 60]); // 3 days in season
  const r = scoreWeek(days, GMAT);
  assert.equal(r.daysMin, 2); // ceil(4 * 3/7)
  assert.equal(Math.round(r.volume), 180);
  assert.equal(r.status, 'met');
});

test('at most: day counts when under the threshold; volume penalises going over', () => {
  const r = scoreWeek(week([30, 30, 200, 30, 30, 30, 30]), { day_threshold: 60, days_minimum: 5, weekly_volume: 300, direction: 'at_most' });
  assert.equal(r.daysHit, 6);
  assert.equal(r.dayTerm, 1);
  assert.equal(pct(r.volTerm), 79); // 300 / 380
});

test('combine shares out the weight of a part with no data', () => {
  const r = combine([{ key: 'a', weight: 40, score: 1 }, { key: 'b', weight: 20, score: null }, { key: 'c', weight: 40, score: 0.5 }]);
  assert.equal(r.score, 0.75);
  assert.deepEqual(r.skipped, ['b']);
  assert.equal(r.effective.a, 0.5);
});

test('combine with nothing scored is null, not zero', () => {
  assert.equal(combine([{ key: 'a', weight: 40, score: null }]).score, null);
});

test('season goals: bucket weights shared among goals; an empty bucket drops out', () => {
  const b = { main_quest: 50, arc: 35, routine: 15 };
  const r = seasonGoalsScore([{ bucket: 'main_quest', score: 0.8 }, { bucket: 'arc', score: 1 }, { bucket: 'arc', score: 0.6 }], b);
  // main 0.8*50 + arc 0.8*35 = 40 + 28 = 68 over 85
  assert.equal(Math.round(r.score * 1000) / 1000, 0.8);
  assert.deepEqual(r.skipped, ['routine']);
});

test('body score: full at or under target, linear to zero', () => {
  const s = { target: 16, zero_at: 22, direction: 'at_most' };
  assert.equal(bodyScore(15.5, s), 1);
  assert.equal(pct(bodyScore(18.3, s)), 62);
  assert.equal(bodyScore(23, s), 0);
  assert.equal(bodyScore(null, s), null);
});
