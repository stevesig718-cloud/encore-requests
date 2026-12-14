/**
 * Encore Plan: client reminder emails (replaces DJ Intelligence's automated
 * emails to couples).
 *
 * OFF BY DEFAULT. Three separate switches must all be on before anything is
 * emailed to a client:
 *   1. Steve runs installReminderTrigger() once (nothing runs on a schedule
 *      until he does).
 *   2. The script property REMINDERS_ON is set to exactly "yes". Until then,
 *      every run is a dry run: it writes what WOULD have gone out to the
 *      "Plan Reminder Log" tab and sends nothing.
 *   3. The template's own "on" box is ticked in the "Plan Email Templates" tab.
 *      Every template starts unticked.
 * Set TEST_TO (for example Steve's own Gmail) to send every email to that
 * address instead of the couple, for the test wedding.
 *
 * Add this file to the same Apps Script project as the Plan back end
 * (File > New > Script, name it Reminders, paste). It shares the SHEET_ID
 * script property and only reads the "Plan Events" and "Plan Data" tabs. It
 * never changes or deletes an event.
 *
 * Steve's steps (see plan/reminders/README.md):
 *   a. Run setupReminders() once: adds the "Plan Email Templates" and
 *      "Plan Reminder Log" tabs (only if they are missing).
 *   b. Edit wording, days and on/off right in the templates tab.
 *   c. Run previewReminders() any time: logs today's would-be emails, sends nothing.
 *   d. When happy: installReminderTrigger(), then REMINDERS_ON = yes.
 *   e. To stop everything: removeReminderTrigger() or REMINDERS_ON = no.
 *
 * Script properties used (all optional except SHEET_ID):
 *   SHEET_ID       Encore Sheet ID (already set for the Plan back end)
 *   REMINDERS_ON   "yes" to really send. Anything else = dry run.
 *   TEST_TO        send every email here instead of to the couple
 *   PLAN_URL       site root, default https://stevesig718-cloud.github.io/encore-requests/
 *   FROM_NAME      sender name, default "Booyah!"
 *   REPLY_TO       reply-to address (default: the script owner's address)
 *   DJ_NAME, DJ_PHONE  shown in the emails' sign-off
 *   BCC            optional copy of every client email (for example Steve)
 *   REVIEW_LINK    used by the thank-you template
 *   SEND_HOUR      hour of day for the daily run, default 9 (script time zone)
 */

var REM_TEMPLATES_TAB = 'Plan Email Templates';
var REM_LOG_TAB = 'Plan Reminder Log';
var REM_EVENTS_TAB = 'Plan Events';
var REM_DATA_TAB = 'Plan Data';
var REM_TEMPLATE_COLS = ['id', 'on', 'name', 'when', 'days', 'onlyIfOpen', 'subject', 'body'];
var REM_LOG_COLS = ['at', 'eventKey', 'templateId', 'to', 'subject', 'result'];
var REM_MAX_PER_RUN = 60; // personal Gmail allows about 100 recipients a day from Apps Script

/*
 * Default templates. plan/reminders.html reads this block to show previews, so
 * keep it valid JSON between the two marker comments.
 *
 * when:       "booked"  = once, the first run after the event is Booked
 *             "before"  = when the event is `days` days away (up to 3 days
 *                         late if a run was missed; skipped if the event was
 *                         booked after that window)
 *             "after"   = `days` days after the event
 * onlyIfOpen: send only while one of these sections is not marked complete
 *             (form, timeline, music). Empty = always send.
 * Tokens:     {{couple}} {{eventWord}} {{firstNames}} {{eventDate}} {{venue}} {{startTime}}
 *             {{daysLeft}} {{lockoutDate}} {{openItems}} {{portalLink}}
 *             {{formLink}} {{timelineLink}} {{musicLink}} {{guestLink}}
 *             {{djName}} {{djPhone}} {{fromName}} {{reviewLink}}
 */
