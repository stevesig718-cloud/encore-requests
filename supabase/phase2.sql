-- Encore Live Phase 2: song lists, guest requests, live queue.
-- Run after schema.sql. Safe to run again.
-- Rule (Steve): guests are never asked to pay for a song until it is marked played; skipped songs are free.

create table if not exists public.songs (
  id         bigint generated always as identity primary key,
  act_id     uuid not null references public.acts(id) on delete cascade,
  title      text not null check (char_length(title) between 1 and 120),
  artist     text not null default '' check (char_length(artist) <= 120),
  decade     text not null default '' check (char_length(decade) <= 20),
  styles     text not null default '' check (char_length(styles) <= 80),   -- 'Rock|Dance'
  hidden     boolean not null default false,
  created_at timestamptz not null default now()
);
create index if not exists songs_act on public.songs(act_id);

create table if not exists public.requests (
  id          uuid primary key default gen_random_uuid(),
  act_id      uuid not null references public.acts(id) on delete cascade,
  song        text not null check (char_length(song) between 1 and 120),
  artist      text not null default '' check (char_length(artist) <= 120),
  guest_name  text not null default '' check (char_length(guest_name) <= 60),
  message     text not null default '' check (char_length(message) <= 280),
  tip         numeric(6,2) not null default 0 check (tip = 0 or tip between 1 and 500),   -- $1 to $500, or 0 = no tip
  pay_method  text not null default 'none' check (pay_method in ('none','venmo','cashapp','paypal','card')),
  status      text not null default 'new' check (status in ('new','played','skipped')),
  paid        boolean not null default false,     -- set by the act (or Stripe later)
  guest_token uuid not null,                      -- random id kept on the guest's phone
  venue       text,
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now()
);
create index if not exists requests_act_time on public.requests(act_id, created_at desc);
create index if not exists requests_guest on public.requests(guest_token, created_at desc);

drop trigger if exists requests_touch on public.requests;
create trigger requests_touch before update on public.requests for each row execute function public.touch_updated_at();

-- Members can only change status/paid on requests (not what the guest wrote)
create or replace function public.protect_request_columns() returns trigger
language plpgsql as $$
begin
  new.act_id := old.act_id; new.song := old.song; new.artist := old.artist; new.guest_name := old.guest_name;
  new.message := old.message; new.tip := old.tip; new.pay_method := old.pay_method;
  new.guest_token := old.guest_token; new.created_at := old.created_at;
  return new;
end $$;
drop trigger if exists requests_protect on public.requests;
create trigger requests_protect before update on public.requests for each row execute function public.protect_request_columns();

alter table public.songs    enable row level security;
alter table public.requests enable row level security;

drop policy if exists songs_public_read on public.songs;
drop policy if exists songs_member_read on public.songs;
drop policy if exists songs_member_all  on public.songs;
create policy songs_member_read on public.songs for select using (public.is_member(act_id) or public.is_admin());
create policy songs_member_all  on public.songs for all using (public.is_member(act_id) or public.is_admin()) with check (public.is_member(act_id) or public.is_admin());

drop policy if exists requests_member_read   on public.requests;
drop policy if exists requests_member_update on public.requests;
create policy requests_member_read   on public.requests for select using (public.is_member(act_id) or public.is_admin());
create policy requests_member_update on public.requests for update using (public.is_member(act_id)) with check (public.is_member(act_id));

grant select on public.songs to authenticated;
grant insert, update, delete on public.songs to authenticated;
grant select, update on public.requests to authenticated;

-- Guests send a request through this function only (no direct table access).
create or replace function public.submit_request(
  act_handle text, p_song text, p_artist text, p_name text, p_message text,
  p_tip numeric, p_pay text, p_token uuid)
returns uuid language plpgsql security definer set search_path = public as $$
declare a acts; new_id uuid; recent int;
begin
  select * into a from acts where handle = lower(act_handle) and status = 'active';
  if not found then raise exception 'This band or DJ was not found.'; end if;
  if not a.is_open or (a.closes_at is not null and a.closes_at <= now()) then
    raise exception 'Requests are closed right now.'; end if;
  if p_token is null then raise exception 'Missing guest id.'; end if;
  select count(*) into recent from requests where guest_token = p_token and created_at > now() - interval '1 hour';
  if recent >= 15 then raise exception 'That''s a lot of requests! Please wait a bit before sending more.'; end if;
  p_tip := round(coalesce(p_tip,0), 2);
  if p_tip < 0 or p_tip > 500 then raise exception 'Tips can be up to $500.'; end if;
  if p_tip > 0 and p_tip < 1 then raise exception 'Tips start at $1.'; end if;
  if p_tip > 0 and p_tip < a.tip_min then raise exception 'The minimum tip is $%.', a.tip_min; end if;
  if p_pay is not null and p_pay not in ('none','venmo','cashapp','paypal') then p_pay := 'none'; end if;
  if trim(coalesce(p_song,'')) = '' then raise exception 'Please pick or type a song.'; end if;
  if p_tip = 0 and a.tip_min > 0 then raise exception 'The minimum tip is $%.', a.tip_min; end if;
  if p_tip = 0 then p_pay := 'none'; end if;
  insert into requests(act_id, song, artist, guest_name, message, tip, pay_method, guest_token, venue)
  values (a.id, left(trim(p_song),120), left(trim(coalesce(p_artist,'')),120), left(trim(coalesce(p_name,'')),60),
          left(trim(coalesce(p_message,'')),280), p_tip, coalesce(p_pay,'none'), p_token, a.venue)
  returning id into new_id;
  return new_id;
end $$;

-- A guest's own requests from the last 12 hours (to show the Pay button once played).
create or replace function public.my_requests(p_token uuid)
returns table (id uuid, song text, artist text, tip numeric, pay_method text, status text, paid boolean, created_at timestamptz, handle text)
language sql stable security definer set search_path = public as $$
  select r.id, r.song, r.artist, r.tip, r.pay_method, r.status, r.paid, r.created_at, a.handle
  from requests r join acts a on a.id = r.act_id
  where r.guest_token = p_token and r.created_at > now() - interval '12 hours'
  order by r.created_at desc limit 30
$$;

-- Guests read an act's visible song list by its link name.
create or replace function public.act_songs(act_handle text)
returns table (title text, artist text, decade text, styles text)
language sql stable security definer set search_path = public as $$
  select s.title, s.artist, s.decade, s.styles from songs s join acts a on a.id = s.act_id
  where a.handle = lower(act_handle) and a.status = 'active' and not s.hidden
  order by s.title limit 3000
$$;

grant execute on function public.act_songs(text) to anon, authenticated;
grant execute on function public.submit_request(text,text,text,text,text,numeric,text,uuid) to anon, authenticated;
grant execute on function public.my_requests(uuid) to anon, authenticated;

-- Live updates for the act's queue screen
do $$ begin
  alter publication supabase_realtime add table public.requests;
exception when duplicate_object then null; end $$;
