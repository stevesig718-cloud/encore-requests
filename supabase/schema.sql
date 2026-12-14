-- Encore Live: self-serve DJ and band back end (Phase 1)
-- Run once in Supabase: Dashboard > SQL Editor > New query > paste > Run.
-- Safe to run again: everything uses "if not exists" / "or replace".
--
-- Data separation: every act's rows are locked with row-level security (RLS).
-- A signed-in member can read and change only acts they belong to.
-- Guests (not signed in) can only read the public profile of an act.
-- New acts can only be created with an invite code from the Encore admin.

create extension if not exists pgcrypto with schema extensions;

-- ---------- tables ----------

create table if not exists public.acts (
  id           uuid primary key default gen_random_uuid(),
  handle       text not null unique
               check (handle ~ '^[a-z0-9]([a-z0-9-]{0,28}[a-z0-9])?$'),   -- encorerequest.com/<handle>
  name         text not null check (char_length(name) between 1 and 60),
  kind         text not null default 'band' check (kind in ('band','dj','solo','duo','other')),
  logo_url     text,
  about        text check (char_length(about) <= 2000),
  email        text check (char_length(email) <= 120),
  phone        text check (char_length(phone) <= 30),
  city         text check (char_length(city) <= 60),
  booking_url  text check (booking_url is null or booking_url ~ '^https://'),
  socials      jsonb not null default '{}'::jsonb,          -- {fb, ig, tt, yt, sp, web}: https links only (checked in app)
  -- request page defaults
  tip_default  numeric(6,2) not null default 5  check (tip_default >= 0),
  tip_min      numeric(6,2) not null default 0  check (tip_min >= 0),
  tip_options  int[]        not null default '{2,5,10,20}',
  open_on      text,                                        -- decade or style the song list opens on, e.g. '90s'
  decades      text[]       not null default '{}',
  styles       text[]       not null default '{}',
  colors       jsonb        not null default '{}'::jsonb,   -- {bg, accent}
  pay_handles  jsonb        not null default '{}'::jsonb,   -- {venmo, cashapp, paypal} until Stripe Connect
  -- tonight
  is_open      boolean not null default false,
  venue        text check (char_length(venue) <= 80),
  closes_at    timestamptz,
  -- bridge for acts already live on the old request page (Booyah!)
  legacy_link  text check (legacy_link is null or legacy_link ~ '^https://'),
  status       text not null default 'active' check (status in ('active','paused')),
  -- billing (set by Encore / Stripe webhooks only, never by the act)
  plan               text not null default 'free' check (plan in ('free','pro','premium')),
  plan_renews_at     timestamptz,
  fee_percent        numeric(4,2) not null default 5 check (fee_percent between 0 and 30),  -- Encore's cut of card tips
  stripe_customer_id text,
  stripe_account_id  text,   -- Stripe Connect account that receives this act's tips
  created_at   timestamptz not null default now(),
  updated_at   timestamptz not null default now()
);

create table if not exists public.act_members (
  act_id   uuid not null references public.acts(id) on delete cascade,
  user_id  uuid not null references auth.users(id) on delete cascade,
  role     text not null default 'owner' check (role in ('owner','member')),
  added_at timestamptz not null default now(),
  primary key (act_id, user_id)
);

create table if not exists public.invites (
  code       text primary key default upper(substr(encode(extensions.gen_random_bytes(6),'hex'),1,8)),
  note       text,                         -- who it is for, e.g. 'Mike - acoustic duo'
  created_at timestamptz not null default now(),
  used_by    uuid references auth.users(id),
  used_at    timestamptz,
  act_id     uuid references public.acts(id) on delete set null
);

-- Encore staff (Steve). Add a row by hand after first sign-in: see supabase/README.md
create table if not exists public.admins (
  user_id uuid primary key references auth.users(id) on delete cascade
);

-- Words nobody can take as a handle
create table if not exists public.reserved_handles (handle text primary key);
insert into public.reserved_handles(handle) values
  ('admin'),('api'),('app'),('www'),('help'),('support'),('login'),('signup'),('encore'),
  ('encoremix'),('dashboard'),('settings'),('r'),('plan'),('live'),('about'),('pricing'),('terms'),('privacy')
on conflict do nothing;

-- ---------- helpers ----------

create or replace function public.is_member(a uuid) returns boolean
language sql stable security definer set search_path = public as $$
  select exists (select 1 from act_members where act_id = a and user_id = auth.uid())
$$;

create or replace function public.is_admin() returns boolean
language sql stable security definer set search_path = public as $$
  select exists (select 1 from admins where user_id = auth.uid())
$$;

create or replace function public.touch_updated_at() returns trigger language plpgsql as $$
begin new.updated_at = now(); return new; end $$;
drop trigger if exists acts_touch on public.acts;
create trigger acts_touch before update on public.acts for each row execute function public.touch_updated_at();

-- Members may not change protected columns (status is admin-only; legacy_link admin-only)
create or replace function public.protect_act_columns() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if not public.is_admin() then
    new.status := old.status;
    new.legacy_link := old.legacy_link;
    new.plan := old.plan;
    new.plan_renews_at := old.plan_renews_at;
    new.fee_percent := old.fee_percent;
    new.stripe_customer_id := old.stripe_customer_id;
    new.stripe_account_id := old.stripe_account_id;
    new.id := old.id;
    new.created_at := old.created_at;
  end if;
  if new.handle <> old.handle and exists (select 1 from reserved_handles where handle = new.handle) then
    raise exception 'That link name is reserved. Please pick another.';
  end if;
  return new;
