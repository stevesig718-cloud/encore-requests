# Encore Plan

Client planning pages that replace DJ Intelligence's Event Portal: a private
page per event with a countdown and to-do list, the wedding planning form, the
reception timeline and the couple's music lists.

| File | What it is |
| --- | --- |
| `plan.html?k=KEY` | The couple's private planner (Overview, Planning form, Timeline, Music) |
| `plan.html?demo=1` | Try it without a back end; answers are kept only in your browser |
| `plan-admin.html` | Steve's page: create events, copy each couple's link, see progress. A guest request link is made for each new event automatically. |
| `plan-print.html?k=KEY` | Printable event packet (cover sheet, timeline, form answers, music, guest QR). Open it from the admin page. |
| `plan/timeline.html?event=KEY` | The couple's timeline on its own page (also the Timeline tab in `plan.html`). Add `&view=1` for the printable version. |
| `plan/timeline.html?v=VIEWKEY` | View-only timeline for the photographer, planner or venue. The couple copies this link from their Timeline tab; it has no edit access and no contact details. |
| `plan/templates/*.json` | The planning form, default timeline and music lists. Edit these to change the questions. |
| `plan/apps-script/Code.gs` | The back end, a separate Google Apps Script web app |

## Privacy

This repo is public, so it holds no client data. Events and answers live only in
two new tabs of the Encore Sheet, `Plan Events` and `Plan Data`. Each event's
link carries a 32-character random key; the admin page needs a separate
`ADMIN_KEY` that only Steve has.

## Install the back end (about 10 minutes, Steve)

The Plan script is a new, separate Apps Script project, so installing it does not
change the live song request script.

1. Go to script.google.com, click **New project**, name it `Encore Plan`, and
   paste in `plan/apps-script/Code.gs`.
2. **Project Settings > Script properties**, add:
   - `SHEET_ID`: the long ID in the URL of the "Encore Guest Requests and
     Sign-ups" Sheet (between `/d/` and `/edit`)
   - `ADMIN_KEY`: a long random secret (at least 16 characters). Keep it in your
     password manager.
3. Pick `setup` in the function menu and click **Run**. Approve access. This adds
   the two new tabs and changes nothing else in the Sheet.
4. **Deploy > New deployment > Web app**. Execute as: Me. Who has access: Anyone.
   Copy the `/exec` URL.
5. Paste that URL into `const API=''` near the top of the script in
   `plan.html`, `plan-admin.html` and `plan-print.html` (or send it to Claude to do in a PR).

## Lockout

By default (`lockoutDays` 0) couples can make changes right up to the day of
the event, the way Steve runs DJ Intelligence. Set `lockoutDays` on an event to
lock it that many days before; after that the couple can still see everything
but not change it.

## Emails (optional)

Add these script properties, then run `installDailyTrigger` once:

- `PLAN_URL`: `https://stevesig718-cloud.github.io/encore-requests/`
- `NOTIFY_EMAIL`: where Steve gets "couple finished their form" notices
- `REVIEW_LINK`: review link for the thank-you email (optional)
- `FROM_NAME`: sender name, default `Booyah!`
- `EMAILS_ON`: set to `yes` to really send. Until then every email is only
  written to the `Plan Email Log` tab as "dry run", so you can check what
  would go out first.

Every morning around 9 it sends, from the Google account that owns the script:
a welcome with the private link to each Booked event, reminders 45, 14 and 3
days before the lockout while anything is unfinished, and a thank-you the day
after. Each email goes once per event (tracked in the log tab).

## Messages

The couple's Overview has a **Message us** box. What they send lands in the
`Plan Messages` tab, and the admin page shows a **Messages** button on each event
(with an "N new" badge for unread ones). Your reply appears in their planner.
When emails are on, you get a heads-up at `NOTIFY_EMAIL` for each new message and
the couple gets one (with their planner link) for each reply; until then those
are logged as "dry run" like every other email. A new tab is made the first time
someone sends a message, or run `setup` again after updating Code.gs.

