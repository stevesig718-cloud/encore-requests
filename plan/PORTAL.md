# Encore Plan: client portal and event list

Replaces DJ Intelligence's Event Portal and event list.

| Page | Who | What |
| --- | --- | --- |
| `plan/event.html?event=ID` | The couple / client | Private event hub: names, date, countdown, to-do list with progress for the planning form, timeline and music requests, event details, guest request link, Steve's call / text / email buttons. Phone-first. |
| `plan/events.html` | Steve | Every event with date, days to go, planning progress chips (Form / Timeline / Music), status, Soon and Locked tags; filters (Upcoming, Needs work, Past, All) and search; copy client link, open portal, open print packet; create a new event. |
| `plan/config.js` | All plan pages | `API` (the Apps Script `/exec` URL) and default `BAND`. Set the URL here once instead of in every page. |
| `plan/portal.js` | All plan pages | `window.EncorePlan` shared helpers (below). |

Both pages run in **demo mode** while `API` is empty (or with `?demo=1`): three
sample events live in this browser's localStorage, so the pages can be tried
and reviewed before the back end is installed.

## Event ID scheme

- A real event's ID is the **32-character URL-safe random key** the back end
  makes when the event is created (`A-Z a-z 0-9 - _`, from SHA-256 of two UUIDs,
  `newKey_()` in the Plan Apps Script). It is the event's row key in the
  `Plan Events` Sheet tab and is also the access secret: whoever has the link can
  open that event, nobody can guess one, and no client data is ever in the repo.
- Demo events use `demo-` plus 8 characters of the same alphabet.
- Validation regex (in `portal.js`): `^(?:[A-Za-z0-9_-]{32}|demo-[A-Za-z0-9_-]{8})$`
- Every plan page takes the ID as `?event=ID`. `?k=ID` is also accepted so links
  from the earlier `plan.html?k=` draft keep working.

## Links every plan page uses

`EncorePlan.links(id)` returns:

| Key | Path | Built by |
| --- | --- | --- |
| `portal` | `plan/event.html?event=ID` | this PR |
| `form` | `plan.html?k=ID#form` (planner Form tab) | plan-forms |
| `timeline` | `plan/timeline.html?event=ID` | plan-timelines |
| `music` | `plan.html?k=ID#music` (planner Music tab) | plan-music |
| `print` | `plan/print.html?event=ID` | reminders + print packet |

Sibling pages should link back with `EncorePlan.links(id).portal`.

## Shared helpers (`window.EncorePlan`)

- `eventId()`: the validated ID from the URL, or `''`.
- `getEvent(id)` → `{ok, event:{couple, date, venue, start, end, type, band, guestLink, lockout, locked, sections:{form|timeline|music:{data, complete, updated}}}}`
- `save(id, section, data, complete)` → `{ok, updated, complete}`; `section` is `form`, `timeline` or `music`; refused with `error:'locked'` after the lockout date.
- `admin(action, extra)`: `admin.list`, `admin.create`, `admin.detail`, `admin.update`, sending the admin key saved on this device.
- `theme(band)`: applies `themes/<band>.json` colours; resolves with the theme.
- `fmtDate`, `fmtTime`, `daysUntil`, `esc`, `DEMO`.

## Back-end contract

The pages POST JSON as `text/plain` (no CORS preflight) to `API` with `a` = the
action, `k` = event ID and, for admin actions, `admin` = the admin key. This
matches the `Code.gs` already drafted on `plan-phase1-b` (actions `event`,
`save`, `admin.list`, `admin.create`, `admin.update`, `admin.detail`), so that
script works as is once Steve installs it. Nothing in Google is changed by this PR.

## Privacy

Both pages are `noindex` and `no-referrer`. The admin key is typed into the page
(never in a URL) and stored only in that device's localStorage; "Sign out"
clears it.
