/**
 * Encore Plan back end (Google Apps Script web app).
 *
 * This is a SEPARATE script from the live Encore request handler, so installing
 * it never touches show-night requests. It reads and writes two new tabs in the
 * Encore Sheet: "Plan Events" and "Plan Data". Client data lives only in the
 * Sheet, never in the public repo.
 *
 * Setup (see plan/README.md):
 *   1. script.google.com > New project, paste this file.
 *   2. Project Settings > Script properties:
 *        SHEET_ID  = the ID of "Encore Guest Requests and Sign-ups"
 *        ADMIN_KEY = a long random secret only Steve knows
 *   3. Run setup() once and approve access.
 *   4. Deploy > New deployment > Web app, execute as Me, access Anyone.
 *   5. Put the /exec URL into plan.html, plan-admin.html and plan-print.html (const API).
 *
 * Emails (optional, see plan/README.md): set PLAN_URL, NOTIFY_EMAIL and
 * EMAILS_ON=yes, then run installDailyTrigger() once.
 */

var EVENTS_TAB = 'Plan Events';
var DATA_TAB = 'Plan Data';
var EVENT_COLS = ['key', 'created', 'status', 'type', 'couple', 'email', 'phone', 'date',
  'venue', 'start', 'end', 'lockoutDays', 'band', 'guestLink', 'staff', 'notes', 'guestCloseDays'];
var DATA_COLS = ['key', 'section', 'json', 'updated', 'complete', 'completedAt'];
var LOG_TAB = 'Plan Email Log';
var LOG_COLS = ['key', 'kind', 'at', 'to', 'result'];
var SECTIONS = ['form', 'timeline', 'music'];
var MSG_TAB = 'Plan Messages';
var MSG_COLS = ['key', 'at', 'from', 'text', 'read'];
var MAX_MSGS = 300;   // per event, stops a runaway link from filling the Sheet
var MAX_MSG_LEN = 2000;
var FILE_TAB = 'Plan Files';
var FILE_COLS = ['key', 'id', 'name', 'size', 'mime', 'from', 'at'];
var MAX_FILE = 10 * 1024 * 1024;  // 10 MB per file
var MAX_FILES = 40;               // per event
var FILE_TYPES = /^(application\/pdf|image\/(jpeg|png|gif|webp|heic|heif)|text\/(plain|csv)|audio\/(mpeg|mp3|mp4|x-m4a|m4a|wav|x-wav|aac)|application\/(msword|vnd\.openxmlformats-officedocument\.(wordprocessingml\.document|spreadsheetml\.sheet|presentationml\.presentation)|vnd\.ms-excel))$/;
var MAX_JSON = 45000; // stays under the 50,000-character Sheet cell limit

function setup() {
  var ss = sheet_();
  ensureTab_(ss, EVENTS_TAB, EVENT_COLS);
  ensureTab_(ss, DATA_TAB, DATA_COLS);
  ensureTab_(ss, LOG_TAB, LOG_COLS);
  ensureTab_(ss, MSG_TAB, MSG_COLS);
  ensureTab_(ss, FILE_TAB, FILE_COLS);
}

function doGet(e) {
  return handle_(e && e.parameter ? e.parameter : {});
}

function doPost(e) {
  var body = {};
  try { body = JSON.parse(e.postData.contents || '{}'); } catch (err) { return out_({ok: false, error: 'bad json'}); }
  return handle_(body);
}

function handle_(p) {
  try {
    switch (p.a) {
      case 'event': return out_(getEvent_(p.k));
      case 'timeline.view': return out_(timelineView_(p.v));
      case 'save': return out_(saveAndNotify_(p));
      case 'guest': return out_(guestInfo_(p.g));
      case 'admin.list': admin_(p); return out_(adminList_());
      case 'admin.create': admin_(p); return out_(adminCreate_(p.event || {}));
      case 'admin.update': admin_(p); return out_(adminUpdate_(p.k, p.event || {}));
      case 'admin.detail': admin_(p); return out_(getEvent_(p.k, true));
      case 'message': return out_(postMessage_(p.k, 'client', p.text));
      case 'admin.messages': admin_(p); return out_(adminMessages_(p.k));
      case 'admin.reply': admin_(p); return out_(postMessage_(p.k, 'dj', p.text));
      case 'top': return out_(topRequests_(p.k));
      case 'file.upload': return out_(uploadFile_(p.k, 'client', p));
      case 'file.get': return out_(getFile_(p.k, p.id));
      case 'admin.file.upload': admin_(p); return out_(uploadFile_(p.k, 'dj', p));
      case 'admin.file.get': admin_(p); return out_(getFile_(p.k, p.id));
      // Phase 2 (contracts, payments, quotes, surveys) lives in Business.gs, if added.
      default: return out_(typeof business_ === 'function' ? business_(p) : {ok: false, error: 'unknown action'});
    }
  } catch (err) {
    return out_({ok: false, error: String(err && err.message || err)});
  }
}

