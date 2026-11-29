// Tests supabase/life-schema.sql (loaded after schema.sql) against a real, throwaway PostgreSQL,
// socket only). It plays the part of Supabase's public key by running as the `anon` role, so it also
// proves the tables are locked and the token gate works.
// Skipped automatically when PostgreSQL is not installed.
import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, chmodSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const TOKEN = 'a-long-random-test-token-1234567890';
const PORT = '54331';

function findBin() {
  const dirs = [];
  try { for (const v of readdirSync('/usr/lib/postgresql')) dirs.push(`/usr/lib/postgresql/${v}/bin`); } catch { /* none */ }
  dirs.push(...(process.env.PATH ?? '').split(':'));
  return dirs.find((d) => existsSync(join(d, 'initdb')) && existsSync(join(d, 'pg_ctl')) && existsSync(join(d, 'psql')));
}
const BIN = findBin();
const asRoot = typeof process.getuid === 'function' && process.getuid() === 0;
let dir;

function run(cmd, args, opts = {}) {
  const full = asRoot ? ['runuser', ['-u', 'postgres', '--', cmd, ...args]] : [cmd, args];
  return spawnSync(full[0], full[1], { encoding: 'utf8', ...opts });
}

function psql(sql, { role } = {}) {
  const prefix = role ? `set role ${role};\n` : '';
  const r = run(join(BIN, 'psql'), ['-h', dir, '-p', PORT, '-U', 'postgres', '-d', 'plate', '-X', '-q', '-t', '-A', '-v', 'ON_ERROR_STOP=1', '-f', '-'], { input: prefix + sql });
  return { ok: r.status === 0, out: (r.stdout ?? '').trim(), err: (r.stderr ?? '').trim() };
}

const lit = (v) => `$j$${JSON.stringify(v)}$j$::jsonb`;
/** Call a plate_* function as the public (anon) role and parse the JSON it returns. */
function call(fn, args, { role = 'anon' } = {}) {
  const r = psql(`select ${fn}(${args});`, { role });
  if (!r.ok) return { ok: false, error: (r.err.match(/ERROR:\s+(?:PT\d+:\s+)?(.*)/)?.[1] ?? r.err).trim(), raw: r.err };
  const lines = r.out.split('\n').filter((l) => l.startsWith('{'));
  return JSON.parse(lines[0]);
}
const T = `'${TOKEN}'`;
const skip = !BIN && 'PostgreSQL is not installed';
const rec = (o = {}) => ({ id: 'r1', kind: 'log', data: { target_id: 't1', date: '2026-12-01', amount: 60 }, created_at: '2026-12-01T05:00:00.000Z', updated_at: '2026-12-01T05:00:00.000Z', deleted: false, ...o });
const S = (o = {}) => ({ type: 'workout', start_at: '2026-12-01T01:30:00.000Z', end_at: '2026-12-01T02:30:00.000Z', source: 'Heavy', value: 60, unit: 'min', meta: {}, ...o });

before(() => {
  if (skip) return;
  dir = mkdtempSync(join(tmpdir(), 'life-pg-'));
  chmodSync(dir, 0o777);
  const data = join(dir, 'data');
  let r = run(join(BIN, 'initdb'), ['-D', data, '-U', 'postgres', '-A', 'trust', '-E', 'UTF8']);
  assert.equal(r.status, 0, r.stderr);
  r = run(join(BIN, 'pg_ctl'), ['-D', data, '-o', `-p ${PORT} -k ${dir} -c listen_addresses=`, '-l', join(dir, 'log'), '-w', 'start']);
  assert.equal(r.status, 0, r.stderr);
  r = run(join(BIN, 'createdb'), ['-h', dir, '-p', PORT, '-U', 'postgres', 'plate']);
  assert.equal(r.status, 0, r.stderr);
  assert.ok(psql('create role anon nologin; create role authenticated nologin; grant usage on schema public to anon, authenticated;').ok);
  const schema = readFileSync(new URL('../supabase/schema.sql', import.meta.url), 'utf8')
    .replace(/'CHANGE-ME-TO-A-LONG-RANDOM-VALUE'(\)\s+-- <<< YOUR TOKEN)/, `'${TOKEN}'$1`);
  assert.ok(psql(schema).ok);
  const life = psql(readFileSync(new URL('../supabase/life-schema.sql', import.meta.url), 'utf8'));
  assert.ok(life.ok, life.err);
});

after(() => {
  if (skip || !dir) return;
  run(join(BIN, 'pg_ctl'), ['-D', join(dir, 'data'), '-m', 'immediate', 'stop']);
  rmSync(dir, { recursive: true, force: true });
});

test('life schema can be run twice and leaves plate_* alone', { skip }, () => {
  assert.ok(psql(readFileSync(new URL('../supabase/life-schema.sql', import.meta.url), 'utf8')).ok);
  assert.equal(call('plate_ping', T).ok, true);
  assert.equal(call('life_ping', T).ok, true);
});

test('the public key alone cannot touch life tables', { skip }, () => {
  for (const sql of ['select * from life_records', 'select * from life_secret', 'select * from life_health_samples',
    'select * from life_push_subs', "insert into life_records (id, kind) values ('x', 'log')"]) {
    const r = psql(sql, { role: 'anon' });
    assert.equal(r.ok, false, sql);
    assert.match(r.err, /permission denied/);
  }
});

