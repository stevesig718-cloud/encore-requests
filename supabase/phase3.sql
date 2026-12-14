-- Encore Live Phase 3: card tips with Stripe Connect. Run after phase2.sql. Safe to run again.
-- Rule (Steve): a card is only HELD when a guest sends a request. It is charged only when the act taps Played.
-- Skipped songs release the hold, so the guest is never charged for them.

alter table public.acts     add column if not exists card_ready boolean not null default false;   -- Stripe says the act can take cards
alter table public.requests add column if not exists stripe_pi   text;                             -- PaymentIntent id (on the act's Stripe account)
alter table public.requests add column if not exists card_status text not null default 'none';
do $$ begin
  alter table public.requests add constraint requests_card_status check (card_status in ('none','pending','held','charged','released','failed'));
exception when duplicate_object then null; end $$;

-- Only Encore's own server code (the Edge Functions, through the svc_ functions below) may change Stripe fields.
create or replace function public.trusted() returns boolean language sql stable as $$
  select coalesce(current_setting('encore.trusted', true), '') = 'on'
$$;

create or replace function public.protect_act_columns() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if not public.is_admin() and not public.trusted() then
    new.status := old.status;
    new.legacy_link := old.legacy_link;
    new.plan := old.plan;
    new.plan_renews_at := old.plan_renews_at;
    new.fee_percent := old.fee_percent;
    new.stripe_customer_id := old.stripe_customer_id;
    new.stripe_account_id := old.stripe_account_id;
    new.card_ready := old.card_ready;
    new.id := old.id;
    new.created_at := old.created_at;
  end if;
  if new.handle <> old.handle and exists (select 1 from reserved_handles where handle = new.handle) then
    raise exception 'That link name is reserved. Please pick another.';
  end if;
  return new;
end $$;

create or replace function public.protect_request_columns() returns trigger
language plpgsql as $$
begin
  new.act_id := old.act_id; new.song := old.song; new.artist := old.artist; new.guest_name := old.guest_name;
  new.message := old.message; new.tip := old.tip; new.pay_method := old.pay_method;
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

-- Server-only helpers (granted to service_role only)
create or replace function public.svc_set_stripe_account(p_act uuid, p_account text, p_ready boolean)
returns void language plpgsql security definer set search_path = public as $$
begin
  perform set_config('encore.trusted','on',true);
  update acts set stripe_account_id = coalesce(p_account, stripe_account_id), card_ready = coalesce(p_ready, card_ready) where id = p_act;
  perform set_config('encore.trusted','',true);
end $$;

create or replace function public.svc_set_card(p_request uuid, p_pi text, p_status text, p_paid boolean)
returns void language plpgsql security definer set search_path = public as $$
begin
  perform set_config('encore.trusted','on',true);
  update requests set stripe_pi = coalesce(p_pi, stripe_pi), card_status = coalesce(p_status, card_status), paid = coalesce(p_paid, paid) where id = p_request;
  perform set_config('encore.trusted','',true);
end $$;

revoke all on function public.svc_set_stripe_account(uuid,text,boolean) from public, anon, authenticated;
revoke all on function public.svc_set_card(uuid,text,text,boolean) from public, anon, authenticated;
grant execute on function public.svc_set_stripe_account(uuid,text,boolean) to service_role;
grant execute on function public.svc_set_card(uuid,text,text,boolean) to service_role;

-- Guests may choose 'card' only when the act is set up for cards. Card tips start at $3 (card fees eat small tips).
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
  if p_tip = 0 and a.tip_min > 0 then raise exception 'The minimum tip is $%.', a.tip_min; end if;
  if p_pay is null or p_pay not in ('none','venmo','cashapp','paypal','card') then p_pay := 'none'; end if;
  if p_pay = 'card' and not a.card_ready then raise exception 'Card payments are not set up for this act yet.'; end if;
  if p_pay = 'card' and p_tip < 3 then raise exception 'Card tips start at $3.'; end if;
  if trim(coalesce(p_song,'')) = '' then raise exception 'Please pick or type a song.'; end if;
  if p_tip = 0 then p_pay := 'none'; end if;
  insert into requests(act_id, song, artist, guest_name, message, tip, pay_method, guest_token, venue, card_status)
  values (a.id, left(trim(p_song),120), left(trim(coalesce(p_artist,'')),120), left(trim(coalesce(p_name,'')),60),
          left(trim(coalesce(p_message,'')),280), p_tip, p_pay, p_token, a.venue,
          case when p_pay = 'card' then 'pending' else 'none' end)
  returning id into new_id;
  return new_id;
end $$;

drop function if exists public.my_requests(uuid);
create function public.my_requests(p_token uuid)
returns table (id uuid, song text, artist text, tip numeric, pay_method text, status text, paid boolean, card_status text, created_at timestamptz, handle text)
language sql stable security definer set search_path = public as $$
  select r.id, r.song, r.artist, r.tip, r.pay_method, r.status, r.paid, r.card_status, r.created_at, a.handle
  from requests r join acts a on a.id = r.act_id
  where r.guest_token = p_token and r.created_at > now() - interval '12 hours'
  order by r.created_at desc limit 30
$$;
grant execute on function public.my_requests(uuid) to anon, authenticated;

-- Public page needs to know whether cards are on, and the act's Stripe account id (not secret) for Stripe.js.
create or replace view public.acts_public with (security_invoker = false) as
  select handle, name, kind, logo_url, about, city, booking_url, socials,
         tip_default, tip_min, tip_options, open_on, decades, styles, colors, pay_handles,
         is_open and (closes_at is null or closes_at > now()) as is_open,
         venue, legacy_link, email, phone,
         card_ready, case when card_ready then stripe_account_id end as stripe_account
  from public.acts where status = 'active';
grant select on public.acts_public to anon, authenticated;