end $$;
drop trigger if exists acts_protect on public.acts;
create trigger acts_protect before update on public.acts for each row execute function public.protect_act_columns();

-- Is a handle free? (for the live "available" check while typing)
create or replace function public.handle_available(h text) returns boolean
language sql stable security definer set search_path = public as $$
  select h ~ '^[a-z0-9]([a-z0-9-]{0,28}[a-z0-9])?$'
     and not exists (select 1 from acts where handle = h)
     and not exists (select 1 from reserved_handles where handle = h)
$$;

-- Redeem an invite: creates the act and makes the caller its owner. The only way to create an act.
create or replace function public.claim_invite(invite_code text, act_name text, act_handle text, act_kind text default 'band')
returns uuid language plpgsql security definer set search_path = public as $$
declare inv invites; new_id uuid;
begin
  if auth.uid() is null then raise exception 'Please sign in first.'; end if;
  select * into inv from invites where code = upper(trim(invite_code)) for update;
  if not found then raise exception 'That invite code was not found.'; end if;
  if inv.used_by is not null then raise exception 'That invite code has already been used.'; end if;
  act_handle := lower(trim(act_handle));
  if not public.handle_available(act_handle) then raise exception 'That link name is taken or not allowed. Please pick another.'; end if;
  insert into acts(handle, name, kind) values (act_handle, trim(act_name), coalesce(act_kind,'band')) returning id into new_id;
  insert into act_members(act_id, user_id, role) values (new_id, auth.uid(), 'owner');
  update invites set used_by = auth.uid(), used_at = now(), act_id = new_id where code = inv.code;
  return new_id;
end $$;

-- ---------- public view for guests (no private fields) ----------

create or replace view public.acts_public with (security_invoker = false) as
  select handle, name, kind, logo_url, about, city, booking_url, socials,
         tip_default, tip_min, tip_options, open_on, decades, styles, colors, pay_handles,
         is_open and (closes_at is null or closes_at > now()) as is_open,
         venue, legacy_link, email, phone
  from public.acts where status = 'active';

-- ---------- row-level security ----------

alter table public.acts             enable row level security;
alter table public.act_members      enable row level security;
alter table public.invites          enable row level security;
alter table public.admins           enable row level security;
alter table public.reserved_handles enable row level security;

drop policy if exists acts_member_read   on public.acts;
drop policy if exists acts_member_update on public.acts;
drop policy if exists acts_admin_all     on public.acts;
create policy acts_member_read   on public.acts for select using (public.is_member(id) or public.is_admin());
create policy acts_member_update on public.acts for update using (public.is_member(id)) with check (public.is_member(id));
create policy acts_admin_all     on public.acts for all using (public.is_admin()) with check (public.is_admin());

drop policy if exists members_read  on public.act_members;
drop policy if exists members_admin on public.act_members;
create policy members_read  on public.act_members for select using (user_id = auth.uid() or public.is_member(act_id) or public.is_admin());
create policy members_admin on public.act_members for all using (public.is_admin()) with check (public.is_admin());

drop policy if exists invites_admin on public.invites;
create policy invites_admin on public.invites for all using (public.is_admin()) with check (public.is_admin());

drop policy if exists admins_self on public.admins;
create policy admins_self on public.admins for select using (user_id = auth.uid());

drop policy if exists reserved_read on public.reserved_handles;
create policy reserved_read on public.reserved_handles for select using (true);

-- Table access for the API roles (RLS above still decides which rows)
grant usage on schema public to anon, authenticated;
grant select, update on public.acts to authenticated;
grant insert, delete on public.acts to authenticated;          -- admin-only through RLS
grant select, insert, update, delete on public.act_members to authenticated;  -- writes admin-only through RLS
grant select, insert, update, delete on public.invites to authenticated;      -- admin-only through RLS
grant select on public.admins to authenticated;
grant select on public.reserved_handles to anon, authenticated;
grant select on public.acts_public to anon, authenticated;
grant execute on function public.handle_available(text) to anon, authenticated;
grant execute on function public.claim_invite(text,text,text,text) to authenticated;
revoke execute on function public.claim_invite(text,text,text,text) from anon;

-- ---------- logo storage ----------
-- Bucket "logos": anyone can view; a member can upload only into the folder named after their act id.

insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('logos', 'logos', true, 2097152, array['image/png','image/jpeg','image/webp'])
on conflict (id) do update set public = true, file_size_limit = 2097152,
  allowed_mime_types = array['image/png','image/jpeg','image/webp'];

drop policy if exists logos_member_insert on storage.objects;
drop policy if exists logos_member_update on storage.objects;
drop policy if exists logos_member_delete on storage.objects;
create policy logos_member_insert on storage.objects for insert to authenticated
  with check (bucket_id = 'logos' and public.is_member(((storage.foldername(name))[1])::uuid));
create policy logos_member_update on storage.objects for update to authenticated
  using (bucket_id = 'logos' and public.is_member(((storage.foldername(name))[1])::uuid));
create policy logos_member_delete on storage.objects for delete to authenticated
  using (bucket_id = 'logos' and public.is_member(((storage.foldername(name))[1])::uuid));
