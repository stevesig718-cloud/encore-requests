-- Phase 7: per-act settings the act controls (song choice).
-- settings = {song_mode: list | any | both}
-- Payment on/off lives in pay_handles.off (e.g. ["venmo"]), no change needed.
alter table public.acts add column if not exists settings jsonb not null default '{}'::jsonb;

create or replace view public.acts_public with (security_invoker = false) as
  select handle, name, kind, logo_url, about, city, booking_url, socials,
         tip_default, tip_min, tip_options, open_on, decades, styles, colors, pay_handles,
         is_open and (closes_at is null or closes_at > now()) as is_open,
         venue, legacy_link, email, phone,
         card_ready, case when card_ready then stripe_account_id end as stripe_account,
         settings
  from public.acts where status = 'active';
grant select on public.acts_public to anon, authenticated;
