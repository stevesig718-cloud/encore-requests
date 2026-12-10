# Encore Plan: reminder emails and event packet

Two pieces of the DJ Intelligence replacement:

| File | What it is |
| --- | --- |
| `plan/apps-script/Reminders.gs` | Client reminder emails on a daily schedule. **Off by default.** |
| `plan/reminders.html` | Preview of every reminder with a sample couple and the send schedule. Sends nothing. |
| `plan/packet.html?event=KEY` | Printable event packet for the DJ: cover sheet, run of show, music lists, the rest of the planning form. `?demo=1` shows a made-up wedding. |

## The emails

| Email | When | Only if |
| --- | --- | --- |
| Welcome and planning links | First daily run after the event is marked Booked | always |
| Planning form due | 45 days before | planning form not finished |
| Finalize your music | 30 days before | music lists not finished |
| Confirm your final timeline | 14 days before | always |
| Final details (last call) | 7 days before | anything not finished |
| Thank you and review | 1 day after | always |

Each one goes once per event, a couple gets at most one email a day, and a
"days before" email that is more than 3 days late is skipped rather than sent
on top of the next one. Wording, days and on/off are edited in the
**Plan Email Templates** tab of the Encore Sheet, not in code. Tokens such as
`{{firstNames}}`, `{{eventDate}}`, `{{formLink}}`, `{{timelineLink}}`,
`{{musicLink}}`, `{{portalLink}}`, `{{lockoutDate}}` and `{{openItems}}` are
listed at the top of `Reminders.gs`.

Links point at `plan/portal.html`, `plan/forms.html`, `plan/timeline.html`
and `plan/music.html` with `?event=KEY`.

## Nothing sends until Steve turns on all three switches

1. The template's **on** box in the Plan Email Templates tab (all start unticked).
2. `installReminderTrigger` has been run (nothing is scheduled until then).
3. Script property `REMINDERS_ON` is exactly `yes`. Until then every run is a
   dry run: it only writes what it would have sent to the **Plan Reminder Log** tab.

To stop everything: run `removeReminderTrigger`, or set `REMINDERS_ON` to `no`.
To pause one couple: put `no` in a `reminders` column on their Plan Events row.

## Install (about 10 minutes, Steve)

1. Open the Encore Plan Apps Script project, **File > New > Script**, name it
   `Reminders`, paste in `plan/apps-script/Reminders.gs`. It uses the same
   `SHEET_ID` script property as the Plan back end.
2. Run `setupReminders` once and approve access. It adds two tabs (Plan Email
   Templates, Plan Reminder Log) only if they are missing, and changes nothing else.
3. Optional script properties: `FROM_NAME` (default Booyah!), `DJ_NAME`,
   `DJ_PHONE`, `REPLY_TO`, `BCC`, `REVIEW_LINK`, `PLAN_URL`, `SEND_HOUR`
   (default 9).
4. Test wedding: set `TEST_TO` to your own Gmail so every email goes to you,
   not the couple. Run `previewReminders` to see today's emails in the log
   (sends nothing).
5. When the wording is right: tick the templates you want, run
   `installReminderTrigger`, set `REMINDERS_ON` to `yes`. Remove `TEST_TO`
   only when you are ready for real couples to get them.

Sending uses the Google account that owns the script (about 100 recipients a
day on a personal Gmail; each run is capped at 60).

## The event packet

Open `plan/packet.html?event=KEY` from the admin page and press **Print or
save PDF**. It reads the event from the Plan back end, whose `/exec` URL goes
in `plan/config.js`:

```js
window.ENCORE_PLAN_API = 'https://script.google.com/macros/s/.../exec';
```

With the admin key saved in the browser (admin page) it shows client contact
details and private notes; without it, only what the couple can see. The repo
holds no client data: the packet is empty until opened with a valid key.

Page by page:

1. **Cover**: date, hours, guests, days to go; venue, room, arrival times;
   couple, phones, venue contact, planner, photographer, videographer, staff;
   planning status for form, timeline and music; notes.
2. **Run of show**: the timeline with times and a check box per moment; key
   moments with their songs (first dance, parent dances, cake, last dance...);
   bridal party introductions in order.
3. **Music**: every list with counts (Do Not Play in red), Spotify link, guest
   request link and QR.
4. **Planning form**: every other answer, grouped by the form's sections.
