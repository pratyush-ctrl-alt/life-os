-- =====================================================================================
-- Life OS: database additions for Supabase.   Run supabase/schema.sql first (once, it is the
-- calorie tracker's), then paste THIS file into Supabase -> SQL Editor -> New query -> Run.
-- It only ADDS life_* tables and functions; it never changes or deletes any plate_* table or row.
-- Safe to run again whenever the app says the database needs an update.
--
-- Protection is the same as the calorie tracker's: the tables are locked (row level security on,
-- no policies, no table rights for the public key). The only way in is through the life_*
-- functions, and each one checks your app token first (plate_auth, from schema.sql). The one
-- exception is life_health_ingest, which checks the separate write-only ingest key that the
-- Apple Health Shortcut carries, and can only add health samples.
-- =====================================================================================

-- ---------- Everything you set up and log in the app: seasons, goals, targets, versions, standards,
-- weights, tasks, completions, manual logs, check-ins, notes, settings. One row per record; `data`
-- holds its fields (see js/life/model.js). Ids are made on the phone, so a retried save never
-- creates a duplicate. Deletes are soft. Versions are separate rows, never edits of old ones.
create table if not exists life_records (
  id         text primary key,
  kind       text not null check (kind in ('season','goal','target','target_version','standard','weights',
                                           'task','task_done','log','override','checkin','note','settings')),
  data       jsonb not null default '{}'::jsonb check (jsonb_typeof(data) = 'object'),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  deleted    boolean not null default false
);
create index if not exists life_records_kind_idx on life_records (kind);

-- ---------- Raw Apple Health samples, as the Shortcut sent them. One row per sample; the same
-- sample sent again (the Shortcut always sends the last few days) updates the row, never adds one.
create table if not exists life_health_samples (
  type       text not null check (type in ('workout','sleep','body_fat','weight','lean_mass','steps')),
  start_at   timestamptz not null,
  end_at     timestamptz not null,
  source     text not null default '',
  value      numeric,
  unit       text not null default '',
  meta       jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  primary key (type, start_at, end_at, source)
);
create index if not exists life_health_samples_start_idx on life_health_samples (start_at);

-- ---------- One row per Shortcut run: when, and which days it covered (used to tell "no data" from zero).
create table if not exists life_health_runs (
  id        bigserial primary key,
  at        timestamptz not null default now(),
  from_date date not null,
  to_date   date not null,
  received  int not null default 0,
  bad       int not null default 0
);

-- ---------- Secrets the server side needs: the Shortcut's ingest key and the web-push (VAPID) keys.
create table if not exists life_secret (
  name  text primary key,
  value text not null
);

-- ---------- Web-push devices and every notification sent (so each reminder goes out once).
create table if not exists life_push_subs (
  endpoint   text primary key,
  sub        jsonb not null,
  device     text not null default '',
  created_at timestamptz not null default now(),
  last_ok_at timestamptz,
  last_error text not null default ''
);
create table if not exists life_push_log (
  key     text primary key,
  sent_at timestamptz not null default now(),
  title   text not null default '',
  body    text not null default '',
  sent    int not null default 0,
  error   text not null default ''
);

-- ---------- lock the tables
alter table life_records        enable row level security;
alter table life_health_samples enable row level security;
alter table life_health_runs    enable row level security;
alter table life_secret         enable row level security;
alter table life_push_subs      enable row level security;
alter table life_push_log       enable row level security;
revoke all on life_records, life_health_samples, life_health_runs, life_secret, life_push_subs, life_push_log from public;
do $$ begin
  if exists (select 1 from pg_roles where rolname = 'anon') then
    revoke all on life_records, life_health_samples, life_health_runs, life_secret, life_push_subs, life_push_log from anon;
  end if;
  if exists (select 1 from pg_roles where rolname = 'authenticated') then
    revoke all on life_records, life_health_samples, life_health_runs, life_secret, life_push_subs, life_push_log from authenticated;
  end if;
end $$;

-- =====================================================================================
-- Functions
-- =====================================================================================

create or replace function life_ping(p_token text) returns jsonb
language plpgsql security definer set search_path = public as $$
begin
  perform plate_auth(p_token);
  return jsonb_build_object('ok', true, 'schema', 1, 'name', 'Life OS database');