/* ---------- client ---------- */

function getEvent_(key, full) {
  var ev = findEvent_(key);
  if (!ev) return {ok: false, error: 'not found'};
  var pub = {
    couple: ev.couple, date: ymd_(ev.date), venue: ev.venue, start: str_(ev.start), end: str_(ev.end),
    type: ev.type, band: ev.band, guestLink: ev.guestLink,
    lockout: lockoutDate_(ev), locked: isLocked_(ev), sections: {}
  };
  if (full) { pub.guestId = guestId_(ev.key); pub.email = ev.email; pub.phone = ev.phone; pub.status = ev.status; pub.staff = ev.staff; pub.notes = ev.notes; pub.lockoutDays = ev.lockoutDays; pub.guestCloseDays = Number(ev.guestCloseDays) || 0; }
  var rows = dataRows_(key);
  rows.forEach(function (r) {
    var data = null;
    try { data = JSON.parse(r.json || 'null'); } catch (err) {}
    pub.sections[r.section] = {data: data, updated: r.updated ? new Date(r.updated).toISOString() : '', complete: r.complete === true || r.complete === 'TRUE'};
  });
  pub.messages = messages_(key);
  pub.files = files_(key);
  return {ok: true, event: pub};
}

function save_(p) {
  if (SECTIONS.indexOf(p.section) < 0) return {ok: false, error: 'bad section'};
  var json = JSON.stringify(p.data === undefined ? null : p.data);
  if (json.length > MAX_JSON) return {ok: false, error: 'too large'};
  var lock = LockService.getScriptLock();
  lock.waitLock(10000);
  try {
    var ev = findEvent_(p.k);
    if (!ev) return {ok: false, error: 'not found'};
    if (isLocked_(ev)) return {ok: false, error: 'locked'};
    var sh = sheet_().getSheetByName(DATA_TAB);
    var vals = sh.getDataRange().getValues();
    var now = new Date();
    var complete = p.complete === true;
    for (var i = 1; i < vals.length; i++) {
      if (vals[i][0] === p.k && vals[i][1] === p.section) {
        var wasComplete = vals[i][4] === true || vals[i][4] === 'TRUE';
        sh.getRange(i + 1, 3, 1, 4).setValues([[json, now, complete, complete ? (wasComplete ? vals[i][5] : now) : '']]);
        return {ok: true, updated: now.toISOString(), complete: complete, justCompleted: complete && !wasComplete};
      }
    }
    sh.appendRow([p.k, p.section, json, now, complete, complete ? now : '']);
    return {ok: true, updated: now.toISOString(), complete: complete, justCompleted: complete};
  } finally {
    lock.releaseLock();
  }
}

function saveAndNotify_(p) {
  var r = save_(p);
  if (r.ok && r.justCompleted) {
    try { notifyComplete_(p.k, p.section); } catch (err) { /* never block the couple's save on email */ }
  }
  return r;
}

/* ---------- messages between the couple and the DJ ---------- */

// The couple writes from their planner (from = 'client'); Steve answers from the
// admin page (from = 'dj'). Each new message gets an email heads-up to the other
// side through mail_(), which stays a dry run until EMAILS_ON=yes.
function msgSheet_() {
  var ss = sheet_();
  return ss.getSheetByName(MSG_TAB) || ensureTab_(ss, MSG_TAB, MSG_COLS);
}

function messages_(key) {
  var sh = sheet_().getSheetByName(MSG_TAB);
  if (!sh) return [];
  return sh.getDataRange().getValues().slice(1).filter(function (r) { return r[0] === key; }).map(function (r) {
    return {at: r[1] ? new Date(r[1]).toISOString() : '', from: r[2] === 'dj' ? 'dj' : 'client', text: unclean_(r[3]), read: r[4] === true || r[4] === 'TRUE'};
  });
}

