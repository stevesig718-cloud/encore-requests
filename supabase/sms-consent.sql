-- Encore: updated text-message consent wording (SMS thread, Dec 27 2026). Run after phase6.sql. Safe to run again.
-- Only the stored consent sentence changes, so it matches what the guest page now shows (r/index.html #fConsent).
-- Fans who signed up before this keep their original consent text on their row.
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
  consent := format('I agree to get recurring automated texts from %s via Encore about upcoming shows. Msg frequency varies. Msg & data rates may apply. Reply HELP for help, STOP to cancel. Consent is not required to request a song. SMS Terms: encoremix.com/terms.html#sms Privacy: encoremix.com/privacy.html#sms', a.name);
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