Finishing a section already emails `NOTIFY_EMAIL` ("Sam & Pat finished their
timeline", plus what is still open).

## Shared files

The couple's Overview has a **Shared files** card, and the admin page's
**Messages & files** panel lists the same files with a **Share a file** button.
Files (PDF, photos, Word, Excel, text, audio; up to 10 MB, 40 per event) are saved
in your Google Drive in a private folder **Encore Plan Files**, one sub-folder per
event, and listed in the `Plan Files` tab. Nothing is shared publicly: downloads
go through the script, which only hands out files listed for that event's private
key. Nothing ever deletes a file. Because this uses Drive, Google asks you to
approve Drive access the next time you run `setup` after updating Code.gs.

## Most requested at our shows

The Music tab's idea box starts with **Most requested at our shows**: songs
requested at least twice through the live guest request page, most requested
first (top 60). The Plan script reads the live requests tab in the same Sheet
and sends the planner only song titles, artists and counts, never guest names,
messages or tips. It finds the tab by its headers (a Song or Title column and an
Artist column); if it picks the wrong one, set script property `REQUESTS_TAB` to
the tab's name. Results are cached for 6 hours. The live request handler itself
is not touched.

## Event types

`plan/templates/forms.json` lists every event type Encore Plan offers. Each one
picks its own planning form, timeline, music lists and song idea lists:

| Type | Form | Music lists |
|---|---|---|
| Wedding | wedding | must, maybe, do not play, ceremony, cocktail, dinner |
| Corporate event | corporate | must, maybe, do not play, walk-up, cocktail, dinner |
| Holiday party (incl. New Year's Eve, Halloween) | holiday | must, maybe, do not play, cocktail, dinner |
| Gala or fundraiser | gala | must, maybe, do not play, walk-up, cocktail, dinner |
| Birthday or private party | party | must, maybe, do not play, cocktail, dinner |
| Bar or bat mitzvah | mitzvah | must, maybe, do not play, candle lighting, cocktail, dinner |
| Quinceañera or sweet 16 | quince | must, maybe, do not play, candle lighting, dinner |
| School dance | school | must, maybe, do not play |
| Theme party | theme | must, maybe, do not play, cocktail, dinner |
| Reunion | reunion | must, maybe, do not play, cocktail, dinner |
| Concert, festival or public show (bars, breweries, fairs) | show | must, do not play |
| Celebration of life | memorial | must, do not play, favorite songs |

Older names still work through `aliases` ("Private party", "Corporate", "prom",
"NYE", "Festival"…). A type it doesn't know gets the party form. To preview any
type, open `plan.html?demo=1&type=Holiday%20party` (any type name). Reminder
emails use `{{eventWord}}` ("your wedding", "your party", "your show").

## Planning forms

`plan/form.js` draws the planning form from a JSON template and is shared by
`plan.html` (the couple fills it in) and `plan-print.html` (the packet).
Each event type gets its own form; `plan/templates/forms.json` says which:

| Event type (admin page) | Form |
| --- | --- |
| Wedding | `wedding-form.json`: the couple, venue, ceremony, vendors, reception highlights, introductions, music style, other |
| Corporate | `corporate-form.json`: organizer, venue, program (speeches, mics, A/V, awards), vendors, music |
| Private party | `party-form.json`: birthdays, anniversaries, graduations, sweet 16s and similar |
| School dance | `school-form.json`: prom, homecoming and other school dances |

Unknown types get the wedding form. To change a question, edit the template;
keep each field's `id` the same so answers already saved still show up. The
field types and options (`required`, `help`, `showIf`, …) are listed at the
top of `plan/form.js`. Required fields are not enforced: when the couple
presses "Mark planning form complete", the page lists what's still blank and a
second press marks it complete anyway.

## Music request links

- **Couple's music link**: `plan.html?k=KEY#music` opens the planner straight on
  the Music tab (six lists: Must play, Play if possible, Do not play, Ceremony,
  Cocktail hour, Dinner, plus a playlist link). Special-moment songs (first dance,
  parent dances, entrances, cake, last dance) are in the planning form's
  Reception highlights. Copy it with **Music link** on the admin page.
- **Guest request link**: made automatically for each new event. It opens the
  normal Encore request page with the act's song list, and:
  - hides the couple's **Do not play** songs and refuses them if typed in,
  - closes the day after the event by default; set "Close guest requests this
    many days before" on the event (column `guestCloseDays`) to close it
    earlier. It also closes when the event status is Cancelled,
  - shows no tip buttons (private event).
  Guest requests land in the live request Sheet like any show, under the event
  id `w-<guestId>`. The guest id is a one-way hash of the private key, so the
  QR code on the tables never reveals the couple's planner link.
- **Songs ⬇** on the admin page downloads the couple's lists as a CSV (opens in
  Sheets) and an M3U list of "Artist - Title" lines (Do not play left out).
