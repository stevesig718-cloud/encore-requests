-- Encore Plan on Supabase: events, client portal, planning forms, timelines, music lists,
-- messages, shared files, guest request links, contracts with e-signature, payments and
-- balances, Instant Quote leads and surveys. Every act (DJ or band) has its own events;
-- row-level security keeps one act's clients away from every other act.
--
-- Run after schema.sql and phase2-5.sql: SQL Editor > New query > paste > Run.
-- Safe to run again (if not exists / or replace). It changes no existing table.
--
-- How the pages talk to it: every Plan page sends the same JSON it used to send to the
-- Google Apps Script back end ({a: 'action', k: eventKey, ...}) to ONE function,
-- plan_api(body). Two kinds of caller:
--   * the client (couple, party host): has only the event's private 32-character key,
--     which is in their link. No sign-in. They can read and fill in that one event.
--   * the act: signed in to encoremix.com. "admin.*" actions check that the signed-in
--     user is a member of the act that owns the event (or an Encore admin).
-- File uploads/downloads and card payments need the server's secret keys, so they go
-- through Edge Functions (plan-files, plan-pay) that call the svc_* functions below.

create extension if not exists pgcrypto with schema extensions;

-- ---------- tables ----------

-- Per-act Plan settings (one row per act, made on first use).
create table if not exists public.plan_settings (
  act_id              uuid primary key references public.acts(id) on delete cascade,
  timezone            text not null default 'America/New_York',
  max_events_per_day  int  not null default 1 check (max_events_per_day between 1 and 50),
  notify_email        text check (char_length(notify_email) <= 200),   -- where "client finished / new message" emails go
  from_name           text check (char_length(from_name) <= 80),
  review_link         text check (review_link is null or review_link ~ '^https://'),
  survey_days_after   int  not null default 2 check (survey_days_after between 0 and 60),
  balance_remind_days int  not null default 7 check (balance_remind_days between 0 and 90),
  default_lockout_days int not null default 0 check (default_lockout_days between 0 and 120),  -- Steve: no lockout
  emails_on           boolean not null default false,                  -- false = reminders are only logged
  updated_at          timestamptz not null default now()
);

-- Added 2026-12-15: what each act sets on plan/settings.html (contract, quote page, survey).
alter table public.plan_settings add column if not exists business_name   text check (char_length(business_name) <= 100);   -- on contracts; default = act name
alter table public.plan_settings add column if not exists signer_name     text check (char_length(signer_name) <= 100);     -- who countersigns
alter table public.plan_settings add column if not exists package_default text;
-- 2026-12-15: room for a full package description (was 200 characters).
alter table public.plan_settings drop constraint if exists plan_settings_package_default_check;
alter table public.plan_settings add constraint plan_settings_package_default_check check (char_length(package_default) <= 2000);
alter table public.plan_settings add column if not exists deposit_percent int  not null default 30 check (deposit_percent between 0 and 100);
alter table public.plan_settings add column if not exists pricing         jsonb;                                            -- Instant Quote prices (same shape as plan/templates/pricing.json)
alter table public.plan_settings add column if not exists reviews         jsonb not null default '[]'::jsonb;              -- [{name, url}] shown after a good survey

create table if not exists public.plan_events (
  id               uuid primary key default gen_random_uuid(),
  act_id           uuid not null references public.acts(id) on delete cascade,
  key              text not null unique check (key ~ '^[A-Za-z0-9_-]{32}$'),   -- private client link
  guest_id         text not null unique,     -- public id for the guest request link (one way from key)
  view_key         text not null unique,     -- read-only timeline link for vendors (one way from key)
  status           text not null default 'Booked' check (char_length(status) <= 30),
  type             text not null default 'Wedding' check (char_length(type) <= 60),
  couple           text not null check (char_length(couple) between 1 and 160),   -- client / event name
  email            text not null default '' check (char_length(email) <= 300),
  phone            text not null default '' check (char_length(phone) <= 60),
  date             date not null,
  venue            text not null default '' check (char_length(venue) <= 200),
  start_time       text not null default '' check (char_length(start_time) <= 10),
  end_time         text not null default '' check (char_length(end_time) <= 10),
  lockout_days     int  not null default 0 check (lockout_days between 0 and 365),
  guest_close_days int  not null default 0 check (guest_close_days between 0 and 365),
  guest_link       text not null default '' check (char_length(guest_link) <= 500),
  staff            text not null default '' check (char_length(staff) <= 300),
  notes            text not null default '' check (char_length(notes) <= 4000),
  created_at       timestamptz not null default now(),
  updated_at       timestamptz not null default now()
);
create index if not exists plan_events_act_date on public.plan_events(act_id, date);

create table if not exists public.plan_sections (
  event_id     uuid not null references public.plan_events(id) on delete cascade,
  section      text not null check (section in ('form','timeline','music')),
  data         jsonb,
  complete     boolean not null default false,
  completed_at timestamptz,
  updated_at   timestamptz not null default now(),
  primary key (event_id, section)
);

create table if not exists public.plan_messages (
  id       bigint generated always as identity primary key,
  event_id uuid not null references public.plan_events(id) on delete cascade,
  at       timestamptz not null default now(),
  sender   text not null check (sender in ('client','dj')),
  text     text not null check (char_length(text) between 1 and 2000),
  read     boolean not null default false
);
create index if not exists plan_messages_event on public.plan_messages(event_id, at);

-- File bytes live in the private Storage bucket "plan-files"; this is the list.
create table if not exists public.plan_files (
  id       uuid primary key default gen_random_uuid(),
  event_id uuid not null references public.plan_events(id) on delete cascade,
  path     text not null,               -- <act_id>/<event_id>/<id> inside the bucket
  name     text not null check (char_length(name) between 1 and 120),
  size     int  not null check (size between 1 and 10485760),
  mime     text not null,
  sender   text not null check (sender in ('client','dj')),
  at       timestamptz not null default now()
);
create index if not exists plan_files_event on public.plan_files(event_id, at);

create table if not exists public.plan_contracts (
  event_id         uuid primary key references public.plan_events(id) on delete cascade,
  package          text not null default '',
  total            int  not null default 0 check (total >= 0),      -- cents
  deposit          int  not null default 0 check (deposit >= 0),    -- cents
  deposit_due      date,
  balance_due      date,
  terms            text not null default '',
  title            text not null default '',
  text             text not null default '' check (char_length(text) <= 60000),
  hash             text not null default '',
  sent_at          timestamptz,
  client_name      text not null default '',
  client_sig       text not null default '' check (char_length(client_sig) <= 40000),
  client_signed_at timestamptz,
  client_agent     text not null default '',
  dj_name          text not null default '',
  dj_sig           text not null default '' check (char_length(dj_sig) <= 40000),
  dj_signed_at     timestamptz,
  updated_at       timestamptz not null default now()
);

