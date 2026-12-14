-- Encore Phase 4: invite requests from the home page + Steve's admin screen. Run after phase2.sql. Safe to run again.

create table if not exists public.invite_requests (
  id         bigint generated always as identity primary key,
  name       text not null check (char_length(name) between 1 and 80),
  kind       text not null default 'band' check (kind in ('band','dj','solo','other')),
  email      text not null check (email ~* '^[^@\s]+@[^@\s]+\.[^@\s]+$' and char_length(email) <= 120),
  phone      text not null default '' check (char_length(phone) <= 30),
  city       text not null default '' check (char_length(city) <= 60),
  link       text not null default '' check (char_length(link) <= 200),
  note       text not null default '' check (char_length(note) <= 500),
  status     text not null default 'new' check (status in ('new','invited','declined')),
  invite_code text,
  created_at timestamptz not null default now()
);
alter table public.invite_requests enable row level security;
drop policy if exists invite_requests_admin on public.invite_requests;
create policy invite_requests_admin on public.invite_requests for all using (public.is_admin()) with check (public.is_admin());
grant select, update, delete on public.invite_requests to authenticated;   -- admin-only through RLS

-- Home page form: anyone can ask for an invite (one per email per day).
create or replace function public.request_invite(p_name text, p_kind text, p_email text, p_phone text, p_city text, p_link text, p_note text)
returns boolean language plpgsql security definer set search_path = public as $$
begin
  p_email := lower(trim(coalesce(p_email,'')));
  if p_email !~* '^[^@\s]+@[^@\s]+\.[^@\s]+$' then raise exception 'Please enter a valid email.'; end if;
  if trim(coalesce(p_name,'')) = '' then raise exception 'Please enter your band or DJ name.'; end if;
  if exists (select 1 from invite_requests where email = p_email and created_at > now() - interval '1 day') then return true; end if;
  if (select count(*) from invite_requests where created_at > now() - interval '1 hour') > 50 then
    raise exception 'Lots of requests right now. Please try again later.'; end if;
  insert into invite_requests(name, kind, email, phone, city, link, note)
  values (left(trim(p_name),80), case when p_kind in ('band','dj','solo','other') then p_kind else 'other' end, p_email,
          left(trim(coalesce(p_phone,'')),30), left(trim(coalesce(p_city,'')),60), left(trim(coalesce(p_link,'')),200), left(trim(coalesce(p_note,'')),500));
  return true;
end $$;
grant execute on function public.request_invite(text,text,text,text,text,text,text) to anon, authenticated;

-- Admin overview: every act with its owner's email and recent activity (admins only).
create or replace function public.admin_acts()
returns table (id uuid, handle text, name text, kind text, status text, plan text, is_open boolean, has_stripe boolean,
               owner_email text, created_at timestamptz, songs bigint, requests_30d bigint, played_30d bigint, tips_played_30d numeric)
language plpgsql stable security definer set search_path = public as $$
begin
  if not public.is_admin() then raise exception 'Admins only.'; end if;
  return query
  select a.id, a.handle, a.name, a.kind, a.status, a.plan, a.is_open, (a.stripe_account_id is not null),
         (select u.email::text from act_members m join auth.users u on u.id = m.user_id where m.act_id = a.id order by m.role = 'owner' desc limit 1),
         a.created_at,
         (select count(*) from songs s where s.act_id = a.id),
         (select count(*) from requests r where r.act_id = a.id and r.created_at > now() - interval '30 days'),
         (select count(*) from requests r where r.act_id = a.id and r.status = 'played' and r.created_at > now() - interval '30 days'),
         (select coalesce(sum(r.tip),0) from requests r where r.act_id = a.id and r.status = 'played' and r.created_at > now() - interval '30 days')
  from acts a order by a.created_at desc;
end $$;
grant execute on function public.admin_acts() to authenticated;

-- Make Steve an admin (run once, with his sign-in email):
-- insert into public.admins(user_id) select id from auth.users where email = '<steve sign-in email>' on conflict do nothing;

-- Venue TV screen (/tv.html?a=<handle>): what's playing and what was played, titles only, no guest details.
create or replace function public.act_board(act_handle text)
returns table (song text, artist text, played_at timestamptz, waiting bigint)
language sql stable security definer set search_path = public as $$
  with a as (select id from acts where handle = lower(act_handle) and status = 'active')
  select r.song, r.artist, r.updated_at,
         (select count(*) from requests q where q.act_id = (select id from a) and q.status = 'new' and q.created_at > now() - interval '12 hours')
  from requests r
  where r.act_id = (select id from a) and r.status = 'played' and r.updated_at > now() - interval '12 hours'
  order by r.updated_at desc limit 8
$$;
grant execute on function public.act_board(text) to anon, authenticated;