end $$;

-- Save records. Within one request the latest version of an id wins, and a row the database already
-- holds in a newer version is never overwritten by an older retry.
create or replace function life_upsert(p_token text, p_records jsonb) returns jsonb
language plpgsql security definer set search_path = public as $$
declare v jsonb;
begin
  perform plate_auth(p_token);
  if p_records is null or jsonb_typeof(p_records) <> 'array' or jsonb_array_length(p_records) = 0 then
    raise exception 'No records were sent.';
  end if;
  if jsonb_array_length(p_records) > 500 then raise exception 'Too many records in one request (max 500).'; end if;
  for v in select value from jsonb_array_elements(p_records) loop
    if coalesce(trim(v->>'id'), '') = '' then raise exception 'A record has no id.'; end if;
    if coalesce(v->>'kind', '') not in ('season','goal','target','target_version','standard','weights',
        'task','task_done','log','override','checkin','note','settings') then
      raise exception 'Record % has an unknown kind "%".', v->>'id', coalesce(v->>'kind', '');
    end if;
    if jsonb_typeof(v->'data') is distinct from 'object' then raise exception 'Record % has no data.', v->>'id'; end if;
    if length((v->'data')::text) > 20000 then raise exception 'Record % is too large.', v->>'id'; end if;
  end loop;

  insert into life_records as r (id, kind, data, created_at, updated_at, deleted)
  select distinct on (t.v->>'id')
         t.v->>'id', t.v->>'kind', t.v->'data',
         coalesce((t.v->>'created_at')::timestamptz, now()), coalesce((t.v->>'updated_at')::timestamptz, now()),
         coalesce((t.v->>'deleted')::boolean, false)
  from jsonb_array_elements(p_records) as t(v)
  order by t.v->>'id', coalesce((t.v->>'updated_at')::timestamptz, now()) desc
  on conflict (id) do update set
    kind = excluded.kind, data = excluded.data, updated_at = excluded.updated_at, deleted = excluded.deleted
  where r.updated_at <= excluded.updated_at;
  return jsonb_build_object('ok', true, 'saved', jsonb_array_length(p_records));
end $$;

create or replace function life_list(p_token text) returns jsonb
language plpgsql security definer set search_path = public as $$
begin
  perform plate_auth(p_token);
  return jsonb_build_object('ok', true, 'schema', 1, 'records', coalesce((
    select jsonb_agg(jsonb_build_object('id', r.id, 'kind', r.kind, 'data', r.data, 'created_at', r.created_at,
                                        'updated_at', r.updated_at, 'deleted', r.deleted) order by r.created_at)
    from life_records r), '[]'::jsonb));
end $$;

create or replace function life_health_list(p_token text, p_from date) returns jsonb
language plpgsql security definer set search_path = public as $$
begin
  perform plate_auth(p_token);
  if p_from is null then raise exception '"from" must be a date like 2026-11-02.'; end if;
  return jsonb_build_object('ok', true,
    'samples', coalesce((select jsonb_agg(jsonb_build_object('type', s.type, 'start_at', s.start_at, 'end_at', s.end_at,
                 'source', s.source, 'value', s.value, 'unit', s.unit, 'meta', s.meta) order by s.start_at)
               from life_health_samples s where s.start_at >= (p_from::timestamp - interval '1 day')), '[]'::jsonb),
    'runs', coalesce((select jsonb_agg(jsonb_build_object('at', x.at, 'from', to_char(x.from_date, 'YYYY-MM-DD'),
                 'to', to_char(x.to_date, 'YYYY-MM-DD'), 'received', x.received, 'bad', x.bad) order by x.at)
               from (select * from life_health_runs where to_date >= p_from order by at desc limit 400) x), '[]'::jsonb));
end $$;

