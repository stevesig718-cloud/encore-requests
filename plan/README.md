# Encore Plan

Client planning pages that replace DJ Intelligence's Event Portal: a private
page per event with a countdown and to-do list, the wedding planning form, the
reception timeline and the couple's music lists.

| File | What it is |
| --- | --- |
| `plan.html?k=KEY` | The couple's private planner (Overview, Planning form, Timeline, Music) |
| `plan.html?demo=1` | Try it without a back end; answers are kept only in your browser |
| `plan-admin.html` | Steve's page: create events, copy each couple's link, see progress |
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
5. Paste that URL into `const API=''` near the top of the script in both
   `plan.html` and `plan-admin.html` (or send it to Claude to do in a PR).

## Lockout

Each event locks `lockoutDays` (default 14) days before the date. After that the
couple can still see everything but not change it.
