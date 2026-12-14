-- Encore Phase 5: membership levels (Stripe subscriptions). Run after phase3.sql. Safe to run again.
-- Levels and Encore's card-tip fee for each (proposed; Steve sets final prices in Stripe):
--   free 5%   pro 2%   premium 0%

create or replace function public.plan_fee(p text) returns numeric language sql immutable as $$
  select case p when 'premium' then 0 when 'pro' then 2 else 5 end::numeric
$$;

create or replace function public.svc_set_plan(p_act uuid, p_plan text, p_renews timestamptz, p_customer text)
returns void language plpgsql security definer set search_path = public as $$
begin
  if p_plan not in ('free','pro','premium') then raise exception 'bad plan'; end if;
  perform set_config('encore.trusted','on',true);
  update acts set plan = p_plan, plan_renews_at = p_renews, fee_percent = public.plan_fee(p_plan),
                  stripe_customer_id = coalesce(p_customer, stripe_customer_id)
  where id = p_act;
  perform set_config('encore.trusted','',true);
end $$;
revoke all on function public.svc_set_plan(uuid,text,timestamptz,text) from public, anon, authenticated;
grant execute on function public.svc_set_plan(uuid,text,timestamptz,text) to service_role;