function postMessage_(key, from, text) {
  text = String(text || '').trim();
  if (!text) return {ok: false, error: 'empty message'};
  if (text.length > MAX_MSG_LEN) return {ok: false, error: 'too long'};
  var lock = LockService.getScriptLock();
  lock.waitLock(10000);
  var ev, now = new Date();
  try {
    ev = findEvent_(key);
    if (!ev) return {ok: false, error: 'not found'};
    var sh = msgSheet_();
    var count = sh.getDataRange().getValues().filter(function (r) { return r[0] === key; }).length;
    if (count >= MAX_MSGS) return {ok: false, error: 'too many messages, please call or email us'};
    // A DJ reply counts as reading everything the couple sent before it.
    if (from === 'dj') markRead_(sh, key);
    sh.appendRow([key, now, from, clean_(text), from === 'dj']);
  } finally {
    lock.releaseLock();
  }
  try { notifyMessage_(ev, from, text); } catch (err) { /* never block a message on email */ }
  return {ok: true, at: now.toISOString(), messages: messages_(key)};
}

function adminMessages_(key) {
  if (!findEvent_(key)) return {ok: false, error: 'not found'};
  var lock = LockService.getScriptLock();
  lock.waitLock(10000);
  try { markRead_(msgSheet_(), key); } finally { lock.releaseLock(); }
  return {ok: true, messages: messages_(key), files: files_(key)};
}

function markRead_(sh, key) {
  var vals = sh.getDataRange().getValues();
  for (var i = 1; i < vals.length; i++) {
    if (vals[i][0] === key && vals[i][2] === 'client' && !(vals[i][4] === true || vals[i][4] === 'TRUE')) sh.getRange(i + 1, 5).setValue(true);
  }
}

function unreadCounts_() {
  var sh = sheet_().getSheetByName(MSG_TAB), out = {};
  if (!sh) return out;
  sh.getDataRange().getValues().slice(1).forEach(function (r) {
    if (r[2] === 'client' && !(r[4] === true || r[4] === 'TRUE')) out[r[0]] = (out[r[0]] || 0) + 1;
  });
  return out;
}

function notifyMessage_(ev, from, text) {
  var short = text.length > 500 ? text.slice(0, 500) + '…' : text;
  if (from === 'client') {
    var to = PropertiesService.getScriptProperties().getProperty('NOTIFY_EMAIL');
    if (!to) return;
    mail_(ev.key, 'msg-in', to, 'New message from ' + ev.couple,
      [ev.couple + ' (' + fmtLong_(ymd_(ev.date)) + ') wrote:', short, 'Reply from the Encore Plan admin page.']);
  } else if (ev.email) {
    mail_(ev.key, 'msg-out', String(ev.email), 'A reply about your event',
      ['Hi ' + ev.couple + ', you have a new message in your planner:', short, 'Read and reply here: ' + planLink_(ev)]);
  }
}

/* ---------- most requested songs at shows ---------- */

// Counts song requests from the live request handler's tab in the same Sheet and
// returns only song titles, artists and counts (never names, messages or tips).
// The tab is found by its headers (a song or title column plus an artist column),
// or set script property REQUESTS_TAB to its name. Cached for 6 hours.
var TOP_MAX = 60;
function topRequests_(key) {
  if (!findEvent_(key)) return {ok: false, error: 'not found'};
  var cache = CacheService.getScriptCache(), hit = cache.get('topRequests');
  if (hit) return {ok: true, songs: JSON.parse(hit)};
  var songs = countRequests_();
  try { cache.put('topRequests', JSON.stringify(songs), 6 * 3600); } catch (err) {}
  return {ok: true, songs: songs};
}

