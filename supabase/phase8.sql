-- Phase 8: team logins. An act's owner invites band members or planners; each signs in with their own
-- Google or email account and joins the act from an invite link. Owners can remove members.
-- Safe to run more than once.

create table if not exists public.team_invites (
  code        text primary key default upper(substr(encode(extensions.gen_random_bytes(8),'hex'),1,12)),
  act_id      uuid not null references public.acts(id) on delete cascade,
  email       text not null check (char_length(email) between 3 and 120),
  role        text not null default 'member' check (role in ('owner','member')),
  created_by  uuid references auth.users(id) on delete set null,
  created_at  timestamptz not null default now(),
  expires_at  timestamptz not null default now() + interval '14 days',
  used_by     uuid references auth.users(id) on delete set null,
  used_at     timestamptz
);
alter table public.team_invites enable row level security;
drop policy if exists team_invites_admin on public.team_invites;
create policy team_invites_admin on public.team_invites for all using (public.is_admin()) with check (public.is_admin());

create or replace function public.is_owner(a uuid) returns boolean
language sql stable security definer set search_path = public as $$
  select exists (select 1 from act_members where act_id = a and user_id = auth.uid() and role = 'owner')
$$;

-- Owner: invite someone by email. Returns the invite code (the dashboard turns it into a link).
create or replace function public.team_invite(p_act uuid, p_email text, p_role text default 'member')
returns text language plpgsql security definer set search_path = public as $$
declare c text; n int;
begin
  if not (public.is_owner(p_act) or public.is_admin()) then raise exception 'Only the account owner can invite people.'; end if;
  p_email := lower(trim(coalesce(p_email, '')));
  if p_email !~ '^[^@\s]+@[^@\s]+\.[^@\s]+$' then raise exception 'Please enter a valid email address.'; end if;
  if coalesce(p_role, 'member') not in ('owner', 'member') then p_role := 'member'; end if;
  select count(*) into n from team_invites where act_id = p_act and created_at > now() - interval '1 day';
  if n >= 20 then raise exception 'Too many invites today. Please try again tomorrow.'; end if;
  select count(*) into n from act_members where act_id = p_act;
  if n >= 10 then raise exception 'An act can have up to 10 logins.'; end if;
  -- One open invite per email: replace an older unused one.
  delete from team_invites where act_id = p_act and email = p_email and used_by is null;
  insert into team_invites(act_id, email, role, created_by) values (p_act, p_email, coalesce(p_role, 'member'), auth.uid()) returning code into c;
  return c;
end $$;

-- Anyone signed in with the invite link: join the act.
create or replace function public.team_accept(p_code text)
returns uuid language plpgsql security definer set search_path = public as $$
declare inv team_invites;
begin
  if auth.uid() is null then raise exception 'Please sign in first.'; end if;
  select * into inv from team_invites where code = upper(trim(coalesce(p_code, ''))) for update;
  if not found then raise exception 'That invite link was not found. Ask the account owner for a new one.'; end if;
  if inv.used_by is not null and inv.used_by <> auth.uid() then raise exception 'That invite link has already been used. Ask the account owner for a new one.'; end if;
  if inv.expires_at < now() then raise exception 'That invite link has expired. Ask the account owner for a new one.'; end if;
  insert into act_members(act_id, user_id, role) values (inv.act_id, auth.uid(), inv.role)
    on conflict (act_id, user_id) do nothing;
  update team_invites set used_by = auth.uid(), used_at = now() where code = inv.code;
  return inv.act_id;
end $$;

-- Members: who has a login, plus open invites.
create or replace function public.team_list(p_act uuid)
returns jsonb language plpgsql stable security definer set search_path = public as $$
begin
  if not (public.is_member(p_act) or public.is_admin()) then raise exception 'Not allowed.'; end if;
  return jsonb_build_object(
    'members', coalesce((select jsonb_agg(jsonb_build_object('user_id', m.user_id, 'email', u.email, 'role', m.role, 'me', m.user_id = auth.uid(), 'added', m.added_at) order by m.added_at)
                         from act_members m join auth.users u on u.id = m.user_id where m.act_id = p_act), '[]'::jsonb),
    'invites', coalesce((select jsonb_agg(jsonb_build_object('code', i.code, 'email', i.email, 'role', i.role, 'expires', i.expires_at) order by i.created_at desc)
                         from team_invites i where i.act_id = p_act and i.used_by is null and i.expires_at > now()), '[]'::jsonb),
    'owner', public.is_owner(p_act) or public.is_admin());
end $$;

-- Owner: remove a login or cancel an invite. Members can remove themselves. The last owner can't be removed.
create or replace function public.team_remove(p_act uuid, p_user uuid default null, p_code text default null)
returns void language plpgsql security definer set search_path = public as $$
declare owners int; r text;
begin
  if p_code is not null then
    if not (public.is_owner(p_act) or public.is_admin()) then raise exception 'Only the account owner can cancel invites.'; end if;
    delete from team_invites where act_id = p_act and code = upper(p_code) and used_by is null;
    return;
  end if;
  if not (public.is_owner(p_act) or public.is_admin() or p_user = auth.uid()) then raise exception 'Only the account owner can remove people.'; end if;
  select role into r from act_members where act_id = p_act and user_id = p_user;
  if r is null then return; end if;
  select count(*) into owners from act_members where act_id = p_act and role = 'owner';
  if r = 'owner' and owners <= 1 then raise exception 'You are the only owner. Make someone else an owner first.'; end if;
  delete from act_members where act_id = p_act and user_id = p_user;
end $$;

-- Owner: make a member an owner (or back).
create or replace function public.team_role(p_act uuid, p_user uuid, p_role text)
returns void language plpgsql security definer set search_path = public as $$
declare owners int;
begin
  if not (public.is_owner(p_act) or public.is_admin()) then raise exception 'Only the account owner can change roles.'; end if;
  if p_role not in ('owner', 'member') then raise exception 'Unknown role.'; end if;
  select count(*) into owners from act_members where act_id = p_act and role = 'owner';
  if p_role = 'member' and owners <= 1 and exists (select 1 from act_members where act_id = p_act and user_id = p_user and role = 'owner')
    then raise exception 'You are the only owner. Make someone else an owner first.'; end if;
  update act_members set role = p_role where act_id = p_act and user_id = p_user;
end $$;

do $$ declare f text; begin
  foreach f in array array['public.team_invite(uuid,text,text)', 'public.team_accept(text)', 'public.team_list(uuid)',
                           'public.team_remove(uuid,uuid,text)', 'public.team_role(uuid,uuid,text)', 'public.is_owner(uuid)'] loop
    execute 'revoke all on function ' || f || ' from public, anon';
    execute 'grant execute on function ' || f || ' to authenticated';
  end loop;
end $$;