-- The Shortcut's key: created on first use, shown in the app's Settings to copy into the Shortcut.
-- p_rotate = true makes a new one (the old one stops working).
create or replace function life_ingest_key(p_token text, p_rotate boolean default false) returns jsonb
language plpgsql security definer set search_path = public as $$
declare k text;
begin
  perform plate_auth(p_token);
  if p_rotate then delete from life_secret where name = 'ingest_key'; end if;
  insert into life_secret (name, value)
  values ('ingest_key', replace(gen_random_uuid()::text, '-', '') || replace(gen_random_uuid()::text, '-', ''))
  on conflict (name) do nothing;
  select value into k from life_secret where name = 'ingest_key';
  return jsonb_build_object('ok', true, 'key', k);
end $$;

-- Called by the Cloudflare Worker for POST /api/health-ingest, with the key the Shortcut sent.
-- It can only add or refresh health samples and record the run.
create or replace function life_health_ingest(p_key text, p_samples jsonb, p_from date, p_to date, p_bad int default 0) returns jsonb
language plpgsql security definer set search_path = public as $$
declare expected text; n int;
begin
  select value into expected from life_secret where name = 'ingest_key';
  if expected is null or p_key is null or length(p_key) < 20 or p_key <> expected then
    raise exception 'Wrong or missing ingest key.' using errcode = 'PT401';
  end if;
  if p_samples is null or jsonb_typeof(p_samples) <> 'array' then raise exception 'Samples must be a list.'; end if;
  if jsonb_array_length(p_samples) > 5000 then raise exception 'Too many samples in one request (max 5000).'; end if;
  if p_from is null or p_to is null or p_from > p_to or p_to - p_from > 120 then raise exception 'Bad date range.'; end if;

  insert into life_health_samples as h (type, start_at, end_at, source, value, unit, meta)
  select distinct on (t.v->>'type', (t.v->>'start_at')::timestamptz, (t.v->>'end_at')::timestamptz, coalesce(t.v->>'source', ''))
         t.v->>'type', (t.v->>'start_at')::timestamptz, (t.v->>'end_at')::timestamptz, coalesce(t.v->>'source', ''),
         (t.v->>'value')::numeric, coalesce(t.v->>'unit', ''), coalesce(t.v->'meta', '{}'::jsonb)
  from jsonb_array_elements(p_samples) as t(v)
  where t.v->>'type' in ('workout','sleep','body_fat','weight','lean_mass','steps')
  on conflict (type, start_at, end_at, source) do update set
    value = excluded.value, unit = excluded.unit, meta = excluded.meta, updated_at = now();
  n := jsonb_array_length(p_samples);
  insert into life_health_runs (from_date, to_date, received, bad) values (p_from, p_to, n, coalesce(p_bad, 0));
  return jsonb_build_object('ok', true, 'received', n);
end $$;

create or replace function life_push_subscribe(p_token text, p_sub jsonb, p_device text default '') returns jsonb
language plpgsql security definer set search_path = public as $$
begin
  perform plate_auth(p_token);
  if p_sub is null or coalesce(p_sub->>'endpoint', '') !~ '^https://' or p_sub->'keys'->>'p256dh' is null or p_sub->'keys'->>'auth' is null then
    raise exception 'That is not a web-push subscription.';
  end if;
  insert into life_push_subs (endpoint, sub, device) values (p_sub->>'endpoint', p_sub, coalesce(p_device, ''))
  on conflict (endpoint) do update set sub = excluded.sub, device = excluded.device, last_error = '';
  return jsonb_build_object('ok', true);
end $$;

create or replace function life_push_unsubscribe(p_token text, p_endpoint text) returns jsonb
language plpgsql security definer set search_path = public as $$
begin
  perform plate_auth(p_token);
  delete from life_push_subs where endpoint = p_endpoint;
  return jsonb_build_object('ok', true);
end $$;

-- What the app's Settings shows: devices, recent notifications, and whether push keys exist.
create or replace function life_push_state(p_token text) returns jsonb
language plpgsql security definer set search_path = public as $$
begin
  perform plate_auth(p_token);
  return jsonb_build_object('ok', true,
    'devices', coalesce((select jsonb_agg(jsonb_build_object('endpoint', s.endpoint, 'device', s.device, 'created_at', s.created_at,
                 'last_ok_at', s.last_ok_at, 'last_error', s.last_error) order by s.created_at) from life_push_subs s), '[]'::jsonb),
    'log', coalesce((select jsonb_agg(jsonb_build_object('key', l.key, 'sent_at', l.sent_at, 'title', l.title, 'sent', l.sent, 'error', l.error) order by l.sent_at desc)
                 from (select * from life_push_log order by sent_at desc limit 20) l), '[]'::jsonb),
    'vapid_public', (select value from life_secret where name = 'vapid_public'));
