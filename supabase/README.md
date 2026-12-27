# Encore Live back end (Supabase)

Self-serve dashboard for DJs and bands: `act.html` (sign in, profile, logo, defaults, tonight switch, link + QR).
Guest short links: `encorerequest.com/<name>` → Cloudflare redirect → `encoremix.com/r/?a=<name>`.

## One-time setup (Steve)
1. supabase.com → New project "Encore" (keep the database password yourself).
2. SQL Editor → paste `supabase/schema.sql` → Run.
3. Project Settings → API: copy the Project URL and the **anon public** key into `encore-config.js` (never the service_role key).
4. Authentication → URL Configuration: Site URL `https://encoremix.com`; Redirect URLs add `https://encoremix.com/act.html` and `https://stevesig718-cloud.github.io/encore-requests/act.html`.
5. Authentication → Providers: Email on (confirm email on). Google: needs a Google Cloud OAuth client (Web), redirect URI `https://<project>.supabase.co/auth/v1/callback`; paste its Client ID and Secret into Supabase.
6. Sign in once at act.html, then make yourself admin in SQL Editor:
   `insert into admins(user_id) select id from auth.users where email = 'YOUR EMAIL';`

## Invite a tester
SQL Editor: `insert into invites(note) values ('Name - acoustic duo') returning code;` and send them the code plus `https://encoremix.com/act.html`.
(An admin screen for this comes in Phase 4.)

## Booyah! bridge
Until Booyah! moves to the new request page, its short link forwards to the current page:
`update acts set legacy_link = '<current full Booyah request link>' where handle = 'booyah';`

## Data separation
Every table has row-level security. Members see and edit only their own act; guests read only the `acts_public` view; acts are created only by redeeming an invite (`claim_invite`). Logos live in the public `logos` bucket, one folder per act id, writable only by that act's members.

## Phase 2: song lists, requests, live queue

Run `supabase/phase2.sql` in the SQL editor once (safe to run again). It adds:

- `songs`: each act's request list (only its members can read or edit it directly; guests read it through `act_songs(handle)`).
- `requests`: guest requests. Guests can only add through `submit_request(...)`, which checks the act is open, the tip is $0 or $1 to $500 and meets the act's minimum, and limits 15 requests per phone per hour.
- `my_requests(token)`: a guest's own requests from the last 12 hours. The guest page checks it every 20 seconds and shows a Pay button only after the act taps Played. Skipped songs are never charged.
- Realtime on `requests`, so the act's Queue tab updates live.

## Phase 3: card tips with Stripe Connect

How it works (Steve's rule: charge only when played):
1. A guest picks **Card** and sends a request. `card-hold` creates a PaymentIntent with `capture_method=manual` **on the act's own Stripe account** (direct charge). The card is only *held*.
2. The act taps **Played**: `card-settle` captures the hold, so the guest is charged. Encore keeps the guest's service fee (`guest_fee()` in `phase10.sql`, $1.50) as the application fee. If that is set to 0, Encore takes `acts.fee_percent` of the tip instead. The act pays Stripe's card fee.
3. The act taps **Skip**: `card-settle` cancels the hold. The guest pays nothing.
4. Card tips start at $3 (smaller tips mostly go to card fees). Holds last up to 7 days, which is plenty for one night.

Setup (once):
1. Steve: create or sign in to Stripe for Our Local LLC, open **Connect**, choose **Platform**, stay in **test mode**.
2. Run `supabase/phase3.sql` in the SQL editor, and `supabase/phase10.sql` (guest service fee) before deploying the functions.
3. Supabase > Edge Functions > Secrets: add `STRIPE_SECRET_KEY` (Steve pastes `sk_test_...`; Claude never handles it). Optional `SITE_URL` (default https://encoremix.com).
4. Deploy the functions in `supabase/functions/` (`stripe-connect`, `card-hold`, `card-settle`; each imports `_shared/util.ts`). Turn **off** "Verify JWT" for `card-hold` only (guests aren't signed in; it checks the guest's token instead).
   With the CLI: `supabase functions deploy stripe-connect card-settle` and `supabase functions deploy card-hold --no-verify-jwt`.
5. Put the Stripe **publishable** key (`pk_test_...`) in `encore-config.js` as `stripePublishableKey`.
6. Each act: Dashboard > Defaults > **Set up card payments** (Stripe's own onboarding; Stripe bills the act for card fees, so Encore pays no per-account Connect fees). When Stripe says charges are enabled, the guest page offers Card.
## Phase 4: home page invite requests + admin screen

Run `supabase/phase4.sql`. It adds `invite_requests` (the home page form, through `request_invite`) and `admin_acts()` (the admin screen's list). Then make Steve an admin with the commented line at the end of the file. The admin screen is at `/admin.html`, and admins also see an "Encore admin" button on the dashboard's QR tab.

## Phase 5: membership levels (Stripe subscriptions)

One membership: $10 a month ("pro" in the code). It opens the act's own Venmo and Cash App links (Phase 11). "premium" is not sold.
1. Run `supabase/phase5.sql`.
2. In Stripe (test mode first): Products > add "Encore membership" at $10 a month. Turn on the customer portal (Settings > Billing > Customer portal).
3. Supabase Edge Function secrets: `STRIPE_PRICE_PRO` (the price id) and `STRIPE_WEBHOOK_SECRET`.
4. Deploy `billing` (JWT on) and `stripe-webhook` (JWT **off**). In Stripe > Developers > Webhooks, add `https://<project>.supabase.co/functions/v1/stripe-webhook` for `customer.subscription.created/updated/deleted`.
5. In `encore-config.js` set `plans: { pro: '$10/month' }`. Until then the dashboard says "coming soon".

## Phase 11: direct Venmo and Cash App links need the membership

`supabase/phase11.sql` adds the rule, switched **off**. Turn it on last, when no show is running:
1. Card tips work with live Stripe keys, and steps 1 to 5 above are done with live keys.
2. Give Booyah! and any free testers a membership: `select svc_set_plan(id, 'pro', null, null) from acts where handle = 'booyah';`
3. Tell acts that use Venmo or Cash App links, then run the `links_need_plan()` statement with `true`.

One membership covers every page with the same owner. PayPal links are not part of the rule.

## Phase 6: fans (email list and text alerts)

Run `supabase/phase6.sql`. Guests can follow an act from its request page (`follow_act`): email list and/or show texts. For texts, the exact consent wording is saved with each number. Acts see their fans on the Tonight tab and can download a CSV. Sending texts later goes through the texting provider chosen in the SMS thread (Twilio toll-free per act), and must honor STOP.

## Encore Plan (events and client planning, every act)

Run `supabase/plan.sql`, then deploy `plan-files` and `plan-pay` with `--no-verify-jwt`. Details, the page list and what is still on Google: `plan/CLOUD.md`.
