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

`plan_settings` (one row per act, defaults used until saved): time zone (default America/New_York),
events per day for the availability checker (1), no planning lockout by default (0 days),
survey and balance reminder timing, notify email, review link, emails on/off.
Read/write with `admin.settings` / `admin.settings.save`.

## Not moved yet

- **Emails** (welcome, reminders, "client finished", new message, balance due, survey). On Google these are
  still dry-run only. Next step: a scheduled Edge Function with an email service (for example Resend) using
  `plan_email_log` so nothing is sent twice. Until then the act sends the links by hand.
- **Old Google data**: the "Plan Events" tab holds test events only; nothing needs to be copied.
