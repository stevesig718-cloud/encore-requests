-- Phase 11: $10 a month membership opens an act's own (direct) Venmo and Cash App links. Run after phase10.sql. Safe to run again,
-- but note that running the whole file puts the switch below back to false.
-- Card tips need no membership. PayPal links are not part of this rule.

-- THE SWITCH. false = Venmo and Cash App links stay free for every act.
-- Change to true (and run just this one statement) only when card tips are live and the membership can be bought,
-- so no act loses its only way to get tipped.
create or replace function public.links_need_plan() returns boolean language sql immutable as $$
  select false
$$;

-- The act whose membership covers p_act: itself, or another page of the same owner (one membership covers all of an account's pages).
create or replace function public.plan_source(p_act uuid) returns uuid
language sql stable security definer set search_path = public as $$
  select s.id from acts s
  where s.plan in ('pro','premium')
    and (s.id = p_act or exists (
      select 1 from act_members x join act_members y on y.user_id = x.user_id and y.role = 'owner'
      where x.act_id = p_act and x.role = 'owner' and y.act_id = s.id))
  order by (s.id = p_act) desc limit 1
$$;
revoke all on function public.plan_source(uuid) from public, anon, authenticated;
grant execute on function public.plan_source(uuid) to service_role;

create or replace function public.direct_links_on(p_act uuid) returns boolean
language sql stable security definer set search_path = public as $$
  select not public.links_need_plan() or public.plan_source(p_act) is not null
$$;
revoke all on function public.direct_links_on(uuid) from public;
grant execute on function public.direct_links_on(uuid) to anon, authenticated, service_role;

-- Dashboard: is the membership needed, and does this page have it (and through which page)?
create or replace function public.links_status(p_act uuid) returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare src uuid;
begin
  if not (public.is_admin() or exists (select 1 from act_members where act_id = p_act and user_id = auth.uid())) then
    raise exception 'Not your page.'; end if;
  src := public.plan_source(p_act);
  return jsonb_build_object('needed', public.links_need_plan(), 'covered', src is not null,
    'via', (select name from acts where id = src and id <> p_act));
end $$;
revoke all on function public.links_status(uuid) from public, anon;
grant execute on function public.links_status(uuid) to authenticated;

-- Guests only ever receive the links an act may use, and the server refuses the rest.
create or replace view public.acts_public with (security_invoker = false) as
  select handle, name, kind, logo_url, about, city, booking_url, socials,
         tip_default, tip_min, tip_options, open_on, decades, styles, colors,
         case when public.direct_links_on(id) then pay_handles else pay_handles - 'venmo' - 'cashapp' end as pay_handles,
         is_open and (closes_at is null or closes_at > now()) as is_open,
         venue, legacy_link, email, phone,
         card_ready, case when card_ready then stripe_account_id end as stripe_account,
         settings, public.guest_fee() as guest_fee
  from public.acts where status = 'active';
grant select on public.acts_public to anon, authenticated;

create or replace function public.check_direct_link() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if new.tip > 0 and new.pay_method in ('venmo','cashapp') and not public.direct_links_on(new.act_id) then
    raise exception 'That way to pay is not available right now. Please reload the page and pick another.';
  end if;
  return new;
end $$;
drop trigger if exists requests_direct_link on public.requests;
create trigger requests_direct_link before insert on public.requests for each row execute function public.check_direct_link();

select 'phase11 ok' as result;