/*TEMPLATES-START*/
var REMINDER_DEFAULTS = [
  {
    "id": "welcome",
    "on": false,
    "name": "Welcome and planning links",
    "when": "booked",
    "days": 0,
    "onlyIfOpen": [],
    "subject": "Your {{eventWord}} planner is ready, {{firstNames}}!",
    "body": "Hi {{firstNames}},\n\nWe are so excited to be part of your {{eventWord}} on {{eventDate}} at {{venue}}!\n\nYour private planning page is ready. It has three short steps, and everything saves as you go so you can come back anytime:\n\n1. Planning form (names, vendors and special moments): {{formLink}}\n2. Timeline: {{timelineLink}}\n3. Music requests (must play, do not play and more): {{musicLink}}\n\nOr open everything from one place: {{portalLink}}\n\nPlease have it all finished by {{lockoutDate}}. Keep these links private, since anyone with them can see your plans.\n\nTalk soon,\n{{djName}}\n{{djPhone}}"
  },
  {
    "id": "form-due",
    "on": false,
    "name": "Planning form due",
    "when": "before",
    "days": 45,
    "onlyIfOpen": ["form"],
    "subject": "Reminder: your planning form is due {{lockoutDate}}",
    "body": "Hi {{firstNames}},\n\n{{daysLeft}} days to go! Just a friendly reminder to finish your planning form by {{lockoutDate}}. It covers your special moments, introductions and vendor contacts, so we can plan every moment with you.\n\nOpen your planning form: {{formLink}}\n\nStill open: {{openItems}}.\n\nThanks,\n{{djName}}\n{{djPhone}}"
  },
  {
    "id": "music-final",
    "on": false,
    "name": "Finalize your music",
    "when": "before",
    "days": 30,
    "onlyIfOpen": ["music"],
    "subject": "Time to finalize your music, {{firstNames}}",
    "body": "Hi {{firstNames}},\n\nYour {{eventWord}} is {{daysLeft}} days away, so now is a great time to finish your music: your must play and do not play songs, plus anything special for your big moments.\n\nOpen your music lists: {{musicLink}}\n\nCan't find a song? Type it in anyway, or paste a Spotify playlist link. Please finish by {{lockoutDate}}.\n\nThanks,\n{{djName}}\n{{djPhone}}"
  },
  {
    "id": "timeline-confirm",
    "on": false,
    "name": "Confirm your final timeline",
    "when": "before",
    "days": 14,
    "onlyIfOpen": [],
    "subject": "Please confirm your final timeline for {{eventDate}}",
    "body": "Hi {{firstNames}},\n\nTwo weeks to go! Please take one last look at your timeline and make sure the order and times match what your venue and planner have.\n\nReview and confirm your timeline: {{timelineLink}}\n\nStill open: {{openItems}}.\n\nYour plans lock on {{lockoutDate}}. After that, just reply to this email with any changes.\n\nSee you soon,\n{{djName}}\n{{djPhone}}"
  },
  {
    "id": "final-week",
    "on": false,
    "name": "Final details (last call)",
    "when": "before",
    "days": 7,
    "onlyIfOpen": ["form", "timeline", "music"],
    "subject": "Last call: a few {{eventWord}} details are still open",
    "body": "Hi {{firstNames}},\n\nOne week to go! A few things are still open in your planner: {{openItems}}.\n\nOpen your planner: {{portalLink}}\n\nIf it is easier, just reply with the details and we will fill them in for you.\n\nThanks,\n{{djName}}\n{{djPhone}}"
  },
  {
    "id": "thank-you",
    "on": false,
    "name": "Thank you and review",
    "when": "after",
    "days": 1,
    "onlyIfOpen": [],
    "subject": "Thank you, {{firstNames}}!",
    "body": "Hi {{firstNames}},\n\nThank you for letting us be part of your {{eventWord}}. We hope you had an amazing time!\n\nIf you have a minute, a quick review means the world to a small business like ours: {{reviewLink}}\n\nCongratulations again,\n{{djName}}"
  }
]
/*TEMPLATES-END*/
;

var REM_SECTION_NAMES = {form: 'planning form', timeline: 'timeline', music: 'music lists'};

/* ---------- Steve runs these from the editor ---------- */

