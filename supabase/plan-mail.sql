-- Encore Plan emails (run in the Supabase SQL editor AFTER plan.sql; safe to run again).
--
-- The plan-mail Edge Function asks svc_plan_mail_due() which emails are due right now,
-- claims each one in plan_email_log (so it is never sent twice), sends it with Resend,
-- and records the result. plan-mail-cron.sql runs it every 15 minutes.
--
-- Client emails (welcome, reminders, thank-you) go out only for acts that switched on
-- "Email my clients automatically" on plan/settings.html (plan_settings.emails_on).
-- Alerts to the act itself (client message, section finished, survey in, new quote
-- request) always go to its alert email: plan_settings.notify_email, else the act's
-- contact email, else the owner's sign-in email.

-- Alerts that belong to an act but no event (new quote requests) are also sent once.
create unique index if not exists plan_email_once_act on public.plan_email_log(act_id, kind) where event_id is null;

create or replace function public.svc_plan_mail_due() returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare
  out jsonb := '[]'::jsonb;
  ai record; ev record; m record;
  today date; dl int; open text[]; base jsonb;
  ok_mail constant text := '^[^@\s]+@[^@\s]+\.[^@\s]+$';
begin
  for ai in
    select a.id, a.handle, a.name, coalesce(nullif(s.business_name, ''), a.name) as business, coalesce(s.signer_name, '') as signer,
      coalesce(a.phone, '') as phone, coalesce(a.email, '') as act_email, coalesce(s.timezone, 'America/New_York') as tz,
      coalesce(s.emails_on, false) as emails_on, coalesce(s.survey_days_after, 2) as survey_days, coalesce(s.reviews, '[]'::jsonb) as reviews,
      coalesce(nullif(s.notify_email, ''), nullif(a.email, ''),
        (select u.email from act_members am join auth.users u on u.id = am.user_id where am.act_id = a.id
          order by (am.role = 'owner') desc, am.added_at limit 1), '') as alert_to
    from acts a left join plan_settings s on s.act_id = a.id
    where a.status = 'active'
  loop
    today := (now() at time zone ai.tz)::date;
    base := jsonb_build_object('act', ai.id, 'handle', ai.handle, 'business', ai.business, 'signer', ai.signer,
      'phone', ai.phone, 'replyTo', case when ai.alert_to ~ ok_mail then ai.alert_to else '' end, 'reviews', ai.reviews);

    -- ===== per event =====
    for ev in
      select e.* from plan_events e
      where e.act_id = ai.id and e.date >= today - 10 and lower(e.status) not in ('cancelled', 'canceled', 'prospect')
    loop
      dl := ev.date - today;
      select coalesce(array_agg(x order by x), '{}') into open from unnest(array['form', 'music', 'timeline']) x
        where not exists (select 1 from plan_sections ps where ps.event_id = ev.id and ps.section = x and ps.complete);
      base := base || jsonb_build_object('event', ev.id, 'key', ev.key, 'couple', ev.couple, 'type', ev.type, 'date', public.plan_ymd(ev.date),
        'venue', ev.venue, 'start', ev.start_time, 'daysLeft', dl, 'open', to_jsonb(open));

      -- client emails
      if ai.emails_on and ev.email ~ ok_mail then
        declare kinds text[] := '{}'; k text;
        begin
          if dl >= 0 and ev.created_at > now() - interval '3 days' then kinds := kinds || 'welcome'::text; end if;
          if ev.created_at < now() - interval '1 day' then
            if dl between 43 and 45 and 'form' = any(open) then kinds := kinds || 'form-due'::text; end if;
            if dl between 28 and 30 and 'music' = any(open) then kinds := kinds || 'music-final'::text; end if;
            if dl between 12 and 14 then kinds := kinds || 'timeline-confirm'::text; end if;
            if dl between 5 and 7 and cardinality(open) > 0 then kinds := kinds || 'final-week'::text; end if;
          end if;
          if -dl between ai.survey_days and ai.survey_days + 3 and not exists (select 1 from plan_surveys sv where sv.event_id = ev.id) then
            kinds := kinds || 'thank-you'::text;
          end if;
          foreach k in array kinds loop
            if not exists (select 1 from plan_email_log l where l.event_id = ev.id and l.kind = k) then
              out := out || jsonb_build_array(base || jsonb_build_object('kind', k, 'to', ev.email));
            end if;
          end loop;
        end;
      end if;

      -- alerts to the act
      if ai.alert_to ~ ok_mail then
        for m in select id, text, at from plan_messages
                 where event_id = ev.id and sender = 'client' and not read and at > now() - interval '2 days' loop
          if not exists (select 1 from plan_email_log l where l.event_id = ev.id and l.kind = 'msg:' || m.id) then
            out := out || jsonb_build_array(base || jsonb_build_object('kind', 'msg:' || m.id, 'to', ai.alert_to, 'text', m.text));
          end if;
        end loop;
        for m in select section from plan_sections
                 where event_id = ev.id and complete and completed_at > now() - interval '2 days' loop
          if not exists (select 1 from plan_email_log l where l.event_id = ev.id and l.kind = 'done:' || m.section) then
            out := out || jsonb_build_array(base || jsonb_build_object('kind', 'done:' || m.section, 'to', ai.alert_to, 'section', m.section));
          end if;
        end loop;
        for m in select rating, name from plan_surveys where event_id = ev.id and at > now() - interval '2 days' loop
          if not exists (select 1 from plan_email_log l where l.event_id = ev.id and l.kind = 'survey-in') then
            out := out || jsonb_build_array(base || jsonb_build_object('kind', 'survey-in', 'to', ai.alert_to, 'rating', m.rating));
          end if;
        end loop;
      end if;
    end loop;

    -- ===== new quote requests (no event yet) =====
    if ai.alert_to ~ ok_mail then
      for m in select l.* from plan_leads l where l.act_id = ai.id and l.created_at > now() - interval '2 days' loop
        if not exists (select 1 from plan_email_log g where g.act_id = ai.id and g.event_id is null and g.kind = 'lead:' || m.id) then
          out := out || jsonb_build_array(jsonb_build_object('act', ai.id, 'handle', ai.handle, 'business', ai.business,
            'kind', 'lead:' || m.id, 'to', ai.alert_to, 'lead', jsonb_build_object('name', m.name, 'email', m.email, 'phone', m.phone,
            'date', public.plan_ymd(m.date), 'type', m.type, 'venue', m.venue, 'guests', m.guests, 'estimate', m.estimate,
            'available', m.available, 'message', m.message)));
        end if;
      end loop;
    end if;
  end loop;
  return out;
end $$;

-- Claim an email before sending it. Returns the log id, or null if it was already claimed (never send twice).
create or replace function public.svc_plan_mail_claim(p_act uuid, p_event uuid, p_kind text, p_to text) returns bigint
language plpgsql security definer set search_path = public as $$
declare v bigint;
begin
  insert into plan_email_log(act_id, event_id, kind, sent_to, result) values (p_act, p_event, left(p_kind, 60), left(p_to, 200), 'sending')
  on conflict do nothing returning id into v;
  return v;
end $$;

create or replace function public.svc_plan_mail_done(p_id bigint, p_result text) returns void
language sql security definer set search_path = public as $$
  update plan_email_log set result = left(p_result, 300), at = now() where id = p_id
$$;

do $$ declare f text; begin
  foreach f in array array['public.svc_plan_mail_due()', 'public.svc_plan_mail_claim(uuid,uuid,text,text)', 'public.svc_plan_mail_done(bigint,text)'] loop
    execute 'revoke all on function ' || f || ' from public, anon, authenticated';
    execute 'grant execute on function ' || f || ' to service_role';
  end loop;
end $$;