create table if not exists public.plan_payments (
  id             text primary key default ('P' || upper(substr(encode(extensions.gen_random_bytes(8),'hex'),1,12))),
  event_id       uuid not null references public.plan_events(id) on delete cascade,
  at             timestamptz not null default now(),
  amount         int  not null check (amount > 0),        -- cents
  method         text not null check (method in ('cash','check','venmo','zelle','paypal','card','stripe','other')),
  status         text not null check (status in ('pending','processing','paid','failed','expired','void')),
  kind           text not null default 'payment' check (char_length(kind) <= 40),
  stripe_session text,
  stripe_intent  text,
  note           text not null default '' check (char_length(note) <= 500),
  updated_at     timestamptz not null default now()
);
create index if not exists plan_payments_event on public.plan_payments(event_id);

create table if not exists public.plan_leads (
  id         text primary key default ('L' || upper(substr(encode(extensions.gen_random_bytes(8),'hex'),1,10))),
  act_id     uuid not null references public.acts(id) on delete cascade,
  created_at timestamptz not null default now(),
  status     text not null default 'New' check (char_length(status) <= 30),
  name       text not null check (char_length(name) between 1 and 120),
  email      text not null check (char_length(email) <= 200),
  phone      text not null default '' check (char_length(phone) <= 60),
  date       date not null,
  type       text not null default '' check (char_length(type) <= 60),
  hours      text not null default '' check (char_length(hours) <= 20),
  venue      text not null default '' check (char_length(venue) <= 200),
  guests     text not null default '' check (char_length(guests) <= 20),
  addons     jsonb not null default '[]'::jsonb,
  estimate   int  not null default 0,                     -- cents, what the quote page showed
  available  boolean not null default false,
  message    text not null default '' check (char_length(message) <= 2000),
  event_key  text not null default '',
  updated_at timestamptz not null default now()
);
create index if not exists plan_leads_act on public.plan_leads(act_id, created_at desc);

create table if not exists public.plan_surveys (
  event_id uuid primary key references public.plan_events(id) on delete cascade,
  at       timestamptz not null default now(),
  rating   int  not null check (rating between 1 and 5),
  answers  jsonb not null default '{}'::jsonb,
  name     text not null default '' check (char_length(name) <= 120)
);

-- Every email the reminder job sends (or would send while emails_on is false). Never sent twice.
create table if not exists public.plan_email_log (
  id       bigint generated always as identity primary key,
  act_id   uuid references public.acts(id) on delete cascade,
  event_id uuid references public.plan_events(id) on delete cascade,
  kind     text not null,
  at       timestamptz not null default now(),
  sent_to  text not null default '',
  result   text not null default 'queued'
);
create unique index if not exists plan_email_once on public.plan_email_log(event_id, kind) where event_id is not null;

-- Songs guests ask for before the event, from the shared guest link (encoremix.com/r/?a=act&e=guestId).
-- On the night, live requests use the act's normal queue instead.
create table if not exists public.plan_guest_requests (
  id       bigint generated always as identity primary key,
  event_id uuid not null references public.plan_events(id) on delete cascade,
  at       timestamptz not null default now(),
  song     text not null check (char_length(song) between 1 and 120),
  artist   text not null default '' check (char_length(artist) <= 120),
  name     text not null default '' check (char_length(name) <= 60),
  token    text not null default '' check (char_length(token) <= 40)
);
create index if not exists plan_guest_requests_event on public.plan_guest_requests(event_id, at);

-- ---------- row-level security ----------
-- Members can read their own act's rows (for future dashboard screens). All writes go
-- through plan_api / svc_* functions, so there are no insert/update policies.

do $$ declare t text; begin
  foreach t in array array['plan_settings','plan_events','plan_leads'] loop
    execute format('alter table public.%I enable row level security', t);
    execute format('drop policy if exists %I on public.%I', t || '_member_read', t);
    execute format('create policy %I on public.%I for select using (public.is_member(act_id) or public.is_admin())', t || '_member_read', t);
  end loop;
  foreach t in array array['plan_sections','plan_messages','plan_files','plan_contracts','plan_payments','plan_surveys','plan_email_log','plan_guest_requests'] loop
    execute format('alter table public.%I enable row level security', t);
  end loop;
end $$;
drop policy if exists plan_email_log_member_read on public.plan_email_log;
create policy plan_email_log_member_read on public.plan_email_log for select using (public.is_member(act_id) or public.is_admin());
grant select on public.plan_settings, public.plan_events, public.plan_leads, public.plan_email_log to authenticated;

-- Private bucket for shared files. No public access; the plan-files Edge Function hands
-- files out only to someone holding that event's key (or a member of the act).
insert into storage.buckets (id, name, public, file_size_limit)
values ('plan-files', 'plan-files', false, 10485760)
on conflict (id) do update set public = false, file_size_limit = 10485760;

-- ---------- helpers ----------

create or replace function public.plan_b64url(b bytea) returns text language sql immutable as $$
  select translate(rtrim(encode(b, 'base64'), '='), E'+/\n', '-_')
$$;

-- Same formulas as the Apps Script version (guestId_, timelineViewKey_) and plan/timeline.js viewKey().
create or replace function public.plan_derive(prefix text, k text, n int) returns text language sql immutable as $$
  select left(public.plan_b64url(extensions.digest(prefix || k, 'sha256')), n)
$$;

create or replace function public.plan_event_keys() returns trigger language plpgsql as $$
begin
  new.guest_id := public.plan_derive('guest:', new.key, 16);
  new.view_key := public.plan_derive('timeline:', new.key, 24);
  return new;
end $$;
drop trigger if exists plan_events_keys on public.plan_events;
create trigger plan_events_keys before insert or update of key on public.plan_events
  for each row execute function public.plan_event_keys();
drop trigger if exists plan_events_touch on public.plan_events;
create trigger plan_events_touch before update on public.plan_events for each row execute function public.touch_updated_at();

create or replace function public.plan_tz(p_act uuid) returns text language sql stable security definer set search_path = public as $$
  select coalesce((select timezone from plan_settings where act_id = p_act), 'America/New_York')
$$;

create or replace function public.plan_today(p_act uuid) returns date language sql stable as $$
  select (now() at time zone public.plan_tz(p_act))::date
$$;

create or replace function public.plan_find(k text) returns public.plan_events
language sql stable security definer set search_path = public as $$
  select * from plan_events where k ~ '^[A-Za-z0-9_-]{32}$' and key = k
$$;

create or replace function public.plan_lockout(ev public.plan_events) returns date language sql stable as $$
  select ev.date - ev.lockout_days
$$;

create or replace function public.plan_locked(ev public.plan_events) returns boolean language sql stable as $$
  select public.plan_today(ev.act_id) > ev.date - ev.lockout_days
$$;

-- The signed-in user may manage this act (member or Encore admin).
create or replace function public.plan_can_manage(p_act uuid) returns boolean
language sql stable security definer set search_path = public as $$
  select auth.uid() is not null and (public.is_member(p_act) or public.is_admin())
$$;