test('every life function refuses a wrong token', { skip }, () => {
  for (const [fn, args] of [['life_ping', `'nope'`], ['life_list', `'nope'`], ['life_upsert', `'nope', ${lit([rec()])}`],
    ['life_health_list', `'nope', '2026-12-01'`], ['life_ingest_key', `'nope', false`], ['life_push_state', `'nope'`],
    ['life_vapid', `'nope', null, null`], ['life_cron', `'nope', now()`]]) {
    const r = psql(`select ${fn}(${args});`, { role: 'anon' });
    assert.equal(r.ok, false, fn);
    assert.match(r.err, /PT401|Wrong or missing token/, fn);
  }
});

test('records: upsert by id, older retries never win, soft delete, list', { skip }, () => {
  assert.equal(call('life_upsert', `${T}, ${lit([rec()])}`).ok, true);
  assert.equal(call('life_upsert', `${T}, ${lit([rec()])}`).ok, true); // retry: still one row
  const newer = rec({ data: { target_id: 't1', date: '2026-12-01', amount: 90 }, updated_at: '2026-12-01T06:00:00.000Z' });
  call('life_upsert', `${T}, ${lit([newer])}`);
  call('life_upsert', `${T}, ${lit([rec()])}`); // older copy arrives late
  let l = call('life_list', T);
  assert.equal(l.records.length, 1);
  assert.equal(l.records[0].data.amount, 90);
  call('life_upsert', `${T}, ${lit([{ ...newer, deleted: true, updated_at: '2026-12-01T07:00:00.000Z' }])}`);
  l = call('life_list', T);
  assert.equal(l.records[0].deleted, true);
});

test('records: unknown kinds and missing ids are refused in plain English', { skip }, () => {
  assert.match(call('life_upsert', `${T}, ${lit([rec({ kind: 'points' })])}`).error, /unknown kind "points"/);
  assert.match(call('life_upsert', `${T}, ${lit([rec({ id: '' })])}`).error, /no id/);
});

test('health ingest: needs the ingest key, and running it twice creates no duplicates', { skip }, () => {
  const key = call('life_ingest_key', `${T}, false`).key;
  assert.equal(key.length, 64);
  assert.equal(call('life_ingest_key', `${T}, false`).key, key, 'stable until rotated');
  const bad = call('life_health_ingest', `'wrong-key-wrong-key-wrong', ${lit([S()])}, '2026-11-29', '2026-12-01'`);
  assert.match(bad.error, /ingest key/);
  const app = call('life_health_ingest', `${T}, ${lit([S()])}, '2026-11-29', '2026-12-01'`);
  assert.equal(app.ok, false, 'the app token is not the ingest key');
  for (let i = 0; i < 2; i++) assert.equal(call('life_health_ingest', `'${key}', ${lit([S(), S({ source: 'Apple Watch', start_at: '2026-12-01T01:32:00.000Z' })])}, '2026-11-29', '2026-12-01'`).ok, true);
  assert.equal(psql('select count(*) from life_health_samples').out, '2');
  const h = call('life_health_list', `${T}, '2026-11-25'`);
  assert.equal(h.samples.length, 2);
  assert.equal(h.runs.length, 2);
  assert.equal(h.runs[0].from, '2026-11-29');
  const rotated = call('life_ingest_key', `${T}, true`).key;
  assert.notEqual(rotated, key);
  assert.match(call('life_health_ingest', `'${key}', ${lit([S()])}, '2026-11-29', '2026-12-01'`).error, /ingest key/);
});

test('push: subscribe, state, vapid set once, record and forget expired devices', { skip }, () => {
  const sub = { endpoint: 'https://web.push.apple.com/abc', keys: { p256dh: 'BPx', auth: 'au' } };
  assert.equal(call('life_push_subscribe', `${T}, ${lit(sub)}, 'iPhone'`).ok, true);
  assert.match(call('life_push_subscribe', `${T}, ${lit({ endpoint: 'http://x' })}, ''`).error, /not a web-push/);
  const v1 = call('life_vapid', `${T}, 'PUB1', 'PRIV1'`);
  const v2 = call('life_vapid', `${T}, 'PUB2', 'PRIV2'`);
  assert.equal(v1.public, 'PUB1');
  assert.equal(v2.public, 'PUB1', 'never replaced once stored');
  call('life_push_record', `${T}, ${lit([{ key: 'checkin:2026-11-30', title: 'Weekly check-in', sent: 1 }])}, '[]', ${lit([sub.endpoint])}, '{}'`);
  const cron = call('life_cron', `${T}, now() - interval '1 day'`);
  assert.deepEqual(cron.sent, ['checkin:2026-11-30']);
  assert.equal(cron.subs.length, 1);
  const st = call('life_push_state', T);
  assert.equal(st.devices[0].device, 'iPhone');
  assert.ok(st.devices[0].last_ok_at);
  assert.equal(st.vapid_public, 'PUB1');
  call('life_push_record', `${T}, '[]', ${lit([sub.endpoint])}, '[]', '{}'`);
  assert.equal(call('life_push_state', T).devices.length, 0);
});
