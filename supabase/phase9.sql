-- Phase 9: several request pages per account (for example solo acoustic, DJ and full band).
-- Each page is its own act (its own link, QR code, song list, colors, tips and queue).
-- An owner adds a page from the dashboard without a new invite code; everyone on the
-- current page's team gets the new page too. Pages that share an owner are "sibling" pages:
-- when a guest opens a page that is off while a sibling is live, they are sent to the live one,
-- so one printed QR code works whichever page is playing tonight.
-- Safe to run more than once.

-- Owner: add another page, copying profile, payment handles, look and (optionally) the song list.
create or replace function public.add_page(p_from uuid, p_name text, p_handle text, p_kind text default 'band', p_copy_songs boolean default false)
returns uuid language plpgsql security definer set search_path = public as $$
declare src acts; new_id uuid; n int;
begin
  if auth.uid() is null then raise exception 'Please sign in first.'; end if;
  if not (public.is_owner(p_from) or public.is_admin()) then raise exception 'Only the account owner can add pages.'; end if;
  select * into src from acts where id = p_from;
  if not found then raise exception 'Page not found.'; end if;
  select count(*) into n from act_members where user_id = auth.uid() and role = 'owner';
  if n >= 6 and not public.is_admin() then raise exception 'An account can have up to 6 pages. Contact Encore for more.'; end if;
  p_name := trim(coalesce(p_name, ''));
  if char_length(p_name) not between 1 and 60 then raise exception 'Please enter a page name (up to 60 letters).'; end if;
  p_handle := lower(trim(coalesce(p_handle, '')));
  if not public.handle_available(p_handle) then raise exception 'That link name is taken or not allowed. Please pick another.'; end if;
  if coalesce(p_kind, 'band') not in ('band','dj','solo','duo','other') then p_kind := 'band'; end if;
  insert into acts(handle, name, kind, logo_url, about, email, phone, city, booking_url, socials,
                   tip_default, tip_min, tip_options, open_on, decades, styles, colors, pay_handles, settings)
  values (p_handle, p_name, p_kind, src.logo_url, src.about, src.email, src.phone, src.city, src.booking_url, src.socials,
          src.tip_default, src.tip_min, src.tip_options, src.open_on, src.decades, src.styles, src.colors, src.pay_handles,
          coalesce(src.settings, '{}'::jsonb) - 'song_mode' || case when p_kind = 'dj' then '{"song_mode":"both"}'::jsonb else '{}'::jsonb end)
  returning id into new_id;
  -- Same team as the page it came from (owners stay owners, members stay members).
  insert into act_members(act_id, user_id, role)
    select new_id, user_id, role from act_members where act_id = p_from
  on conflict do nothing;
  insert into act_members(act_id, user_id, role) values (new_id, auth.uid(), 'owner')
  on conflict (act_id, user_id) do update set role = 'owner';
  if p_copy_songs then
    insert into songs(act_id, title, artist, decade, styles, hidden)
      select new_id, title, artist, decade, styles, hidden from songs where act_id = p_from;
  end if;
  return new_id;
end $$;

-- Guest page: if this page is off, the handle of a live sibling page (same owner), else null.
-- A page can opt out with settings.forward = false.
create or replace function public.live_page(p_handle text)
returns text language sql stable security definer set search_path = public as $$
  select s.handle
  from acts a
  join act_members ao on ao.act_id = a.id and ao.role = 'owner'
  join act_members so on so.user_id = ao.user_id and so.role = 'owner' and so.act_id <> a.id
  join acts s on s.id = so.act_id
  where a.handle = lower(p_handle) and a.status = 'active'
    and not (a.is_open and (a.closes_at is null or a.closes_at > now()))
    and coalesce((a.settings->>'forward')::boolean, true)
    and s.status = 'active' and s.is_open and (s.closes_at is null or s.closes_at > now())
  order by s.updated_at desc
  limit 1
$$;

revoke all on function public.add_page(uuid, text, text, text, boolean) from public, anon;
grant execute on function public.add_page(uuid, text, text, text, boolean) to authenticated;
grant execute on function public.live_page(text) to anon, authenticated;

select 'phase9 ok' as result;
