# Encore Live Pay: only charge for songs that get played

## How tips work today (before this change)

Encore never charges anyone itself. When a guest sends a request with a tip, the
request page immediately shows **"Pay $X with Venmo / Cash App / PayPal"**, which
opens that app so the guest pays the band **right away**, before the song is
played. The stage page's **Played** and **Skip** buttons only change the request's
status in the Sheet; they don't touch money. Venmo, Cash App and PayPal person-to-person
payments can't be put on hold, so a skipped song has already been paid and can
only be refunded by hand.

## How it works with Encore Live Pay

Nothing is charged until the DJ or band taps **✓ Played** on the stage page.

| Guest pays with | When they send the request | Played | Skipped, or never marked |
|---|---|---|---|
| **Card / Apple Pay / Google Pay** (Stripe) | Card is **held**, not charged (Stripe `capture_method=manual`) | Hold is **captured**: guest is charged | Hold is **released** (refunded if it was already captured). Unmarked holds are released automatically after `HOLD_HOURS` (default 6) |
| **Venmo / Cash App / PayPal** | **No pay button.** The page says "Nothing to pay now" and lists the song under **Your requests** | A **Pay $X with Venmo** button appears on the guest's phone | No button ever appears. Nothing to pay |

The guest's phone remembers their requests for 12 hours, so if they lock the
phone or reopen the page they still see **Your requests** and the Pay button.

Card holds last up to 7 days on Stripe, so a same-night show is well inside that window.

## What's in this change

- `live/apps-script/Pay.gs`: a **separate** Apps Script web app ("Encore Live Pay").
  The live request handler is **not touched**. It adds one new tab,
  **Live Payments**, to the Sheet (it never deletes or edits other tabs).
- `index.html`: Card option (only when cards are on), the hold link, pay-after-played,
  and the **Your requests** box. With no `payApi` set, the page behaves exactly like today.
- `stage.html`: Played / Skip / Back to queue also tell Encore Live Pay, which
  charges or releases the card hold.
- Turned on per act in its theme file (for example `themes/booyah.json`):
  `"payApi": "<the Encore Live Pay /exec URL>"` and, once Stripe is ready, `"cards": true`.
  Per-link override in the request link config: `py` (URL) and `cd` (cards on).

## Steve: turning it on (two stages)

### Stage 1, pay-after-played for Venmo / Cash App / PayPal (no Stripe needed)

1. Go to script.google.com > **New project**. Name it **Encore Live Pay**.
2. Replace the code with `live/apps-script/Pay.gs` from this PR and click Save.
3. **Project Settings** (gear) > **Script Properties** > add:
   - `SHEET_ID` = the id of "Encore Guest Requests and Sign-ups" (the long part of its URL between `/d/` and `/edit`)
   - `STAGE_KEY` = the same private code that's after `#k=` in your stage.html link
   - `SITE_URL` = `https://stevesig718-cloud.github.io/encore-requests/`
4. **Deploy > New deployment > Web app**: Execute as **Me**, Who has access **Anyone**. Approve access. Copy the `/exec` URL.
5. Send Claude the `/exec` URL. Claude opens a small PR putting it into `themes/booyah.json` as `payApi`.
6. Test: send a request with a Venmo tip, see "Nothing to pay now", tap ✓ Played on the stage page, and the Pay button appears within about 20 seconds.

### Stage 2, card holds with Stripe (after the business setup below)

1. In Stripe (test mode first), copy the **secret key** (`sk_test_...`). Paste it yourself into Script Properties as `STRIPE_SECRET_KEY`. Never paste keys into chat.
2. In the editor, pick **setupSweep** and click **Run** once (releases never-played holds every hour).
3. Claude sets `"cards": true` in the theme via PR. Test with Stripe test card 4242 4242 4242 4242: request shows "on hold", Played charges it, Skip releases it. Check both in the Stripe dashboard (Payments).
4. To go live: replace the key with `sk_live_...` and add `STRIPE_LIVE` = `yes`.

## Business setup bookmark (do when Stripe goes live)

Steve has the pieces; this is the order to use them when it's time:

- **Business**: Our Local LLC, with its **EIN**. Open Stripe as a company (LLC), not an individual, using the EIN.
- **Domain**: ourlocalmedia.com. Use it for the Stripe business website, a support email (for example support@ourlocalmedia.com), and later the privacy and SMS terms pages (the same EIN and domain email are needed for toll-free texting; see the SMS research).
- **Bank account**: the LLC's business checking for Stripe payouts.
- **Statement descriptor**: short name guests will see on their card statement (for example `OURLOCAL ENCORE` or the act's name).
- **Public pages Stripe asks for**: refund policy ("you're only charged for songs that are played; skipped songs are released"), contact info, privacy policy. Claude can draft these as a PR.
- **Selling to other DJs and bands later**: each act should get paid directly. Plan on Stripe Connect (each DJ or band connects their own Stripe account) instead of all money flowing through Our Local. Not needed for Booyah! alone.