/** Adds the templates and log tabs if they are missing. Changes nothing else. */
function setupReminders() {
  var ss = remSheet_();
  if (!ss.getSheetByName(REM_TEMPLATES_TAB)) {
    var sh = ss.insertSheet(REM_TEMPLATES_TAB);
    sh.appendRow(REM_TEMPLATE_COLS);
    REMINDER_DEFAULTS.forEach(function (t) {
      sh.appendRow([t.id, false, t.name, t.when, t.days, t.onlyIfOpen.join(', '), t.subject, t.body]);
    });
    sh.getRange(2, 2, REMINDER_DEFAULTS.length, 1).insertCheckboxes();
    sh.setFrozenRows(1);
    sh.setColumnWidth(8, 600);
    sh.getRange(2, 8, REMINDER_DEFAULTS.length, 1).setWrap(true);
  }
  if (!ss.getSheetByName(REM_LOG_TAB)) {
    var log = ss.insertSheet(REM_LOG_TAB);
    log.appendRow(REM_LOG_COLS);
    log.setFrozenRows(1);
  }
}

/** Logs (to the Apps Script log) everything today's run would send. Sends nothing, writes nothing. */
function previewReminders() {
  var plan = remPlan_(new Date());
  if (!plan.length) { Logger.log('Nothing is due today.'); return; }
  plan.forEach(function (m) {
    Logger.log('[' + m.template.id + '] to ' + m.to + ' | ' + m.subject + '\n' + m.body + '\n');
  });
}

/** Turns on the daily run. Nothing is scheduled until Steve runs this. */
function installReminderTrigger() {
  removeReminderTrigger();
  var hour = parseInt(remProp_('SEND_HOUR') || '9', 10);
  ScriptApp.newTrigger('dailyReminders').timeBased().everyDays(1).atHour(isNaN(hour) ? 9 : hour).create();
}

/** Stops the daily run. */
function removeReminderTrigger() {
  ScriptApp.getProjectTriggers().forEach(function (t) {
    if (t.getHandlerFunction() === 'dailyReminders') ScriptApp.deleteTrigger(t);
  });
}

/* ---------- the daily run ---------- */

function dailyReminders() {
  var lock = LockService.getScriptLock();
  if (!lock.tryLock(30000)) return;
  try {
    var live = remProp_('REMINDERS_ON') === 'yes';
    var log = remSheet_().getSheetByName(REM_LOG_TAB);
    if (!log) throw new Error('Run setupReminders() first.');
    var plan = remPlan_(new Date()).slice(0, REM_MAX_PER_RUN);
    plan.forEach(function (m) {
      var result = 'dry run';
      if (live) {
        try {
          var opts = {to: m.to, subject: m.subject, body: m.body, htmlBody: remHtml_(m.body), name: remProp_('FROM_NAME') || 'Booyah!'};
          if (remProp_('REPLY_TO')) opts.replyTo = remProp_('REPLY_TO');
          if (remProp_('BCC') && !remProp_('TEST_TO')) opts.bcc = remProp_('BCC');
          MailApp.sendEmail(opts);
          result = remProp_('TEST_TO') ? 'sent (test address)' : 'sent';
        } catch (err) {
          result = 'error: ' + (err && err.message || err);
        }
      }
      log.appendRow([new Date(), m.key, m.template.id, m.to, m.subject, result]);
    });
  } finally {
    lock.releaseLock();
  }
}

/**
 * Works out which emails are due on `today`. Pure read: used by both the daily
 * run and previewReminders(). A template goes once per event: any log row for
 * the same event and template (dry run or sent) counts, except that dry runs
 * do not block a later real send once REMINDERS_ON is turned on.
 */
function remPlan_(today) {
  var ss = remSheet_();
  var live = remProp_('REMINDERS_ON') === 'yes';
  var templates = remTemplates_(ss).filter(function (t) { return t.on; });
  if (!templates.length) return [];
  var already = {};
  var log = ss.getSheetByName(REM_LOG_TAB);
  if (log) {
    log.getDataRange().getValues().slice(1).forEach(function (r) {
      var res = String(r[5]);
      if (!live || res.indexOf('sent') === 0) already[r[1] + '|' + r[2]] = true;
    });
  }
  var open = remOpenSections_(ss);
  var day = remDay_(today);
  var out = [];
  remEvents_(ss).forEach(function (ev) {
    if (!ev.key || !ev.email || !ev.date) return;
    if (String(ev.status || '').toLowerCase() !== 'booked') return;
    if (/^(no|off|paused|false)$/i.test(String(ev.reminders || ''))) return;
    var toEvent = Math.round((ev.date - day) / 864e5);
    var openList = open[ev.key] || ['form', 'timeline', 'music'];
    var picked = false; // at most one email per couple per day, first template in the tab wins
    templates.forEach(function (t) {
      if (picked || already[ev.key + '|' + t.id]) return;
      var due = false;
      if (t.when === 'booked') due = toEvent > 0;
      else if (t.when === 'before') due = toEvent > 0 && toEvent <= t.days && toEvent >= t.days - 3;
      else if (t.when === 'after') due = toEvent < 0 && -toEvent >= t.days && -toEvent <= t.days + 2;
      if (!due) return;
      if (t.onlyIfOpen.length && !t.onlyIfOpen.some(function (s) { return openList.indexOf(s) >= 0; })) return;
      var tokens = remTokens_(ev, toEvent, openList);
      out.push({
        key: ev.key, template: t,
        to: remProp_('TEST_TO') || ev.email,
        subject: remFill_(t.subject, tokens),
        body: remFill_(t.body, tokens)
      });
      already[ev.key + '|' + t.id] = true;
      picked = true;
    });
  });
  return out;
}