function countRequests_() {
  var ss = sheet_(), want = PropertiesService.getScriptProperties().getProperty('REQUESTS_TAB');
  var tabs = want ? [ss.getSheetByName(want)].filter(Boolean) : ss.getSheets().filter(function (sh) { return !/^Plan /.test(sh.getName()); });
  for (var t = 0; t < tabs.length; t++) {
    var lastCol = tabs[t].getLastColumn();
    if (lastCol < 2 || tabs[t].getLastRow() < 2) continue;
    var head = tabs[t].getRange(1, 1, 1, lastCol).getValues()[0].map(function (h) { return String(h).trim().toLowerCase(); });
    var si = head.findIndex(function (h) { return /^(song|song title|title|track)$/.test(h); });
    var ai = head.findIndex(function (h) { return /^(artist|song artist)$/.test(h); });
    var ki = head.findIndex(function (h) { return /^(kind|type)$/.test(h); });
    if (si < 0 || ai < 0) continue;
    var counts = {}, names = {};
    tabs[t].getDataRange().getValues().slice(1).forEach(function (r) {
      if (ki >= 0 && r[ki] && String(r[ki]).toLowerCase() !== 'request') return;
      var title = String(r[si] || '').trim(), artist = String(r[ai] || '').trim();
      if (!title || title.length > 120) return;
      var k = (title + '|' + artist).toLowerCase().replace(/[^a-z0-9|]+/g, ' ').trim();
      counts[k] = (counts[k] || 0) + 1;
      if (!names[k]) names[k] = [title, artist];
    });
    return Object.keys(counts).filter(function (k) { return counts[k] >= 2; })
      .sort(function (a, b) { return counts[b] - counts[a]; }).slice(0, TOP_MAX)
      .map(function (k) { return [names[k][0], names[k][1], counts[k]]; });
  }
  return [];
}

/* ---------- shared files ---------- */

// Files are stored in Steve's Google Drive, in a private folder "Encore Plan Files"
// (one sub-folder per event). Nothing is shared publicly: downloads go through this
// script, which only hands out files listed for that event's key in the Plan Files tab.
// Nothing here ever deletes a file.
function filesFolder_(ev) {
  var props = PropertiesService.getScriptProperties();
  var rootId = props.getProperty('FILES_FOLDER_ID'), root = null;
  if (rootId) { try { root = DriveApp.getFolderById(rootId); } catch (err) { root = null; } }
  if (!root) { root = DriveApp.createFolder('Encore Plan Files'); props.setProperty('FILES_FOLDER_ID', root.getId()); }
  var name = ymd_(ev.date) + ' ' + String(ev.couple || 'Event').replace(/[\/\\]/g, '-') + ' (' + String(ev.key).slice(0, 6) + ')';
  var it = root.getFoldersByName(name);
  return it.hasNext() ? it.next() : root.createFolder(name);
}

function files_(key) {
  var sh = sheet_().getSheetByName(FILE_TAB);
  if (!sh) return [];
  return sh.getDataRange().getValues().slice(1).filter(function (r) { return r[0] === key; }).map(function (r) {
    return {id: String(r[1]), name: unclean_(r[2]), size: Number(r[3]) || 0, mime: String(r[4]), from: r[5] === 'dj' ? 'dj' : 'client', at: r[6] ? new Date(r[6]).toISOString() : ''};
  });
}

function uploadFile_(key, from, p) {
  var name = String(p.name || '').replace(/[\u0000-\u001f\/\\]/g, ' ').trim().slice(0, 120);
  var mime = String(p.mime || '').toLowerCase();
  if (!name || !p.data) return {ok: false, error: 'no file'};
  if (!FILE_TYPES.test(mime)) return {ok: false, error: 'That file type is not allowed. Use PDF, photos, Word, Excel, text or audio files.'};
  var bytes = Utilities.base64Decode(String(p.data));
  if (bytes.length > MAX_FILE) return {ok: false, error: 'That file is over 10 MB.'};
  var lock = LockService.getScriptLock();
  lock.waitLock(20000);
  var ev;
  try {
    ev = findEvent_(key);
    if (!ev) return {ok: false, error: 'not found'};
    var ss = sheet_(), sh = ss.getSheetByName(FILE_TAB) || ensureTab_(ss, FILE_TAB, FILE_COLS);
    var count = sh.getDataRange().getValues().filter(function (r) { return r[0] === key; }).length;
    if (count >= MAX_FILES) return {ok: false, error: 'This event already has ' + MAX_FILES + ' files. Please email anything else.'};
    var file = filesFolder_(ev).createFile(Utilities.newBlob(bytes, mime, name));
    sh.appendRow([key, file.getId(), clean_(name), bytes.length, mime, from, new Date()]);
  } finally {
    lock.releaseLock();
  }
  try {
    notifyMessage_(ev, from, (from === 'dj' ? 'We shared a file with you: ' : 'Shared a file: ') + name);
  } catch (err) { /* never block an upload on email */ }
  return {ok: true, files: files_(key)};
}

