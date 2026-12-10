# Encore Plan, Phase 2: contracts, payments, Instant Quote, surveys

Replaces DJ Intelligence's contracts, online payments, Instant Quote /
availability checker and post-event surveys. All new pages; nothing on the live
request page changes. Every page has a demo mode (`?demo=1`, or automatically
while `API` in `plan/config.js` is empty), so you can click through it all now.

| Page | Who | What |
| --- | --- | --- |
| `plan/business.html` | Steve | Money (booked, collected, still owed per event), set price / deposit / due dates, preview and send the agreement, countersign, record cash/check/Venmo payments, void mistakes. Tabs for quote requests (leads) and surveys. Same admin key as `events.html`. |
| `plan/contract.html?event=ID` | Client | Reads the agreement, ticks the e-sign consent, types their name, draws a signature. Printable / save as PDF once signed. |
| `plan/pay.html?event=ID` | Client | Total, paid, balance, history; pay the deposit, the balance or another amount through Stripe Checkout (card, and bank/ACH if you turn it on in Stripe). |
| `plan/quote.html` | Website visitors | Instant Quote: pick a date (live "Open!" / "Booked" check), event type, hours, add-ons, see an estimate, send a request. Embed it on your website with the iframe snippet at the top of the file. |
| `plan/survey.html?event=ID` | Client | Star rating plus a few questions after the event, then your review links. |

Editable templates (plain JSON, in `plan/templates/`):

- `contract.json`: the agreement wording. **It is a starting draft; have your
  attorney read it before you send a real one.** It assumes North Carolina law.
- `pricing.json`: Instant Quote prices. **These are SAMPLE prices; put in your
  real ones before you put the quote on your site.**
- `survey.json`: survey questions and your review links (replace the
  `REPLACE-ME` links; until then no review links show).

## How each piece works

**Agreements.** On the business page you set the package, price, deposit and
due dates, press *Preview & send*, and the page fills in `contract.json`. The
exact text is then frozen in the Sheet with a SHA-256 fingerprint. The client
signs that exact text (if it changed, signing is refused). Stored with each
signature: typed name, drawn signature, time, browser, and the e-sign consent.
After they sign you get an email; countersign on the business page and the
client is emailed a link to the signed copy. A signed agreement cannot be
changed or re-sent.

**Payments (Stripe).** The client presses Pay, the back end asks Stripe for a
Checkout page for exactly that amount (never more than the balance), and the
client pays on Stripe's page. When they come back, and every hour, the back end
asks Stripe whether it was paid. No webhook is needed (Apps Script cannot read
Stripe's signature header, so asking Stripe directly is the safer way). Stripe
only ever sees a one-way reference, not the private event link. If an agreement
was sent, the client has to sign before they can pay. Refunds: do them in the
Stripe dashboard, then *Void* the payment on the business page with a note.

**Instant Quote.** Availability only ever answers yes or no; it never says who
is booked or where. A date is taken when `MAX_EVENTS_PER_DAY` (default 1)
non-cancelled events are on it in `Plan Events`, plus any events on the optional
`AVAIL_CALENDAR_ID` calendar that day. Requests land in the `Plan Leads` tab and
email you. *Create event* on a lead makes the event and copies the estimate in
as the price.

**Surveys.** Emailed `SURVEY_DAYS_AFTER` (default 2) days after the event.
Review links show to everyone after they submit, whatever their rating:
showing them only to happy clients ("review gating") breaks Google's rules and
the FTC's.

**Balance reminder.** Emailed `BALANCE_REMIND_DAYS` (default 7) days before the
balance due date while anything is owed, with the payment link.

## Install (about 15 minutes, Steve, after the Plan back end from README.md)

1. In the **Encore Plan** Apps Script project: File > New > Script, name it
   `Business`, paste `plan/apps-script/Business.gs`. Also re-paste
   `plan/apps-script/Code.gs` (one line changed so it hands the new actions to
   Business.gs).
2. Run `setupBusiness` once. It adds four tabs (`Plan Contracts`, `Plan
   Payments`, `Plan Leads`, `Plan Surveys`) and changes nothing else.
3. Stripe, test mode first:
   - Create a Stripe account (or sign in), stay in **Test mode**, Developers >
     API keys, copy the **Secret key** (`sk_test_...`).
   - Script properties: `STRIPE_SECRET_KEY` = that key.
   - Try a payment on a test event with card `4242 4242 4242 4242`, any future
     date, any CVC.
   - Going live later: put the live key (`sk_live_...`) in `STRIPE_SECRET_KEY`
     **and** set `STRIPE_LIVE` = `yes`. A live key without that switch is
     ignored, so real money can't move by accident.
   - Optional: in Stripe, Settings > Payment methods, turn on ACH Direct Debit
     for lower fees on big deposits.
4. Optional properties: `MAX_EVENTS_PER_DAY`, `AVAIL_CALENDAR_ID`,
   `SURVEY_DAYS_AFTER`, `BALANCE_REMIND_DAYS`. Emails use the same
   `NOTIFY_EMAIL`, `PLAN_URL`, `FROM_NAME` and `EMAILS_ON` (dry run until `yes`).
5. Deploy > Manage deployments > edit > New version (same `/exec` URL).
6. Run `installBusinessTriggers` once (hourly Stripe check, daily survey and
   balance emails).
7. Optional, in `plan/config.js`: add `DJ_NAME: 'Your name'` and
   `BUSINESS: 'Booyah!'` so agreements fill in your name.

## Back-end actions (Business.gs)

Public: `avail {date}`, `quote.request {lead}`.
Client (needs the event key `k`): `money`, `contract`, `contract.sign {hash,
name, sig, consent, agent}`, `pay.start {amount, kind}`, `pay.confirm
{session}`, `survey`, `survey.save {rating, answers, name}`.
Admin (needs `admin`): `admin.money.list`, `admin.money`, `admin.terms`,
`admin.contract.send`, `admin.contract.countersign`, `admin.payment.add`,
`admin.payment.void`, `admin.leads`, `admin.lead.update`, `admin.surveys`.
All money is in cents. `plan/business-demo.js` mirrors every action for demo
mode.