/* ---------- data ---------- */

function remTemplates_(ss) {
  var sh = ss.getSheetByName(REM_TEMPLATES_TAB);
  if (!sh) return [];
  var vals = sh.getDataRange().getValues();
  var head = vals[0].map(function (h) { return String(h).trim(); });
  return vals.slice(1).filter(function (r) { return r[0]; }).map(function (r) {
    var o = {};
    head.forEach(function (h, i) { o[h] = r[i]; });
    return {
      id: String(o.id).trim(),
      on: o.on === true || String(o.on).toUpperCase() === 'TRUE',
      name: String(o.name || ''),
      when: String(o.when || 'before').trim().toLowerCase(),
      days: parseInt(o.days, 10) || 0,
      onlyIfOpen: String(o.onlyIfOpen || '').split(/[\s,]+/).filter(function (s) { return REM_SECTION_NAMES[s]; }),
      subject: String(o.subject || ''),
      body: String(o.body || '')
    };
  });
}

/** Reads Plan Events by header name, so it keeps working if columns move or are added. */
function remEvents_(ss) {
  var sh = ss.getSheetByName(REM_EVENTS_TAB);
  if (!sh) return [];
  var vals = sh.getDataRange().getValues();
  var head = vals[0].map(function (h) { return String(h).trim(); });
  return vals.slice(1).map(function (r) {
    var o = {};
    head.forEach(function (h, i) { o[h] = r[i]; });
    return {
      key: String(o.key || o.id || o.eventId || '').trim(),
      couple: String(o.couple || [o.partner1, o.partner2].filter(String).join(' & ') || ''),
      type: String(o.type || ''),
      email: String(o.email || '').trim(),
      date: remToDate_(o.date),
      venue: String(o.venue || ''),
      start: remTime_(o.start),
      status: o.status,
      lockoutDays: o.lockoutDays,
      guestLink: String(o.guestLink || ''),
      band: String(o.band || ''),
      reminders: o.reminders
    };
  });
}

/** { eventKey: [sections not yet marked complete] } from the Plan Data tab. */
function remOpenSections_(ss) {
  var sh = ss.getSheetByName(REM_DATA_TAB);
  var done = {};
  var keys = {};
  if (sh) {
    var vals = sh.getDataRange().getValues();
    var head = vals[0].map(function (h) { return String(h).trim(); });
    var k = head.indexOf('key') >= 0 ? head.indexOf('key') : head.indexOf('id');
    var s = head.indexOf('section'), c = head.indexOf('complete');
    vals.slice(1).forEach(function (r) {
      keys[r[k]] = true;
      if (r[c] === true || String(r[c]).toUpperCase() === 'TRUE') done[r[k] + '|' + r[s]] = true;
    });
  }
  var out = {};
  Object.keys(keys).forEach(function (key) {
    out[key] = ['form', 'timeline', 'music'].filter(function (x) { return !done[key + '|' + x]; });
  });
  return out;
}

/* ---------- tokens ---------- */

