# Encore Plan on encoremix.com (Supabase)

Encore Plan (events, client planner, planning forms, timelines, music lists, messages,
shared files, guest request links, contracts with e-signature, deposits and balances,
Instant Quote leads, surveys) now runs on the same Supabase back end as Encore Live, so
**every DJ or band with an Encore account gets their own Plan**, and their clients and
data are kept apart by row-level security.

| Who | Where | Sign-in |
| --- | --- | --- |
| The act (DJ / band) | `encoremix.com/plan/events.html` (event list, new events, client links), `plan/business.html` (money, contracts, leads, surveys), `plan-admin.html`, print packets | Their Encore account (same as the dashboard `act.html`). No admin key any more. |
| The client (couple, party host, company) | The private link the act sends: `plan/event.html?event=KEY`, `plan.html?k=KEY`, `plan/contract.html`, `plan/pay.html`, `plan/survey.html` | None. The 32-character private key in the link is their access, as before. |
| Vendors | `plan/timeline.html?v=VIEWKEY` | None. Read-only timeline, no contact details. |
| Guests at the event | `encoremix.com/r/?a=<act>&e=<guestId>` (made automatically for each event) | None. |
| Anyone (website) | `plan/quote.html?act=<act>` Instant Quote + availability | None. Only yes/no availability leaves the server. |

## How it works

`plan/config.js` sets `API: 'cloud'`. Every page still sends the same JSON it always did
(`{a: 'save', k: KEY, ...}`); `plan/cloud.js` sends it to Supabase instead of Google:

- most actions: the `plan_api(body)` database function in `supabase/plan.sql`
- `file.*`: the `plan-files` Edge Function (files in the private Storage bucket `plan-files`)
- `pay.*`: the `plan-pay` Edge Function (Stripe Checkout on the act's own connected Stripe account)
- `admin.*` calls carry the act's sign-in token; the database checks the user is a member of the act that owns the event.

The old Google Apps Script back end (`plan/apps-script/`) is untouched and still works if
`config.js` is pointed back at its `/exec` URL. Nothing in Google is changed or deleted.

## Setup (once)

1. Supabase > SQL Editor: run `supabase/plan.sql` (after schema.sql and phase2-5.sql). Safe to run again.
2. Deploy the two Edge Functions with **Verify JWT off** (clients are not signed in; each function checks the event key or the act's token itself):
   `supabase functions deploy plan-files --no-verify-jwt` and `supabase functions deploy plan-pay --no-verify-jwt`.
3. Online card payments need nothing new: they use the act's Stripe Connect account from the dashboard ("Set up card payments") and the same `STRIPE_SECRET_KEY` secret as card tips. Optional secret `PLAN_FEE_PERCENT` (default 0) = Encore's cut of deposits and balances.
4. `encore-config.js` `planOn: true` shows "Events and planning" on every act's dashboard. While it is false, only Encore admins (Steve) see the link, so testers don't see Plan until release.

## Per-act settings

Each act edits them on `plan/settings.html` (Settings button on Events). `plan_settings` holds one row per act,
with defaults until saved:
- business name, contract signer, standard package and deposit %
- time zone (default America/New_York)
- events per day for the availability checker (default 1)
- planning lock (default 0 days, meaning no lockout)
- alert email
- "Email my clients automatically" (`emails_on`)
- survey timing
- review links (`reviews`)
- Instant Quote prices (`pricing`)

Read/write with `admin.settings` / `admin.settings.save`. Contracts, the quote page (public `pricing` action)
and surveys use them. An act without prices gets a quote page that only checks the date and sends the request.

## Emails (Resend)

Mail goes from `plan@encoremix.com` through a free Resend account (domain encoremix.com, DNS in Cloudflare).

1. Run `supabase/plan-mail.sql` (it adds `svc_plan_mail_due`, `svc_plan_mail_claim` and `svc_plan_mail_done`).
2. Deploy `supabase/functions/plan-mail` with **Verify JWT OFF**. It is self-contained and can be pasted into the dashboard editor.
3. Add the Edge Function secret `RESEND_API_KEY`. Steve creates it in Resend; it never goes in the repo.
4. Run `supabase/plan-mail-cron.sql`, which calls the function every 15 minutes (pg_cron + pg_net).

**What gets sent.** Each email is claimed in `plan_email_log` first, so it goes out at most once.
- **Client emails**, only when the act turned them on:
  - welcome with planning links (events created in the last 3 days)
  - reminders 45 days out (form), 30 days (music), 14 days (timeline) and 7 days (anything still open)
  - thank-you with the survey and review links, sent survey-days after the event
- **Alerts to the act**, always:
  - a client message
  - a section marked complete
  - a survey filled in
  - a new Instant Quote request

Client emails come from the act's business name, and replies go to its alert email. The function sends
at most 60 per run (the Resend free plan allows 100 a day).

## Not moved yet

- **Balance-due reminders** for card payments wait until Stripe is connected.
- **Old Google data**: the "Plan Events" tab holds test events only; nothing needs to be copied.
