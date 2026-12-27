-- Phase 10: guest service fee on card tips (Stripe). Run after phase9.sql and before deploying card-hold. Safe to run again.
-- A guest who tips by card pays the tip plus this fee. Encore keeps the fee INSTEAD of a percentage of the tip.
-- Like the tip, the fee is only held, and is charged only when the act taps Played.
-- To change the fee, edit the number below and run just this one statement. Set it to 0 to go back to fee_percent.
create or replace function public.guest_fee() returns numeric language sql immutable as $$
  select 1.50::numeric
$$;
revoke all on function public.guest_fee() from public;
grant execute on function public.guest_fee() to anon, authenticated, service_role;

-- Each card request keeps the fee it was sent with, so a later change never alters what a guest agreed to.
alter table public.requests add column if not exists guest_fee numeric(6,2) not null default 0;

create or replace function public.stamp_guest_fee() returns trigger
language plpgsql set search_path = public as $$
begin
  new.guest_fee := case when new.pay_method = 'card' and new.tip > 0 then public.guest_fee() else 0 end;
  return new;
end $$;
drop trigger if exists requests_guest_fee on public.requests;
create trigger requests_guest_fee before insert on public.requests for each row execute function public.stamp_guest_fee();

-- Same as phase 3, plus guest_fee can't be edited after the request is sent.
create or replace function public.protect_request_columns() returns trigger
language plpgsql as $$
begin
  new.act_id := old.act_id; new.song := old.song; new.artist := old.artist; new.guest_name := old.guest_name;
  new.message := old.message; new.tip := old.tip; new.pay_method := old.pay_method; new.guest_fee := old.guest_fee;
  new.guest_token := old.guest_token; new.created_at := old.created_at;
  if not public.trusted() then
    new.stripe_pi := old.stripe_pi; new.card_status := old.card_status;
    -- a card tip is marked paid by Stripe, not by hand
    if old.pay_method = 'card' then new.paid := old.paid; end if;
    -- a charged card request can't be put back in the queue
    if old.card_status = 'charged' then new.status := old.status; end if;
  end if;
  return new;
end $$;

drop function if exists public.my_requests(uuid);
create function public.my_requests(p_token uuid)
returns table (id uuid, song text, artist text, tip numeric, pay_method text, status text, paid boolean, card_status text, created_at timestamptz, handle text, guest_fee numeric)
language sql stable security definer set search_path = public as $$
  select r.id, r.song, r.artist, r.tip, r.pay_method, r.status, r.paid, r.card_status, r.created_at, a.handle, r.guest_fee
  from requests r join acts a on a.id = r.act_id
  where r.guest_token = p_token and r.created_at > now() - interval '12 hours'
  order by r.created_at desc limit 30
$$;
grant execute on function public.my_requests(uuid) to anon, authenticated;

create or replace view public.acts_public with (security_invoker = false) as
  select handle, name, kind, logo_url, about, city, booking_url, socials,
         tip_default, tip_min, tip_options, open_on, decades, styles, colors, pay_handles,
         is_open and (closes_at is null or closes_at > now()) as is_open,
         venue, legacy_link, email, phone,
         card_ready, case when card_ready then stripe_account_id end as stripe_account,
         settings, public.guest_fee() as guest_fee
  from public.acts where status = 'active';
grant select on public.acts_public to anon, authenticated;

select 'phase10 ok' as result;