function remTokens_(ev, toEvent, openList) {
  var tz = Session.getScriptTimeZone();
  var base = remProp_('PLAN_URL') || 'https://stevesig718-cloud.github.io/encore-requests/';
  if (base.slice(-1) !== '/') base += '/';
  var id = encodeURIComponent(ev.key);
  var lockDays = parseInt(ev.lockoutDays, 10);
  if (isNaN(lockDays)) lockDays = 14;
  var lock = new Date(ev.date.getTime() - lockDays * 864e5);
  return {
    couple: ev.couple || 'there',
    eventWord: remEventWord_(ev.type),
    firstNames: remFirstNames_(ev.couple),
    eventDate: Utilities.formatDate(ev.date, tz, 'EEEE, MMMM d, yyyy'),
    venue: ev.venue || 'your venue',
    startTime: ev.start || '',
    daysLeft: String(toEvent),
    lockoutDate: Utilities.formatDate(lock, tz, 'EEEE, MMMM d'),
    openItems: openList.length ? openList.map(function (s) { return REM_SECTION_NAMES[s]; }).join(', ') : 'nothing, you are all set',
    portalLink: base + 'plan/event.html?event=' + id,
    formLink: base + 'plan.html?k=' + id + '#form',
    timelineLink: base + 'plan/timeline.html?event=' + id,
    musicLink: base + 'plan.html?k=' + id + '#music',
    guestLink: ev.guestLink || '',
    djName: remProp_('DJ_NAME') || remProp_('FROM_NAME') || 'Booyah!',
    djPhone: remProp_('DJ_PHONE') || '',
    fromName: remProp_('FROM_NAME') || 'Booyah!',
    reviewLink: remProp_('REVIEW_LINK') || ''
  };
}

/** Event type -> the word used in emails ("your wedding", "your party", "your show"). */
function remEventWord_(type) {
  var t = String(type || 'wedding').toLowerCase();
  var words = [[/wedding|vow/, 'wedding'], [/mitzvah|quince|sweet|debut/, 'celebration'], [/memorial|celebration of life|remembrance/, 'gathering'],
    [/holiday|christmas|new year|nye|hanukkah|halloween/, 'holiday party'], [/gala|fundraiser|benefit|auction/, 'gala'], [/reunion/, 'reunion'],
    [/school|prom|homecoming|formal/, 'dance'], [/concert|festival|show|gig|club|bar|brewery|winery|fair/, 'show'], [/party|birthday|anniversary|graduation|retirement/, 'party']];
  for (var i = 0; i < words.length; i++) if (words[i][0].test(t)) return words[i][1];
  return 'event';
}

/** "Jordan Smith & Taylor Lee" -> "Jordan & Taylor". */
function remFirstNames_(couple) {
  var parts = String(couple || '').split(/\s*(?:&|\band\b|\+|\/)\s*/i).filter(String);
  if (!parts.length) return 'there';
  return parts.map(function (p) { return p.trim().split(/\s+/)[0]; }).join(' & ');
}

function remFill_(text, tokens) {
  return String(text).replace(/\{\{\s*(\w+)\s*\}\}/g, function (m, k) {
    return tokens.hasOwnProperty(k) ? tokens[k] : m;
  }).replace(/\n{3,}/g, '\n\n');
}

function remHtml_(text) {
  return String(text).split(/\n\n+/).map(function (p) {
    var safe = p.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
    safe = safe.replace(/(https:\/\/[^\s<]+)/g, '<a href="$1">$1</a>');
    return '<p style="margin:0 0 14px;font:15px/1.5 Arial,sans-serif">' + safe.replace(/\n/g, '<br>') + '</p>';
  }).join('');
}

/* ---------- helpers ---------- */

function remSheet_() {
  var id = remProp_('SHEET_ID');
  if (!id) throw new Error('Set the SHEET_ID script property first.');
  return SpreadsheetApp.openById(id);
}

function remProp_(name) {
  return PropertiesService.getScriptProperties().getProperty(name);
}

function remDay_(d) {
  var tz = Session.getScriptTimeZone();
  return remToDate_(Utilities.formatDate(d, tz, 'yyyy-MM-dd'));
}

function remToDate_(v) {
  if (!v) return null;
  if (v instanceof Date) v = Utilities.formatDate(v, Session.getScriptTimeZone(), 'yyyy-MM-dd');
  var m = String(v).match(/^(\d{4})-(\d{2})-(\d{2})/);
  return m ? new Date(+m[1], +m[2] - 1, +m[3]) : null;
}

function remTime_(v) {
  if (v instanceof Date) return Utilities.formatDate(v, Session.getScriptTimeZone(), 'h:mm a');
  return String(v || '');
}