-- Which act an admin.* call is about: body.act (link name) or the user's first act.
create or replace function public.plan_my_act(body jsonb) returns uuid
language plpgsql stable security definer set search_path = public as $$
declare a uuid; h text := lower(coalesce(body->>'act', ''));
begin
  if auth.uid() is null then raise exception 'not allowed'; end if;
  if h <> '' then
    select id into a from acts where handle = h;
    if a is null or not public.plan_can_manage(a) then raise exception 'not allowed'; end if;
    return a;
  end if;
  select m.act_id into a from act_members m join acts x on x.id = m.act_id
   where m.user_id = auth.uid() order by (m.role = 'owner') desc, m.added_at limit 1;
  if a is null then raise exception 'not allowed'; end if;
  return a;
end $$;

-- What the client pages show about the act (name, logo, contact, colours). Nothing private.
create or replace function public.plan_act_info(p_act uuid) returns jsonb
language sql stable security definer set search_path = public as $$
  select jsonb_build_object('handle', a.handle, 'name', a.name, 'logo', coalesce(a.logo_url, ''), 'email', coalesce(a.email, ''),
    'phone', coalesce(a.phone, ''), 'colors', a.colors, 'booking', coalesce(a.booking_url, ''),
    'requestLink', 'https://encorerequest.com/' || a.handle,
    'plan', jsonb_build_object('business', coalesce(nullif(s.business_name, ''), a.name), 'signer', coalesce(s.signer_name, ''),
      'package', coalesce(s.package_default, ''), 'depositPercent', coalesce(s.deposit_percent, 30),
      'reviews', coalesce(s.reviews, '[]'::jsonb), 'hasPricing', s.pricing is not null))
  from acts a left join plan_settings s on s.act_id = a.id where a.id = p_act
$$;