function getFile_(key, id) {
  if (!findEvent_(key)) return {ok: false, error: 'not found'};
  var f = files_(key).filter(function (x) { return x.id === String(id || ''); })[0];
  if (!f) return {ok: false, error: 'not found'};
  var blob = DriveApp.getFileById(f.id).getBlob();
  return {ok: true, name: f.name, mime: f.mime, data: Utilities.base64Encode(blob.getBytes())};
}

/* ---------- shareable timeline (read only) ---------- */

// The couple's planner shows a view-only link for vendors: plan/timeline.html?v=VIEWKEY.
// VIEWKEY is derived from the event key (same formula as viewKey() in plan/timeline.js),
// so it needs no new column, cannot be turned back into the edit key, and only
// returns the timeline plus the event basics (no email, phone or notes).
function timelineViewKey_(key) {
  return Utilities.base64EncodeWebSafe(Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, 'timeline:' + key, Utilities.Charset.UTF_8))
    .replace(/=+$/, '').slice(0, 24);
}

function timelineView_(v) {
  if (!/^[A-Za-z0-9_-]{24}$/.test(v || '')) return {ok: false, error: 'not found'};
  var events = eventRows_();
  for (var i = 0; i < events.length; i++) {
    var ev = events[i];
    if (timelineViewKey_(ev.key) !== v) continue;
    var out = {couple: ev.couple, date: ymd_(ev.date), venue: ev.venue, start: str_(ev.start), end: str_(ev.end),
      type: ev.type, band: ev.band, sections: {}};
    dataRows_(ev.key).forEach(function (r) {
      if (r.section !== 'timeline' && r.section !== 'form') return;
      var data = null;
      try { data = JSON.parse(r.json || 'null'); } catch (err) {}
      if (r.section === 'form') {
        // Only the song and people for each reception moment, never contact details.
        var moments = {};
        Object.keys(data || {}).forEach(function (id) {
          var m = data[id];
          if (m && typeof m === 'object' && !Array.isArray(m) && 'on' in m) moments[id] = {on: !!m.on, who: m.who || '', song: m.song || ''};
        });
        data = moments;
      }
      out.sections[r.section] = {data: data, updated: r.updated ? new Date(r.updated).toISOString() : '', complete: r.complete === true || r.complete === 'TRUE'};
    });
    return {ok: true, event: out};
  }
  return {ok: false, error: 'not found'};
}

/* ---------- guest request link ---------- */

/**
 * Public id for an event's guest request page. It is derived from the private
 * key one way, so the guest link (printed on table QR codes) never reveals the
 * couple's planner link.
 */
function guestId_(key) {
  var d = Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, 'guest:' + key, Utilities.Charset.UTF_8);
  return Utilities.base64EncodeWebSafe(d).replace(/=+$/, '').slice(0, 16);
}

/**
 * What the guest page needs: the couple's Do Not Play songs (so guests can't
 * request them) and whether requests are closed (the day after the event).
 * Nothing private: no names beyond the couple, no contact details.
 */
function guestInfo_(g) {
  if (!g || !/^[A-Za-z0-9_-]{16}$/.test(g)) return {ok: false, error: 'not found'};
  var all = eventRows_(), ev = null;
  for (var i = 0; i < all.length; i++) if (guestId_(all[i].key) === g) { ev = all[i]; break; }
  if (!ev) return {ok: false, error: 'not found'};
  var dnp = [];
  dataRows_(ev.key).forEach(function (r) {
    if (r.section !== 'music') return;
    try {
      var m = JSON.parse(r.json || 'null');
      ((m && m.lists && m.lists.dnp) || []).forEach(function (s) { if (s && s.t) dnp.push({t: String(s.t), a: String(s.a || '')}); });
    } catch (err) {}
  });
  var date = ymd_(ev.date);
  // guestCloseDays 0 (default): open through the wedding day. N: closes N days before the date.
  var n = Math.max(0, Number(ev.guestCloseDays) || 0), today = ymd_(new Date()), closeAt = toDate_(date);
  if (closeAt) closeAt.setDate(closeAt.getDate() - n);
  var closed = String(ev.status).toLowerCase() === 'cancelled' || (closeAt ? (n > 0 ? today >= ymd_(closeAt) : today > date) : false);
  return {ok: true, couple: String(ev.couple || ''), date: date, closed: closed, dnp: dnp};
}

