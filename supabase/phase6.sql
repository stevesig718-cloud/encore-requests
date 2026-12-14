-- Encore Phase 6: fans can follow an act (email list, text alerts). Run after phase2.sql. Safe to run again.
create table if not exists public.fans (
  id          bigint generated always as identity primary key,
  act_id      uuid not null references public.acts(id) on delete cascade,
  name        text not null default '' check (char_length(name) <= 60),
  email       text check (email is null or (email ~* '^[^@\s]+@[^@\s]+\.[^@\s]+$' and char_length(email) <= 120)),
  phone       text check (phone is null or phone ~ '^\+?[0-9]{10,15}$'),
  want_email  boolean not null default false,
  want_text   boolean not null default false,
  text_consent text,                       -- exact wording the fan agreed to, kept as proof of opt-in
  guest_token uuid,
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now()
);
create unique index if not exists fans_act_email on public.fans(act_id, lower(email)) where email is not null;
create unique index if not exists fans_act_phone on public.fans(act_id, phone) where phone is not null;
alter table public.fans enable row level security;
drop policy if exists fans_member_read on public.fans;
drop policy if exists fans_member_delete on public.fans;
create policy fans_member_read   on public.fans for select using (public.is_member(act_id) or public.is_admin());
create policy fans_member_delete on public.fans for delete using (public.is_member(act_id) or public.is_admin());
grant select, delete on public.fans to authenticated;

create or replace function public.follow_act(act_handle text, p_name text, p_email text, p_phone text,
  p_want_email boolean, p_want_text boolean, p_token uuid)
returns boolean language plpgsql security definer set search_path = public as $$
declare a acts; e text; ph text; consent text;
begin
  select * into a from acts where handle = lower(act_handle) and status = 'active';
  if not found then raise exception 'This band or DJ was not found.'; end if;
  e := nullif(lower(trim(coalesce(p_email,''))),'');
  ph := nullif(regexp_replace(coalesce(p_phone,''),'[^0-9+]','','g'),'');
  if ph is not null and ph !~ '^\+' then
    if length(ph) = 10 then ph := '+1' || ph; elsif length(ph) = 11 and left(ph,1) = '1' then ph := '+' || ph; end if;
  end if;
  if not coalesce(p_want_email,false) then e := null; end if;
  if not coalesce(p_want_text,false) then ph := null; end if;
  if e is null and ph is null then raise exception 'Add an email or a phone number to follow.'; end if;
  if e is not null and e !~* '^[^@\s]+@[^@\s]+\.[^@\s]+$' then raise exception 'Please check your email.'; end if;
  if ph is not null and ph !~ '^\+[0-9]{10,15}$' then raise exception 'Please check your phone number.'; end if;
  if p_token is not null and (select count(*) from fans where guest_token = p_token and created_at > now() - interval '1 hour') >= 5 then
    raise exception 'Thanks! You are already following.'; end if;
  consent := format('I agree to get texts from %s via Encore about upcoming shows. Msg & data rates may apply. Msg frequency varies. Reply STOP to opt out, HELP for help.', a.name);
  if e is not null then
    insert into fans(act_id, name, email, want_email, guest_token) values (a.id, left(trim(coalesce(p_name,'')),60), e, true, p_token)
    on conflict (act_id, lower(email)) where email is not null do update set want_email = true, updated_at = now();
  end if;
  if ph is not null then
    insert into fans(act_id, name, phone, want_text, text_consent, guest_token) values (a.id, left(trim(coalesce(p_name,'')),60), ph, true, consent, p_token)
    on conflict (act_id, phone) where phone is not null do update set want_text = true, text_consent = excluded.text_consent, updated_at = now();
  end if;
  return true;
end $$;
grant execute on function public.follow_act(text,text,text,text,boolean,boolean,uuid) to anon, authenticated;