create or replace function public.plan_iso(t timestamptz) returns text language sql immutable as $$
  select coalesce(to_char(t at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'), '')
$$;

create or replace function public.plan_ymd(d date) returns text language sql immutable as $$
  select coalesce(to_char(d, 'YYYY-MM-DD'), '')
$$;

create or replace function public.plan_sections_json(p_event uuid) returns jsonb
language sql stable security definer set search_path = public as $$
  select coalesce(jsonb_object_agg(section, jsonb_build_object('data', data, 'updated', public.plan_iso(updated_at), 'complete', complete)), '{}'::jsonb)
  from plan_sections where event_id = p_event
$$;

create or replace function public.plan_messages_json(p_event uuid) returns jsonb
language sql stable security definer set search_path = public as $$
  select coalesce(jsonb_agg(jsonb_build_object('at', public.plan_iso(at), 'from', sender, 'text', text, 'read', read) order by at, id), '[]'::jsonb)
  from plan_messages where event_id = p_event
$$;

create or replace function public.plan_files_json(p_event uuid) returns jsonb
language sql stable security definer set search_path = public as $$
  select coalesce(jsonb_agg(jsonb_build_object('id', id, 'name', name, 'size', size, 'mime', mime, 'from', sender, 'at', public.plan_iso(at)) order by at), '[]'::jsonb)
  from plan_files where event_id = p_event
$$;

-- Guest requests for one event, most asked first: [{song, artist, n, names}].
create or replace function public.plan_guest_requests_json(p_event uuid) returns jsonb
language sql stable security definer set search_path = public as $$
  select coalesce(jsonb_agg(jsonb_build_object('song', song, 'artist', artist, 'n', n, 'names', names) order by n desc, last desc), '[]'::jsonb)
  from (select min(song) as song, min(artist) as artist, count(*) as n, max(at) as last,
               coalesce(jsonb_agg(distinct name) filter (where name <> ''), '[]'::jsonb) as names
        from plan_guest_requests where event_id = p_event
        group by lower(trim(song)), lower(trim(artist)) limit 500) t
$$;

create or replace function public.plan_event_json(ev public.plan_events, p_full boolean) returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare o jsonb;
begin
  o := jsonb_build_object(
    'couple', ev.couple, 'date', public.plan_ymd(ev.date), 'venue', ev.venue, 'start', ev.start_time, 'end', ev.end_time,
    'type', ev.type, 'band', (select handle from acts where id = ev.act_id), 'guestLink', ev.guest_link,
    'lockout', public.plan_ymd(public.plan_lockout(ev)), 'locked', public.plan_locked(ev),
    'sections', public.plan_sections_json(ev.id), 'messages', public.plan_messages_json(ev.id),
    'files', public.plan_files_json(ev.id), 'act', public.plan_act_info(ev.act_id),
    'guestRequests', public.plan_guest_requests_json(ev.id));
  if p_full then
    o := o || jsonb_build_object('key', ev.key, 'guestId', ev.guest_id, 'email', ev.email, 'phone', ev.phone, 'status', ev.status,
      'staff', ev.staff, 'notes', ev.notes, 'lockoutDays', ev.lockout_days, 'guestCloseDays', ev.guest_close_days);
  end if;
  return o;
end $$;

-- The guest request link for an event: the act's request page, tagged with the event.
create or replace function public.plan_default_guest_link(ev public.plan_events) returns text
language sql stable security definer set search_path = public as $$
  select 'https://encoremix.com/r/?a=' || handle || '&e=' || ev.guest_id from acts where id = ev.act_id
$$;

create or replace function public.plan_contract_status(c public.plan_contracts) returns text language sql immutable as $$
  select case when c is null or coalesce(c.hash, '') = '' then 'none'
              when c.client_signed_at is not null and c.dj_signed_at is not null then 'signed'
              when c.client_signed_at is not null then 'client-signed'
              else 'sent' end
$$;

create or replace function public.plan_valid_sig(s text) returns boolean language sql immutable as $$
  select s is not null and char_length(s) <= 40000 and s ~ '^data:image/png;base64,[A-Za-z0-9+/=]+$'
$$;

create or replace function public.plan_new_key() returns text language sql volatile as $$
  select public.plan_b64url(extensions.gen_random_bytes(24))   -- 32 characters
$$;

-- ---------- money ----------

create or replace function public.plan_money(ev public.plan_events, p_full boolean) returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare c plan_contracts; paid int; processing int; total int; deposit int; o jsonb; a acts;
begin
  select * into c from plan_contracts where event_id = ev.id;
  select * into a from acts where id = ev.act_id;
  select coalesce(sum(amount) filter (where status = 'paid'), 0), coalesce(sum(amount) filter (where status = 'processing'), 0)
    into paid, processing from plan_payments where event_id = ev.id;
  total := coalesce(c.total, 0); deposit := coalesce(c.deposit, 0);
  o := jsonb_build_object('ok', true,
    'couple', ev.couple, 'date', public.plan_ymd(ev.date), 'venue', ev.venue, 'type', ev.type, 'band', a.handle,
    'package', coalesce(c.package, ''), 'total', total, 'deposit', deposit,
    'depositDue', public.plan_ymd(c.deposit_due), 'balanceDue', public.plan_ymd(c.balance_due),
    'paid', paid, 'processing', processing, 'balance', greatest(0, total - paid - processing),
    'depositPaid', deposit > 0 and paid + processing >= deposit,
    'contract', public.plan_contract_status(c),
    'stripeOn', coalesce(a.card_ready, false) and a.stripe_account_id is not null,
    'act', public.plan_act_info(ev.act_id),
    'payments', coalesce((select jsonb_agg(
        jsonb_build_object('at', public.plan_iso(p.at), 'amount', p.amount, 'method', p.method, 'status', p.status, 'kind', p.kind)
        || case when p_full then jsonb_build_object('id', p.id, 'note', p.note) else '{}'::jsonb end order by p.at)
      from plan_payments p where p.event_id = ev.id and (p_full or p.status not in ('void','expired'))), '[]'::jsonb));
  if p_full then o := o || jsonb_build_object('terms', coalesce(c.terms, ''), 'email', ev.email, 'status', ev.status); end if;
  return o;
end $$;

-- ---------- the API ----------

create or replace function public.plan_api(body jsonb) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  a text := coalesce(body->>'a', '');
  k text := coalesce(body->>'k', '');
  ev plan_events; v_act uuid; c plan_contracts; s plan_settings;
  n int; t text; d date; complete boolean; was boolean; res jsonb; e jsonb;
  today date;
begin
  if jsonb_typeof(body) <> 'object' then return jsonb_build_object('ok', false, 'error', 'bad request'); end if;

  -- ===== admin (signed-in act member) =====
  if a like 'admin.%' then
    if a in ('admin.list', 'admin.create', 'admin.money.list', 'admin.leads', 'admin.lead.update', 'admin.surveys', 'admin.settings', 'admin.settings.save', 'admin.acts') then
      v_act := public.plan_my_act(body);
    elsif a <> 'admin.payment.void' then
      ev := public.plan_find(k);
      if ev.id is null then return jsonb_build_object('ok', false, 'error', 'not found'); end if;
      if not public.plan_can_manage(ev.act_id) then return jsonb_build_object('ok', false, 'error', 'not allowed'); end if;
    end if;

    case a
    when 'admin.acts' then
      return jsonb_build_object('ok', true, 'acts', coalesce((select jsonb_agg(jsonb_build_object('handle', x.handle, 'name', x.name) order by x.name)
        from acts x where exists (select 1 from act_members m where m.act_id = x.id and m.user_id = auth.uid())), '[]'::jsonb),
        'act', public.plan_act_info(v_act));

    when 'admin.list' then
      return jsonb_build_object('ok', true, 'act', public.plan_act_info(v_act), 'events', coalesce((select jsonb_agg(jsonb_build_object(
        'key', x.key, 'couple', x.couple, 'date', public.plan_ymd(x.date), 'venue', x.venue, 'type', x.type, 'status', x.status,
        'email', x.email, 'band', (select handle from acts where id = x.act_id), 'guestId', x.guest_id,
        'lockout', public.plan_ymd(public.plan_lockout(x)), 'locked', public.plan_locked(x),
        'progress', coalesce((select jsonb_object_agg(ps.section, jsonb_build_object('started', true, 'complete', ps.complete, 'updated', public.plan_iso(ps.updated_at)))
                              from plan_sections ps where ps.event_id = x.id), '{}'::jsonb),
        'unread', (select count(*) from plan_messages m where m.event_id = x.id and m.sender = 'client' and not m.read)
      ) order by x.date) from plan_events x where x.act_id = v_act), '[]'::jsonb));

    when 'admin.create' then
      e := coalesce(body->'event', '{}'::jsonb);
      if coalesce(trim(e->>'couple'), '') = '' or coalesce(e->>'date', '') !~ '^\d{4}-\d{2}-\d{2}$' then
        return jsonb_build_object('ok', false, 'error', 'couple and date are required');
      end if;
      select count(*) into n from plan_events where plan_events.act_id = v_act;
      if n >= 2000 then return jsonb_build_object('ok', false, 'error', 'event limit reached, contact Encore'); end if;
      insert into plan_events(act_id, key, guest_id, view_key, status, type, couple, email, phone, date, venue, start_time, end_time,
                              lockout_days, guest_close_days, guest_link, staff, notes)
      values (v_act, public.plan_new_key(), '', '', coalesce(nullif(e->>'status', ''), 'Booked'), coalesce(nullif(e->>'type', ''), 'Wedding'),
              left(trim(e->>'couple'), 160), left(coalesce(e->>'email', ''), 300), left(coalesce(e->>'phone', ''), 60), (e->>'date')::date,
              left(coalesce(e->>'venue', ''), 200), left(coalesce(e->>'start', ''), 10), left(coalesce(e->>'end', ''), 10),
              greatest(0, least(365, coalesce(nullif(e->>'lockoutDays', '')::int, (select default_lockout_days from plan_settings where plan_settings.act_id = v_act), 0))),
              greatest(0, least(365, coalesce(nullif(e->>'guestCloseDays', '')::int, 0))),
              left(coalesce(e->>'guestLink', ''), 500), left(coalesce(e->>'staff', ''), 300), left(coalesce(e->>'notes', ''), 4000))
      returning * into ev;
      if ev.guest_link = '' then
        update plan_events set guest_link = public.plan_default_guest_link(ev) where id = ev.id returning * into ev;
      end if;
      return jsonb_build_object('ok', true, 'key', ev.key, 'guestId', ev.guest_id, 'guestLink', ev.guest_link);

    when 'admin.update' then
      e := coalesce(body->'event', '{}'::jsonb);
      update plan_events set
        couple = coalesce(left(nullif(trim(e->>'couple'), ''), 160), couple),
        date = case when coalesce(e->>'date', '') ~ '^\d{4}-\d{2}-\d{2}$' then (e->>'date')::date else date end,
        status = coalesce(left(e->>'status', 30), status), type = coalesce(left(e->>'type', 60), type),
        email = coalesce(left(e->>'email', 300), email), phone = coalesce(left(e->>'phone', 60), phone),
        venue = coalesce(left(e->>'venue', 200), venue), start_time = coalesce(left(e->>'start', 10), start_time),
        end_time = coalesce(left(e->>'end', 10), end_time),
        lockout_days = case when e ? 'lockoutDays' then greatest(0, least(365, coalesce(nullif(e->>'lockoutDays', '')::int, 0))) else lockout_days end,
        guest_close_days = case when e ? 'guestCloseDays' then greatest(0, least(365, coalesce(nullif(e->>'guestCloseDays', '')::int, 0))) else guest_close_days end,
        guest_link = coalesce(left(e->>'guestLink', 500), guest_link), staff = coalesce(left(e->>'staff', 300), staff),
        notes = coalesce(left(e->>'notes', 4000), notes)
      where id = ev.id returning * into ev;
      if ev.guest_link = '' then update plan_events set guest_link = public.plan_default_guest_link(ev) where id = ev.id; end if;
      return jsonb_build_object('ok', true);

    when 'admin.detail' then
      return jsonb_build_object('ok', true, 'event', public.plan_event_json(ev, true));

    when 'admin.messages' then
      update plan_messages set read = true where event_id = ev.id and sender = 'client' and not read;
      return jsonb_build_object('ok', true, 'messages', public.plan_messages_json(ev.id), 'files', public.plan_files_json(ev.id));

    when 'admin.reply' then
      t := trim(coalesce(body->>'text', ''));
      if t = '' then return jsonb_build_object('ok', false, 'error', 'empty message'); end if;
      if char_length(t) > 2000 then return jsonb_build_object('ok', false, 'error', 'too long'); end if;
      update plan_messages set read = true where event_id = ev.id and sender = 'client' and not read;
      insert into plan_messages(event_id, sender, text, read) values (ev.id, 'dj', t, true);
      return jsonb_build_object('ok', true, 'at', public.plan_iso(now()), 'messages', public.plan_messages_json(ev.id));

    when 'admin.money' then
      return public.plan_money(ev, true);

    when 'admin.money.list' then
      return jsonb_build_object('ok', true, 'events', coalesce((select jsonb_agg(jsonb_build_object(
        'key', x.key, 'couple', x.couple, 'date', public.plan_ymd(x.date), 'status', x.status, 'type', x.type,
        'total', coalesce(pc.total, 0), 'deposit', coalesce(pc.deposit, 0), 'paid', coalesce(sm.paid, 0), 'processing', coalesce(sm.processing, 0),
        'balance', greatest(0, coalesce(pc.total, 0) - coalesce(sm.paid, 0) - coalesce(sm.processing, 0)),
        'balanceDue', public.plan_ymd(pc.balance_due), 'contract', public.plan_contract_status(pc)) order by x.date)
        from plan_events x
        left join plan_contracts pc on pc.event_id = x.id
        left join lateral (select sum(amount) filter (where status = 'paid') paid, sum(amount) filter (where status = 'processing') processing
                           from plan_payments where event_id = x.id) sm on true
        where x.act_id = v_act), '[]'::jsonb));

    when 'admin.terms' then
      e := coalesce(body->'terms', '{}'::jsonb);
      insert into plan_contracts(event_id) values (ev.id) on conflict (event_id) do nothing;
      update plan_contracts set
        total = case when e ? 'total' then greatest(0, round(coalesce(nullif(e->>'total', '')::numeric, 0)))::int else total end,
        deposit = case when e ? 'deposit' then greatest(0, round(coalesce(nullif(e->>'deposit', '')::numeric, 0)))::int else deposit end,
        deposit_due = case when e ? 'depositDue' then (case when e->>'depositDue' ~ '^\d{4}-\d{2}-\d{2}$' then (e->>'depositDue')::date end) else deposit_due end,
        balance_due = case when e ? 'balanceDue' then (case when e->>'balanceDue' ~ '^\d{4}-\d{2}-\d{2}$' then (e->>'balanceDue')::date end) else balance_due end,
        package = coalesce(left(e->>'package', 2000), package), terms = coalesce(left(e->>'terms', 4000), terms), updated_at = now()
      where event_id = ev.id returning * into c;
      if c.deposit > c.total and c.total > 0 then raise exception 'deposit is more than the total'; end if;
      return jsonb_build_object('ok', true);

    when 'admin.contract.send' then
      t := coalesce(body->>'text', '');
      if char_length(t) < 50 then return jsonb_build_object('ok', false, 'error', 'contract text is empty'); end if;
      if char_length(t) > 60000 then return jsonb_build_object('ok', false, 'error', 'contract is too long'); end if;
      select * into c from plan_contracts where event_id = ev.id;
      if c.client_signed_at is not null then return jsonb_build_object('ok', false, 'error', 'already signed by the client; it cannot be changed'); end if;
      insert into plan_contracts(event_id) values (ev.id) on conflict (event_id) do nothing;
      update plan_contracts set title = left(coalesce(nullif(body->>'title', ''), 'Performance Agreement'), 200), text = t,
        hash = encode(extensions.digest(t, 'sha256'), 'hex'), sent_at = now(),
        client_name = '', client_sig = '', client_signed_at = null, client_agent = '', dj_name = '', dj_sig = '', dj_signed_at = null, updated_at = now()
      where event_id = ev.id returning * into c;
      return jsonb_build_object('ok', true, 'hash', c.hash);

    when 'admin.contract.countersign' then
      select * into c from plan_contracts where event_id = ev.id;
      if c.client_signed_at is null then return jsonb_build_object('ok', false, 'error', 'the client has not signed yet'); end if;
      if c.dj_signed_at is not null then return jsonb_build_object('ok', false, 'error', 'already countersigned'); end if;
      t := trim(coalesce(body->>'name', ''));
      if char_length(t) < 2 then return jsonb_build_object('ok', false, 'error', 'type your name'); end if;
      if coalesce(body->>'sig', '') <> '' and not public.plan_valid_sig(body->>'sig') then return jsonb_build_object('ok', false, 'error', 'bad signature image'); end if;
      update plan_contracts set dj_name = left(t, 120), dj_sig = coalesce(body->>'sig', ''), dj_signed_at = now(), updated_at = now() where event_id = ev.id;
      return jsonb_build_object('ok', true);

    when 'admin.payment.add' then
      e := coalesce(body->'payment', '{}'::jsonb);
      n := round(coalesce(nullif(e->>'amount', '')::numeric, 0))::int;
      if n <= 0 then return jsonb_build_object('ok', false, 'error', 'amount must be more than 0'); end if;
      insert into plan_payments(event_id, at, amount, method, status, kind, note)
      values (ev.id, case when coalesce(e->>'date', '') ~ '^\d{4}-\d{2}-\d{2}$' then (e->>'date')::date::timestamptz else now() end, n,
              case when e->>'method' in ('cash','check','venmo','zelle','paypal','card','other') then e->>'method' else 'other' end,
              'paid', left(coalesce(nullif(e->>'kind', ''), 'payment'), 40), left(coalesce(e->>'note', ''), 500));
      return jsonb_build_object('ok', true);

    when 'admin.payment.void' then
      select pe.* into ev from plan_payments p join plan_events pe on pe.id = p.event_id where p.id = body->>'id';
      if ev.id is null then return jsonb_build_object('ok', false, 'error', 'not found'); end if;
      if not public.plan_can_manage(ev.act_id) then return jsonb_build_object('ok', false, 'error', 'not allowed'); end if;
      update plan_payments set status = 'void', updated_at = now(),
        note = left('VOID ' || to_char(now(), 'YYYY-MM-DD') || coalesce(': ' || nullif(body->>'note', ''), ''), 500)
      where id = body->>'id';
      return jsonb_build_object('ok', true);

    when 'admin.leads' then
      return jsonb_build_object('ok', true, 'leads', coalesce((select jsonb_agg(jsonb_build_object(
        'id', l.id, 'created', public.plan_iso(l.created_at), 'status', l.status, 'name', l.name, 'email', l.email, 'phone', l.phone,
        'date', public.plan_ymd(l.date), 'type', l.type, 'hours', l.hours, 'venue', l.venue, 'guests', l.guests, 'addons', l.addons::text,
        'estimate', l.estimate, 'available', case when l.available then 'yes' else 'no' end, 'message', l.message, 'eventKey', l.event_key,
        'updated', public.plan_iso(l.updated_at)) order by l.created_at desc)
        from plan_leads l where l.act_id = v_act), '[]'::jsonb));

    when 'admin.lead.update' then
      e := coalesce(body->'lead', '{}'::jsonb);
      update plan_leads set status = coalesce(left(e->>'status', 30), status), event_key = coalesce(left(e->>'eventKey', 40), event_key),
        message = coalesce(left(e->>'message', 2000), message), updated_at = now()
      where id = body->>'id' and plan_leads.act_id = v_act;
      if not found then return jsonb_build_object('ok', false, 'error', 'not found'); end if;
      return jsonb_build_object('ok', true);

    when 'admin.surveys' then
      return jsonb_build_object('ok', true, 'surveys', coalesce((select jsonb_agg(jsonb_build_object(
        'key', x.key, 'couple', x.couple, 'date', public.plan_ymd(x.date), 'at', public.plan_iso(sv.at), 'rating', sv.rating,
        'answers', sv.answers, 'name', sv.name) order by sv.at desc)
        from plan_surveys sv join plan_events x on x.id = sv.event_id where x.act_id = v_act), '[]'::jsonb));

    when 'admin.settings' then
      select * into s from plan_settings where plan_settings.act_id = v_act;
      return jsonb_build_object('ok', true, 'act', public.plan_act_info(v_act), 'settings', coalesce(to_jsonb(s) - 'act_id', jsonb_build_object(
        'timezone', 'America/New_York', 'max_events_per_day', 1, 'survey_days_after', 2, 'balance_remind_days', 7, 'default_lockout_days', 0,
        'emails_on', false, 'deposit_percent', 30, 'reviews', '[]'::jsonb)));

    when 'admin.settings.save' then
      e := coalesce(body->'settings', '{}'::jsonb);
      if octet_length(e::text) > 40000 then return jsonb_build_object('ok', false, 'error', 'too large'); end if;
      if e ? 'timezone' and not exists (select 1 from pg_timezone_names where name = e->>'timezone') then
        return jsonb_build_object('ok', false, 'error', 'unknown time zone');
      end if;
      insert into plan_settings(act_id) values (v_act) on conflict (act_id) do nothing;
      update plan_settings set
        timezone = coalesce(e->>'timezone', timezone),
        max_events_per_day = coalesce(nullif(e->>'max_events_per_day', '')::int, max_events_per_day),
        notify_email = case when e ? 'notify_email' then nullif(left(e->>'notify_email', 200), '') else notify_email end,
        from_name = case when e ? 'from_name' then nullif(left(e->>'from_name', 80), '') else from_name end,
        review_link = case when e ? 'review_link' then nullif(e->>'review_link', '') else review_link end,
        survey_days_after = coalesce(nullif(e->>'survey_days_after', '')::int, survey_days_after),
        balance_remind_days = coalesce(nullif(e->>'balance_remind_days', '')::int, balance_remind_days),
        default_lockout_days = coalesce(nullif(e->>'default_lockout_days', '')::int, default_lockout_days),
        emails_on = coalesce((e->>'emails_on')::boolean, emails_on),
        business_name = case when e ? 'business_name' then nullif(left(trim(e->>'business_name'), 100), '') else business_name end,
        signer_name = case when e ? 'signer_name' then nullif(left(trim(e->>'signer_name'), 100), '') else signer_name end,
        package_default = case when e ? 'package_default' then nullif(left(trim(e->>'package_default'), 2000), '') else package_default end,
        deposit_percent = least(100, greatest(0, coalesce(nullif(e->>'deposit_percent', '')::int, deposit_percent))),
        pricing = case when e ? 'pricing' then (case when jsonb_typeof(e->'pricing') = 'object' and jsonb_typeof(e->'pricing'->'types') = 'array'
                                                         and jsonb_array_length(e->'pricing'->'types') > 0 then e->'pricing' end) else pricing end,
        reviews = case when e ? 'reviews' then coalesce((select jsonb_agg(jsonb_build_object('name', left(r->>'name', 40), 'url', r->>'url'))
                         from jsonb_array_elements(case when jsonb_typeof(e->'reviews') = 'array' then e->'reviews' else '[]'::jsonb end) r
                         where coalesce(r->>'url', '') ~ '^https://[^\s]+$' and coalesce(r->>'name', '') <> ''), '[]'::jsonb) else reviews end,
        updated_at = now()
      where plan_settings.act_id = v_act;
      return jsonb_build_object('ok', true);

    else
      -- admin.file.* go to the plan-files Edge Function
      return jsonb_build_object('ok', false, 'error', 'unknown action');
    end case;
  end if;

  -- ===== public: quote page and availability (by the act's link name) =====
  if a = 'pricing' then
    select id into v_act from acts where handle = lower(coalesce(body->>'act', body->>'band', '')) and status = 'active';
    if v_act is null then return jsonb_build_object('ok', false, 'error', 'not found'); end if;
    return jsonb_build_object('ok', true, 'act', public.plan_act_info(v_act),
      'pricing', (select pricing from plan_settings where plan_settings.act_id = v_act));
  end if;

  if a in ('avail', 'quote.request') then
    select id into v_act from acts where handle = lower(coalesce(body->>'act', body->>'band', '')) and status = 'active';
    if v_act is null then return jsonb_build_object('ok', false, 'error', 'not found'); end if;
    if a = 'avail' or a = 'quote.request' then
      d := case when coalesce(body->>'date', body->'lead'->>'date', '') ~ '^\d{4}-\d{2}-\d{2}$' then coalesce(body->>'date', body->'lead'->>'date')::date end;
      if d is null then return jsonb_build_object('ok', false, 'error', case when a = 'avail' then 'bad date' else 'name, email and date are required' end); end if;
      select count(*) into n from plan_events x where x.act_id = v_act and x.date = d and lower(x.status) not in ('cancelled', 'lead');
      complete := d >= public.plan_today(v_act) and n < coalesce((select max_events_per_day from plan_settings where plan_settings.act_id = v_act), 1);
    end if;
    if a = 'avail' then
      -- Only yes/no leaves the server: never who is booked or where.
      return jsonb_build_object('ok', true, 'date', public.plan_ymd(d), 'available', complete)
        || case when d < public.plan_today(v_act) then jsonb_build_object('reason', 'past') else '{}'::jsonb end;
    end if;
    e := coalesce(body->'lead', '{}'::jsonb);
    if coalesce(e->>'website', '') <> '' then return jsonb_build_object('ok', true); end if;   -- honeypot: a bot
    if coalesce(trim(e->>'name'), '') = '' or coalesce(e->>'email', '') !~ '^[^@\s]+@[^@\s]+\.[^@\s]+$' then
      return jsonb_build_object('ok', false, 'error', 'name, email and date are required');
    end if;
    select count(*) into n from plan_leads l where l.act_id = v_act and l.created_at > now() - interval '1 minute';
    if n >= 20 then return jsonb_build_object('ok', false, 'error', 'busy, try again in a minute'); end if;
    insert into plan_leads(act_id, name, email, phone, date, type, hours, venue, guests, addons, estimate, available, message)
    values (v_act, left(trim(e->>'name'), 120), left(e->>'email', 200), left(coalesce(e->>'phone', ''), 60), d,
            left(coalesce(e->>'type', ''), 60), left(coalesce(e->>'hours', ''), 20), left(coalesce(e->>'venue', ''), 200),
            left(coalesce(e->>'guests', ''), 20),
            case when jsonb_typeof(e->'addons') = 'array' then e->'addons' else '[]'::jsonb end,
            greatest(0, round(coalesce(nullif(e->>'estimate', '')::numeric, 0)))::int, complete, left(coalesce(e->>'message', ''), 2000))
    returning id into t;
    return jsonb_build_object('ok', true, 'id', t, 'available', complete);
  end if;

  -- ===== read-only links that do not use the private key =====
  if a = 'timeline.view' then
    select * into ev from plan_events where view_key = coalesce(body->>'v', '') and coalesce(body->>'v', '') ~ '^[A-Za-z0-9_-]{24}$';
    if ev.id is null then return jsonb_build_object('ok', false, 'error', 'not found'); end if;
    return jsonb_build_object('ok', true, 'event', jsonb_build_object(
      'couple', ev.couple, 'date', public.plan_ymd(ev.date), 'venue', ev.venue, 'start', ev.start_time, 'end', ev.end_time,
      'type', ev.type, 'band', (select handle from acts where id = ev.act_id), 'act', public.plan_act_info(ev.act_id),
      'sections', coalesce((select jsonb_object_agg(ps.section, jsonb_build_object('updated', public.plan_iso(ps.updated_at), 'complete', ps.complete,
          'data', case when ps.section = 'timeline' then ps.data else
            -- only the song and people for each moment, never contact details
            coalesce((select jsonb_object_agg(m.key, jsonb_build_object('on', coalesce((m.value->>'on')::boolean, false), 'who', coalesce(m.value->>'who', ''), 'song', coalesce(m.value->>'song', '')))
                      from jsonb_each(case when jsonb_typeof(ps.data) = 'object' then ps.data else '{}'::jsonb end) m
                      where jsonb_typeof(m.value) = 'object' and m.value ? 'on'), '{}'::jsonb) end))
        from plan_sections ps where ps.event_id = ev.id and ps.section in ('timeline', 'form')), '{}'::jsonb)));
  end if;

  if a = 'guest' then
    return public.plan_guest(coalesce(body->>'g', ''));
  end if;

  -- ===== client (needs the event's private key) =====
  ev := public.plan_find(k);
  if ev.id is null then return jsonb_build_object('ok', false, 'error', 'not found'); end if;
  today := public.plan_today(ev.act_id);

  case a
  when 'event' then
    return jsonb_build_object('ok', true, 'event', public.plan_event_json(ev, false));

  when 'save' then
    if coalesce(body->>'section', '') not in ('form', 'timeline', 'music') then return jsonb_build_object('ok', false, 'error', 'bad section'); end if;
    if octet_length(coalesce(body->'data', 'null'::jsonb)::text) > 200000 then return jsonb_build_object('ok', false, 'error', 'too large'); end if;
    if public.plan_locked(ev) and not public.plan_can_manage(ev.act_id) then return jsonb_build_object('ok', false, 'error', 'locked'); end if;
    complete := coalesce((body->>'complete')::boolean, false);
    select ps.complete into was from plan_sections ps where ps.event_id = ev.id and ps.section = body->>'section';
    insert into plan_sections(event_id, section, data, complete, completed_at, updated_at)
    values (ev.id, body->>'section', body->'data', complete, case when complete then now() end, now())
    on conflict (event_id, section) do update set data = excluded.data, complete = excluded.complete, updated_at = now(),
      completed_at = case when excluded.complete then coalesce(plan_sections.completed_at, now()) end;
    return jsonb_build_object('ok', true, 'updated', public.plan_iso(now()), 'complete', complete, 'justCompleted', complete and not coalesce(was, false));

  when 'message' then
    t := trim(coalesce(body->>'text', ''));
    if t = '' then return jsonb_build_object('ok', false, 'error', 'empty message'); end if;
    if char_length(t) > 2000 then return jsonb_build_object('ok', false, 'error', 'too long'); end if;
    select count(*) into n from plan_messages where event_id = ev.id;
    if n >= 300 then return jsonb_build_object('ok', false, 'error', 'too many messages, please call or email us'); end if;
    insert into plan_messages(event_id, sender, text) values (ev.id, 'client', t);
    return jsonb_build_object('ok', true, 'at', public.plan_iso(now()), 'messages', public.plan_messages_json(ev.id));

  when 'top' then
    -- The act's most requested songs at its own shows (titles, artists and counts only).
    return jsonb_build_object('ok', true, 'songs', coalesce((select jsonb_agg(jsonb_build_array(x.song, x.artist, x.n) order by x.n desc, x.song)
      from (select min(r.song) song, min(r.artist) artist, count(*) n from requests r where r.act_id = ev.act_id
            group by lower(regexp_replace(r.song || '|' || r.artist, '[^a-zA-Z0-9|]+', ' ', 'g'))
            having count(*) >= 2 order by count(*) desc limit 60) x), '[]'::jsonb));

  when 'money' then
    return public.plan_money(ev, false);

  when 'contract' then
    select * into c from plan_contracts where event_id = ev.id;
    if c.event_id is null or c.hash = '' then
      return jsonb_build_object('ok', true, 'status', 'none', 'couple', ev.couple, 'date', public.plan_ymd(ev.date),
        'band', (select handle from acts where id = ev.act_id), 'act', public.plan_act_info(ev.act_id));
    end if;
    return jsonb_build_object('ok', true, 'status', public.plan_contract_status(c), 'couple', ev.couple, 'date', public.plan_ymd(ev.date),
      'band', (select handle from acts where id = ev.act_id), 'act', public.plan_act_info(ev.act_id),
      'title', c.title, 'text', c.text, 'hash', c.hash, 'sentAt', public.plan_iso(c.sent_at),
      'clientName', c.client_name, 'clientSig', c.client_sig, 'clientSignedAt', public.plan_iso(c.client_signed_at),
      'djName', c.dj_name, 'djSig', c.dj_sig, 'djSignedAt', public.plan_iso(c.dj_signed_at));

  when 'contract.sign' then
    select * into c from plan_contracts where event_id = ev.id for update;
    if c.event_id is null or c.hash = '' then return jsonb_build_object('ok', false, 'error', 'no contract to sign'); end if;
    if c.client_signed_at is not null then return jsonb_build_object('ok', false, 'error', 'already signed'); end if;
    if coalesce(body->>'hash', '') <> c.hash then return jsonb_build_object('ok', false, 'error', 'the contract changed; please reload and read it again'); end if;
    if coalesce((body->>'consent')::boolean, false) is not true then return jsonb_build_object('ok', false, 'error', 'please agree to sign electronically'); end if;
    t := trim(coalesce(body->>'name', ''));
    if char_length(t) < 2 then return jsonb_build_object('ok', false, 'error', 'type your full name'); end if;
    if not public.plan_valid_sig(body->>'sig') then return jsonb_build_object('ok', false, 'error', 'please draw your signature'); end if;
    update plan_contracts set client_name = left(t, 120), client_sig = body->>'sig', client_signed_at = now(),
      client_agent = left(coalesce(body->>'agent', ''), 300), updated_at = now() where event_id = ev.id;
    return jsonb_build_object('ok', true);

  when 'survey' then
    return jsonb_build_object('ok', true, 'couple', ev.couple, 'date', public.plan_ymd(ev.date), 'type', ev.type,
      'band', (select handle from acts where id = ev.act_id), 'act', public.plan_act_info(ev.act_id), 'open', today >= ev.date,
      'done', exists (select 1 from plan_surveys where event_id = ev.id),
      'rating', coalesce((select rating from plan_surveys where event_id = ev.id), 0),
      'answers', (select answers from plan_surveys where event_id = ev.id));

  when 'survey.save' then
    if today < ev.date then return jsonb_build_object('ok', false, 'error', 'the survey opens after your event'); end if;
    n := round(coalesce(nullif(body->>'rating', '')::numeric, 0))::int;
    if n < 1 or n > 5 then return jsonb_build_object('ok', false, 'error', 'pick 1 to 5 stars'); end if;
    if octet_length(coalesce(body->'answers', '{}'::jsonb)::text) > 20000 then return jsonb_build_object('ok', false, 'error', 'too long'); end if;
    insert into plan_surveys(event_id, rating, answers, name)
    values (ev.id, n, coalesce(body->'answers', '{}'::jsonb), left(coalesce(body->>'name', ''), 120))
    on conflict (event_id) do update set at = now(), rating = excluded.rating, answers = excluded.answers, name = excluded.name;
    return jsonb_build_object('ok', true);

  else
    -- file.* and pay.* go to Edge Functions (they need secret keys)
    return jsonb_build_object('ok', false, 'error', 'unknown action');
  end case;
exception when others then
  return jsonb_build_object('ok', false, 'error', sqlerrm);
end $$;

-- What the guest request page needs for an event's link (?e=<guestId>): the client's Do Not
-- Play songs, and whether requests are closed. Nothing private.
create or replace function public.plan_guest(g text) returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare ev plan_events; dnp jsonb; closed boolean; today date; lt timestamp;
begin
  if g !~ '^[A-Za-z0-9_-]{16}$' then return jsonb_build_object('ok', false, 'error', 'not found'); end if;
  select * into ev from plan_events where guest_id = g;
  if ev.id is null then return jsonb_build_object('ok', false, 'error', 'not found'); end if;
  select coalesce(jsonb_agg(jsonb_build_object('t', x->>'t', 'a', coalesce(x->>'a', ''))), '[]'::jsonb) into dnp
  from plan_sections ps, jsonb_array_elements(case when jsonb_typeof(ps.data->'lists'->'dnp') = 'array' then ps.data->'lists'->'dnp' else '[]'::jsonb end) x
  where ps.event_id = ev.id and ps.section = 'music' and coalesce(x->>'t', '') <> '';
  today := public.plan_today(ev.act_id);
  lt := now() at time zone public.plan_tz(ev.act_id);
  -- Event night runs to 4 AM, so requests don't shut off at midnight while the party is going.
  closed := lower(ev.status) = 'cancelled' or case when ev.guest_close_days > 0 then today >= ev.date - ev.guest_close_days else lt >= ev.date + 1 + time '04:00' end;
  return jsonb_build_object('ok', true, 'couple', ev.couple, 'date', public.plan_ymd(ev.date), 'closed', closed, 'dnp', dnp,
    'tonight', lt >= ev.date and lt < ev.date + 1 + time '04:00',   -- false = the guest page uses the event's list, never the act's live queue
    'band', (select handle from acts where id = ev.act_id));
end $$;


-- A guest asks for a song before the event (shared guest link). No tips, no sign-in.
create or replace function public.plan_guest_add(g text, p_song text, p_artist text, p_name text, p_token text) returns jsonb
language plpgsql security definer set search_path = public as $$
declare r jsonb; sg text := left(trim(coalesce(p_song, '')), 120); ar text := left(trim(coalesce(p_artist, '')), 120);
        nm text := left(trim(coalesce(p_name, '')), 60); tk text := left(coalesce(p_token, ''), 40); ev plan_events; n int;
begin
  r := public.plan_guest(g);
  if not coalesce((r->>'ok')::boolean, false) then return jsonb_build_object('ok', false, 'error', 'not found'); end if;
  if (r->>'closed')::boolean then return jsonb_build_object('ok', false, 'error', 'Requests for this event are closed.'); end if;
  if sg = '' then return jsonb_build_object('ok', false, 'error', 'Pick a song first.'); end if;
  select * into ev from plan_events where guest_id = g;
  if exists (select 1 from jsonb_array_elements(r->'dnp') x
             where lower(regexp_replace(x->>'t', '[^a-zA-Z0-9]+', '', 'g')) = lower(regexp_replace(sg, '[^a-zA-Z0-9]+', '', 'g'))) then
    return jsonb_build_object('ok', false, 'error', 'Sorry, the hosts asked us not to play that one. Please pick another song.');
  end if;
  if tk <> '' then
    select count(*) into n from plan_guest_requests where event_id = ev.id and token = tk;
    if n >= 10 then return jsonb_build_object('ok', false, 'error', 'You have sent 10 requests for this event. Thank you!'); end if;
    if exists (select 1 from plan_guest_requests where event_id = ev.id and token = tk and lower(song) = lower(sg) and lower(artist) = lower(ar)) then
      return jsonb_build_object('ok', true, 'dup', true);
    end if;
  end if;
  select count(*) into n from plan_guest_requests where event_id = ev.id;
  if n >= 2000 then return jsonb_build_object('ok', false, 'error', 'This event has all the requests it can take. Thank you!'); end if;
  insert into plan_guest_requests(event_id, song, artist, name, token) values (ev.id, sg, ar, nm, tk);
  return jsonb_build_object('ok', true);
end $$;

grant execute on function public.plan_api(jsonb) to anon, authenticated;
grant execute on function public.plan_guest_add(text, text, text, text, text) to anon, authenticated;
revoke all on function public.plan_guest_requests_json(uuid) from public, anon, authenticated;
grant execute on function public.plan_guest(text) to anon, authenticated;

-- ---------- for the Edge Functions only (service role) ----------

-- plan-files: who may touch this event's files? Returns the event and the side ('client' or 'dj').
create or replace function public.svc_plan_event_by_key(p_key text) returns public.plan_events
language sql stable security definer set search_path = public as $$ select * from public.plan_find(p_key) $$;

create or replace function public.svc_plan_set_payment(p_id text, p_status text, p_intent text, p_amount int)
returns void language sql security definer set search_path = public as $$
  update plan_payments set status = p_status, stripe_intent = coalesce(p_intent, stripe_intent),
    amount = coalesce(p_amount, amount), updated_at = now() where id = p_id
$$;

do $$ declare f text; begin
  foreach f in array array['public.svc_plan_event_by_key(text)', 'public.svc_plan_set_payment(text,text,text,int)'] loop
    execute 'revoke all on function ' || f || ' from public, anon, authenticated';
    execute 'grant execute on function ' || f || ' to service_role';
  end loop;
end $$;