/* ---------- admin ---------- */

function admin_(p) {
  var want = PropertiesService.getScriptProperties().getProperty('ADMIN_KEY');
  if (!want || want.length < 16 || p.admin !== want) throw new Error('not allowed');
}

function adminList_() {
  var events = eventRows_();
  var data = sheet_().getSheetByName(DATA_TAB).getDataRange().getValues().slice(1);
  var unread = unreadCounts_();
  var prog = {};
  data.forEach(function (r) {
    var k = r[0];
    prog[k] = prog[k] || {};
    prog[k][r[1]] = {started: true, complete: r[4] === true || r[4] === 'TRUE', updated: r[3] ? new Date(r[3]).toISOString() : ''};
  });
  return {ok: true, events: events.map(function (ev) {
    return {key: ev.key, couple: ev.couple, date: ymd_(ev.date), venue: ev.venue, type: ev.type, status: ev.status,
      email: ev.email, band: ev.band, guestId: guestId_(ev.key), lockout: lockoutDate_(ev), locked: isLocked_(ev), progress: prog[ev.key] || {}, unread: unread[ev.key] || 0};
  })};
}

function adminCreate_(e) {
  if (!e.couple || !e.date) return {ok: false, error: 'couple and date are required'};
  var lock = LockService.getScriptLock();
  lock.waitLock(10000);
  try {
    var key = newKey_();
    var row = EVENT_COLS.map(function (c) {
      if (c === 'key') return key;
      if (c === 'created') return new Date();
      if (c === 'status') return e.status || 'Booked';
      if (c === 'type') return e.type || 'Wedding';
      if (c === 'lockoutDays') return e.lockoutDays === undefined || e.lockoutDays === '' ? 0 : Number(e.lockoutDays);
      if (c === 'guestCloseDays') return Math.max(0, Number(e.guestCloseDays) || 0);
      return clean_(e[c]);
    });
    sheet_().getSheetByName(EVENTS_TAB).appendRow(row);
    return {ok: true, key: key, guestId: guestId_(key)};
  } finally {
    lock.releaseLock();
  }
}

function adminUpdate_(key, e) {
  var lock = LockService.getScriptLock();
  lock.waitLock(10000);
  try {
    var sh = sheet_().getSheetByName(EVENTS_TAB);
    var vals = sh.getDataRange().getValues();
    var head = vals[0];
    for (var i = 1; i < vals.length; i++) {
      if (vals[i][0] !== key) continue;
      Object.keys(e).forEach(function (c) {
        var col = head.indexOf(c);
        if (col > 1) vals[i][col] = c === 'lockoutDays' ? Number(e[c]) : c === 'guestCloseDays' ? Math.max(0, Number(e[c]) || 0) : clean_(e[c]);
      });
      sh.getRange(i + 1, 1, 1, head.length).setValues([vals[i]]);
      return {ok: true};
    }
    return {ok: false, error: 'not found'};
  } finally {
    lock.releaseLock();
  }
}

/* ---------- emails ---------- */

var SECTION_NAMES = {form: 'planning form', timeline: 'timeline', music: 'music lists'};

/** Run once from the editor to send emails every morning around 9. */
function installDailyTrigger() {
  ScriptApp.getProjectTriggers().forEach(function (t) {
    if (t.getHandlerFunction() === 'dailyEmails') ScriptApp.deleteTrigger(t);
  });
  ScriptApp.newTrigger('dailyEmails').timeBased().everyDays(1).atHour(9).create();
}

/**
 * Daily: welcome email once per booked event, reminders while planning is
 * unfinished (45, 14 and 3 days before the lockout date), and a thank-you the
 * day after the event. Every send is written to the Plan Email Log tab so
 * nothing goes twice. With EMAILS_ON not set to yes, it only logs what it
 * would have sent ("dry run").
 */
