-- Run the plan-mail Edge Function every 15 minutes (run in the Supabase SQL editor once,
-- after plan-mail.sql and after the plan-mail function is deployed). Safe to run again.
-- The function needs no key from here: it only sends emails that are due, each once.
create extension if not exists pg_cron;
create extension if not exists pg_net with schema extensions;

select cron.unschedule(jobid) from cron.job where jobname = 'encore-plan-mail';
select cron.schedule('encore-plan-mail', '*/15 * * * *', $job$
  select net.http_post(
    url := 'https://hfixcmggttghuusfhmwq.supabase.co/functions/v1/plan-mail',
    headers := '{"Content-Type": "application/json"}'::jsonb,
    body := '{}'::jsonb)
$job$);