end $$;

-- Worker only: the web-push key pair. The Worker makes a pair the first time and stores it here;
-- once stored it never changes (devices are subscribed to it).
create or replace function life_vapid(p_token text, p_public text default null, p_private text default null) returns jsonb
language plpgsql security definer set search_path = public as $$
begin
  perform plate_auth(p_token);
  if p_public is not null and p_private is not null and not exists (select 1 from life_secret where name = 'vapid_public') then
    insert into life_secret (name, value) values ('vapid_public', p_public), ('vapid_private', p_private)
    on conflict (name) do nothing;
  end if;
  return jsonb_build_object('ok', true,
    'public', (select value from life_secret where name = 'vapid_public'),
    'private', (select value from life_secret where name = 'vapid_private'));
end $$;

-- Worker only: everything the reminder job needs in one call.
create or replace function life_cron(p_token text, p_since timestamptz) returns jsonb
language plpgsql security definer set search_path = public as $$
begin
  perform plate_auth(p_token);
  return jsonb_build_object('ok', true,
    'subs', coalesce((select jsonb_agg(s.sub) from life_push_subs s), '[]'::jsonb),
    'sent', coalesce((select jsonb_agg(l.key) from life_push_log l where l.sent_at >= p_since), '[]'::jsonb));
end $$;

-- Worker only: record what was sent. results: [{key, title, body, sent, error}], gone: [endpoints to forget], ok: [endpoints that worked]
create or replace function life_push_record(p_token text, p_results jsonb, p_gone jsonb default '[]', p_ok jsonb default '[]', p_errors jsonb default '{}') returns jsonb
language plpgsql security definer set search_path = public as $$
begin
  perform plate_auth(p_token);
  insert into life_push_log (key, title, body, sent, error)
  select t.v->>'key', coalesce(t.v->>'title', ''), coalesce(t.v->>'body', ''), coalesce((t.v->>'sent')::int, 0), coalesce(t.v->>'error', '')
  from jsonb_array_elements(coalesce(p_results, '[]'::jsonb)) as t(v)
  where coalesce(t.v->>'key', '') <> ''
  on conflict (key) do update set sent_at = now(), sent = excluded.sent, error = excluded.error;
  delete from life_push_subs where endpoint in (select jsonb_array_elements_text(coalesce(p_gone, '[]'::jsonb)));
  update life_push_subs set last_ok_at = now(), last_error = '' where endpoint in (select jsonb_array_elements_text(coalesce(p_ok, '[]'::jsonb)));
  update life_push_subs s set last_error = left(e.value, 300) from jsonb_each_text(coalesce(p_errors, '{}'::jsonb)) e where s.endpoint = e.key;
  return jsonb_build_object('ok', true);
end $$;

-- ---------- who may call what
do $$ begin
  if exists (select 1 from pg_roles where rolname = 'anon') then
    grant execute on function life_ping(text), life_upsert(text, jsonb), life_list(text), life_health_list(text, date),
      life_ingest_key(text, boolean), life_health_ingest(text, jsonb, date, date, int), life_push_subscribe(text, jsonb, text),
      life_push_unsubscribe(text, text), life_push_state(text), life_vapid(text, text, text), life_cron(text, timestamptz),
      life_push_record(text, jsonb, jsonb, jsonb, jsonb) to anon;
  end if;
  if exists (select 1 from pg_roles where rolname = 'authenticated') then
    grant execute on function life_ping(text), life_upsert(text, jsonb), life_list(text), life_health_list(text, date),
      life_ingest_key(text, boolean), life_health_ingest(text, jsonb, date, date, int), life_push_subscribe(text, jsonb, text),
      life_push_unsubscribe(text, text), life_push_state(text), life_vapid(text, text, text), life_cron(text, timestamptz),
      life_push_record(text, jsonb, jsonb, jsonb, jsonb) to authenticated;
  end if;
end $$;

notify pgrst, 'reload schema';