function dailyEmails() {
  var sent = {};
  sheet_().getSheetByName(LOG_TAB).getDataRange().getValues().slice(1).forEach(function (r) { sent[r[0] + '|' + r[1]] = true; });
  var today = toDate_(ymd_(new Date()));
  var done = completion_();
  eventRows_().forEach(function (ev) {
    if (!ev.email || String(ev.status).toLowerCase() !== 'booked') return;
    var date = toDate_(ymd_(ev.date));
    var lockout = toDate_(lockoutDate_(ev));
    if (!date) return;
    var toEvent = Math.round((date - today) / 864e5);
    var toLock = lockout ? Math.round((lockout - today) / 864e5) : toEvent;
    var finished = done[ev.key] === 3;
    var kind = null;
    if (toEvent === -1 || toEvent === -2) kind = 'thanks';
    else if (toEvent > 0 && !sent[ev.key + '|welcome']) kind = 'welcome';
    else if (toLock >= 0 && !finished) {
      if (toLock <= 3) kind = 'remind3';
      else if (toLock <= 14) kind = 'remind14';
      else if (toLock <= 45) kind = 'remind45';
    }
    if (kind && !sent[ev.key + '|' + kind]) sendClient_(ev, kind, toLock);
  });
}

function sendClient_(ev, kind, toLock) {
  var props = PropertiesService.getScriptProperties();
  var link = planLink_(ev);
  var name = String(ev.couple || 'there');
  var by = fmtLong_(lockoutDate_(ev));
  var review = props.getProperty('REVIEW_LINK') || '';
  var subj, lines;
  if (kind === 'welcome') {
    subj = 'Your event planner is ready';
    lines = ['Hi ' + name + ',', 'We are so excited for ' + fmtLong_(ymd_(ev.date)) + '! Your private event planner is ready. It has three short steps: the planning form, your timeline and your music.',
      'Open your planner: ' + link, 'It saves as you go, so you can come back anytime. Please finish by ' + by + '.', 'Keep this link private; anyone with it can see your plans.'];
  } else if (kind === 'thanks') {
    subj = 'Thank you!';
    lines = ['Hi ' + name + ',', 'Thank you for letting us be part of your celebration. We hope you had an amazing night.'];
    if (review) lines.push('If you have a minute, a review means the world to a small business like ours: ' + review);
  } else {
    subj = toLock <= 3 ? 'Final reminder: your event details are due soon' : 'Reminder: finish your event planner';
    lines = ['Hi ' + name + ',', 'Just a reminder to finish your event planner by ' + by + '. Here is what is still open: ' + openSections_(ev.key).join(', ') + '.',
      'Open your planner: ' + link];
  }
  mail_(ev.key, kind, String(ev.email), subj, lines);
}

function notifyComplete_(key, section) {
  var to = PropertiesService.getScriptProperties().getProperty('NOTIFY_EMAIL');
  var ev = findEvent_(key);
  if (!to || !ev) return;
  var left = openSections_(key);
  mail_(key, 'done-' + section, to, ev.couple + ' finished their ' + SECTION_NAMES[section],
    [ev.couple + ' (' + fmtLong_(ymd_(ev.date)) + ') marked their ' + SECTION_NAMES[section] + ' complete.',
      left.length ? 'Still open: ' + left.join(', ') + '.' : 'Everything is complete. Print the event packet from the admin page.']);
}

function mail_(key, kind, to, subject, lines) {
  var props = PropertiesService.getScriptProperties();
  var live = props.getProperty('EMAILS_ON') === 'yes';
  var result = 'dry run';
  if (live) {
    var html = lines.map(function (l) {
      var safe = String(l).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
      return '<p>' + safe.replace(/(https:\/\/[^\s]+)/g, '<a href="$1">$1</a>') + '</p>';
    }).join('');
    MailApp.sendEmail({to: to, subject: subject, body: lines.join('\n\n'), htmlBody: html, name: props.getProperty('FROM_NAME') || 'Booyah!'});
    result = 'sent';
  }
  sheet_().getSheetByName(LOG_TAB).appendRow([key, kind, new Date(), to, result]);
}

function completion_() {
  var out = {};
  sheet_().getSheetByName(DATA_TAB).getDataRange().getValues().slice(1).forEach(function (r) {
    if (r[4] === true || r[4] === 'TRUE') out[r[0]] = (out[r[0]] || 0) + 1;
  });
  return out;
}

function openSections_(key) {
  var done = {};
  dataRows_(key).forEach(function (r) { if (r.complete === true || r.complete === 'TRUE') done[r.section] = true; });
  return SECTIONS.filter(function (s) { return !done[s]; }).map(function (s) { return SECTION_NAMES[s]; });
}

function planLink_(ev) {
  var base = PropertiesService.getScriptProperties().getProperty('PLAN_URL') || 'https://stevesig718-cloud.github.io/encore-requests/';
  if (base.slice(-1) !== '/') base += '/';
  return base + 'plan.html?k=' + encodeURIComponent(ev.key) + (ev.band ? '&b=' + encodeURIComponent(ev.band) : '');
}

function fmtLong_(ymd) {
  var d = toDate_(ymd);
  return d ? Utilities.formatDate(d, Session.getScriptTimeZone(), 'EEEE, MMMM d') : String(ymd || '');
}

/* ---------- helpers ---------- */

function sheet_() {
  var id = PropertiesService.getScriptProperties().getProperty('SHEET_ID');
  if (!id) throw new Error('SHEET_ID script property is not set');
  return SpreadsheetApp.openById(id);
}

function ensureTab_(ss, name, cols) {
  var sh = ss.getSheetByName(name);
  if (!sh) {
    sh = ss.insertSheet(name);
    sh.appendRow(cols);
    sh.setFrozenRows(1);
  } else {
    // Add any new columns to the end of an existing tab (never removes or moves anything).
    var head = sh.getRange(1, 1, 1, Math.max(1, sh.getLastColumn())).getValues()[0];
    cols.forEach(function (c) { if (head.indexOf(c) < 0) { head.push(c); sh.getRange(1, head.length).setValue(c); } });
  }
  return sh;
}

function eventRows_() {
  var vals = sheet_().getSheetByName(EVENTS_TAB).getDataRange().getValues();
  var head = vals[0];
  return vals.slice(1).filter(function (r) { return r[0]; }).map(function (r) {
    var o = {};
    head.forEach(function (h, i) { o[h] = r[i]; });
    return o;
  });
}

function findEvent_(key) {
  if (!key || !/^[A-Za-z0-9_-]{20,}$/.test(key)) return null;
  var all = eventRows_();
  for (var i = 0; i < all.length; i++) if (all[i].key === key) return all[i];
  return null;
}

function dataRows_(key) {
  var vals = sheet_().getSheetByName(DATA_TAB).getDataRange().getValues().slice(1);
  return vals.filter(function (r) { return r[0] === key; }).map(function (r) {
    return {section: r[1], json: r[2], updated: r[3], complete: r[4]};
  });
}

function lockoutDate_(ev) {
  var d = toDate_(ev.date);
  if (!d) return '';
  var days = ev.lockoutDays === '' || ev.lockoutDays === null || ev.lockoutDays === undefined ? 0 : Number(ev.lockoutDays);
  d.setDate(d.getDate() - days);
  return ymd_(d);
}

function isLocked_(ev) {
  var lo = lockoutDate_(ev);
  if (!lo) return false;
  return ymd_(new Date()) > lo;
}

function toDate_(v) {
  if (v instanceof Date) return new Date(v.getTime());
  if (typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v)) {
    var p = v.split('-');
    return new Date(Number(p[0]), Number(p[1]) - 1, Number(p[2]));
  }
  return null;
}

function ymd_(v) {
  var d = toDate_(v);
  if (!d) return str_(v);
  return Utilities.formatDate(d, Session.getScriptTimeZone(), 'yyyy-MM-dd');
}

function str_(v) {
  if (v instanceof Date) return Utilities.formatDate(v, Session.getScriptTimeZone(), 'HH:mm');
  return v === null || v === undefined ? '' : String(v);
}

function clean_(v) {
  var s = v === null || v === undefined ? '' : String(v).slice(0, 2000);
  // Stop Sheets from treating client text as a formula.
  return /^[=+\-@]/.test(s) ? "'" + s : s;
}

function unclean_(v) {
  var s = v === null || v === undefined ? '' : String(v);
  return /^'[=+\-@]/.test(s) ? s.slice(1) : s;
}

function newKey_() {
  var raw = Utilities.getUuid() + Utilities.getUuid();
  return Utilities.base64EncodeWebSafe(Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, raw)).replace(/=+$/, '').slice(0, 32);
}

function out_(o) {
  return ContentService.createTextOutput(JSON.stringify(o)).setMimeType(ContentService.MimeType.JSON);
}
