/**
 * Encore Live Pay: guests are only charged for songs that get PLAYED.
 *
 * A separate Apps Script web app (its own project, "Encore Live Pay"), so the
 * live request handler is never touched. It keeps one tab, "Live Payments",
 * in the Sheet named by the SHEET_ID property.
 *
 * Two ways a guest can tip with a request:
 *   1. Card / Apple Pay / Google Pay through Stripe. The page asks this script for a
 *      Stripe Checkout link that only AUTHORIZES (holds) the amount
 *      (capture_method=manual). Nothing is charged yet.
 *        Played  -> the hold is captured (the guest is charged).
 *        Skipped -> the hold is cancelled (released). If it was already
 *                   captured, it is refunded.
 *        Never marked -> released by the nightly sweep (releaseStaleHolds).
 *   2. Venmo / Cash App / PayPal ("pay after it's played"). Those apps cannot
 *      hold money, so the guest page shows NO pay button at first. It asks
 *      this script for the request's status and only shows "Pay $X with Venmo"
 *      once the DJ or band marks the song played. Skipped songs never ask.
 *
 * Script Properties (Project Settings > Script Properties). Steve sets the
 * secret ones himself; nobody else should ever see them:
 *   SHEET_ID           the "Encore Guest Requests and Sign-ups" Sheet id
 *   STAGE_KEY          the same private code used in the stage.html link (#k=...)
 *   STRIPE_SECRET_KEY  sk_test_... while testing (sk_live_... only when ready)
 *   STRIPE_LIVE        set to yes only when a live key should really charge
 *   SITE_URL           https://stevesig718-cloud.github.io/encore-requests/
 *   HOLD_HOURS         optional, default 6: unplayed holds older than this are released
 *
 * Endpoints (deployed as a web app, execute as Steve, access: anyone):
 *   GET  ?a=st&ids=g1,g2          -> {ok, items:{id:{st,pay,amt,state}}} (guest status)
 *   POST {a:'reg', id, amt, pay, song, act, ev}            (guest: note a pay-after-played tip)
 *   POST {a:'hold', id, amt, song, act, ev, back}          (guest: get a Stripe hold link)
 *   POST {a:'status', key, id, st}                         (stage: played / skipped / '')
 */

var TAB = 'Live Payments';
var COLS = ['id', 'created', 'act', 'event', 'song', 'amount', 'method', 'session', 'payment_intent', 'state', 'status', 'updated', 'note'];
var MAX_AMT = 500;

/* ---------- web app ---------- */

function doGet(e) {
  var p = (e && e.parameter) || {};
  try {
    if (p.a === 'st') return json_(guestStatus_(String(p.ids || '')));
    if (p.a === 'ping') return json_({ok: true, cards: !!stripeKey_()});
    return json_({ok: false, error: 'unknown'});
  } catch (err) {
    return json_({ok: false, error: String(err.message || err)});
  }
}

function doPost(e) {
  var b = {};
  try { b = JSON.parse((e && e.postData && e.postData.contents) || '{}'); } catch (x) { return json_({ok: false, error: 'bad json'}); }
  var lock = LockService.getScriptLock();
  lock.waitLock(20000);
  try {
    if (b.a === 'reg') return json_(register_(b));
    if (b.a === 'hold') return json_(hold_(b));
    if (b.a === 'status') return json_(setStatus_(b));
    return json_({ok: false, error: 'unknown'});
  } catch (err) {
    return json_({ok: false, error: String(err.message || err)});
  } finally {
    lock.releaseLock();
  }
}

/* ---------- guest side ---------- */

function cleanId_(id) {
  id = String(id || '');
  if (!/^g[a-z0-9]{6,20}$/.test(id)) throw new Error('bad id');
  return id;
}

function cleanAmt_(a) {
  var n = Math.round((+a || 0) * 100) / 100;
  if (!(n >= 1) || n > MAX_AMT) throw new Error('Tip must be between $1 and $' + MAX_AMT + '.');
  return n;
}

function register_(b) {
  var id = cleanId_(b.id), amt = cleanAmt_(b.amt);
  var method = String(b.pay || '').slice(0, 20);
  var sh = sheet_(), r = findRow_(sh, id);
  if (r) return {ok: true};
  append_(sh, {id: id, act: b.act, event: b.ev, song: b.song, amount: amt, method: method, state: 'pay-after-played'});
  return {ok: true};
}

function hold_(b) {
  var id = cleanId_(b.id), amt = cleanAmt_(b.amt);
  if (!stripeKey_()) throw new Error('Card payments are not turned on yet.');
  var site = prop_('SITE_URL') || '';
  var back = String(b.back || '');
  // only send guests back to our own site
  if (!site || back.indexOf(site) !== 0) back = site;
  var sep = back.indexOf('?') < 0 ? '?' : '&';
  var sh = sheet_(), r = findRow_(sh, id);
  if (r) {
    var row = read_(sh, r);
    if (row.session && row.state === 'link') {
      var old = stripe_('get', 'checkout/sessions/' + row.session);
      if (old.status === 'open' && old.url) return {ok: true, url: old.url};
    }
    if (row.state && row.state !== 'link') return {ok: false, error: 'This request already has a payment.'};
  }
  var song = String(b.song || 'Song request').slice(0, 80);
  var act = String(b.act || '').slice(0, 60);
  var s = stripe_('post', 'checkout/sessions', {
    'mode': 'payment',
    'line_items[0][quantity]': 1,
    'line_items[0][price_data][currency]': 'usd',
    'line_items[0][price_data][unit_amount]': Math.round(amt * 100),
    'line_items[0][price_data][product_data][name]': 'Tip with song request: ' + song,
    'line_items[0][price_data][product_data][description]': (act ? act + ' · ' : '') + 'You are only charged if the song is played. Skipped songs are released.',
    'payment_intent_data[capture_method]': 'manual',
    'payment_intent_data[metadata][request_id]': id,
    'payment_intent_data[description]': 'Song request tip' + (act ? ' for ' + act : ''),
    'metadata[request_id]': id,
    'success_url': back + sep + 'held=' + id,
    'cancel_url': back + sep + 'unheld=' + id
  }, r ? null : 'hold-' + id + '-' + Math.round(amt * 100));
  var data = {id: id, act: act, event: b.ev, song: song, amount: amt, method: 'Card', session: s.id, state: 'link'};
  if (r) write_(sh, r, data); else append_(sh, data);
  return {ok: true, url: s.url};
}

function guestStatus_(ids) {
  var want = ids.split(',').filter(function (x) { return /^g[a-z0-9]{6,20}$/.test(x); }).slice(0, 30);
  var out = {};
  if (!want.length) return {ok: true, items: out};
  var sh = sheet_(), all = rows_(sh);
  all.forEach(function (row) {
    if (want.indexOf(row.id) < 0) return;
    if (row.method === 'Card' && row.state === 'link') syncHold_(sh, row);
    out[row.id] = {st: row.status || '', pay: row.method, amt: +row.amount || 0, state: row.state};
  });
  return {ok: true, items: out};
}

/* ---------- stage side ---------- */

function setStatus_(b) {
  var key = prop_('STAGE_KEY');
  if (!key || String(b.key || '') !== key) return {ok: false, error: 'key'};
  var id = cleanId_(b.id), st = String(b.st || '');
  if (['played', 'skipped', ''].indexOf(st) < 0) throw new Error('bad status');
  var sh = sheet_(), r = findRow_(sh, id);
  if (!r) return {ok: true, none: true}; // no tip on this request: nothing to do
  var row = read_(sh, r);
  row.status = st;
  if (row.method === 'Card') settleCard_(row, st);
  write_(sh, r, row);
  return {ok: true, state: row.state};
}

/** Card: played -> capture; skipped -> release (or refund if already captured). */
function settleCard_(row, st) {
  if (!row.session) return;
  var s = stripe_('get', 'checkout/sessions/' + row.session);
  var pi = s.payment_intent ? stripe_('get', 'payment_intents/' + s.payment_intent) : null;
  if (pi) row.payment_intent = pi.id;
  if (st === 'played') {
    if (pi && pi.status === 'requires_capture') {
      stripe_('post', 'payment_intents/' + pi.id + '/capture', {}, 'cap-' + pi.id);
      row.state = 'charged';
    } else if (pi && pi.status === 'succeeded') {
      row.state = 'charged';
    } else {
      row.state = 'not paid'; row.note = 'Guest never finished the card form';
      if (s.status === 'open') stripe_('post', 'checkout/sessions/' + s.id + '/expire', {});
    }
  } else if (st === 'skipped') {
    if (pi && pi.status === 'requires_capture') {
      stripe_('post', 'payment_intents/' + pi.id + '/cancel', {}, 'rel-' + pi.id);
      row.state = 'released';
    } else if (pi && pi.status === 'succeeded') {
      stripe_('post', 'refunds', {payment_intent: pi.id}, 'ref-' + pi.id);
      row.state = 'refunded';
    } else {
      if (s.status === 'open') stripe_('post', 'checkout/sessions/' + s.id + '/expire', {});
      row.state = 'released';
    }
  }
  // '' (back to queue): a hold stays held; a charge stays charged until it is skipped.
}

/** Turn 'link' into 'held' once the guest finishes the card form. */
function syncHold_(sh, row) {
  try {
    var s = stripe_('get', 'checkout/sessions/' + row.session);
    if (s.status === 'complete' && s.payment_intent) {
      row.payment_intent = s.payment_intent; row.state = 'held';
      write_(sh, findRow_(sh, row.id), row);
    }
  } catch (e) { /* show the old state */ }
}

/* ---------- nightly sweep: never-played songs are released ---------- */

/** Run once from the editor: installs the sweep every hour. */
function setupSweep() {
  ScriptApp.getProjectTriggers().forEach(function (t) {
    if (t.getHandlerFunction() === 'releaseStaleHolds') ScriptApp.deleteTrigger(t);
  });
  ScriptApp.newTrigger('releaseStaleHolds').timeBased().everyHours(1).create();
}

function releaseStaleHolds() {
  if (!stripeKey_()) return;
  var hours = +prop_('HOLD_HOURS') || 6;
  var cut = Date.now() - hours * 3600e3;
  var lock = LockService.getScriptLock();
  lock.waitLock(20000);
  try {
    var sh = sheet_();
    rows_(sh).forEach(function (row) {
      if (row.method !== 'Card' || row.status) return;
      if (['link', 'held'].indexOf(row.state) < 0) return;
      if (new Date(row.created).getTime() > cut) return;
      try {
        settleCard_(row, 'skipped');
        row.note = 'Released: never marked played';
        write_(sh, findRow_(sh, row.id), row);
      } catch (e) { /* try again next hour */ }
    });
  } finally { lock.releaseLock(); }
}

/* ---------- Stripe ---------- */

function stripeKey_() {
  var k = prop_('STRIPE_SECRET_KEY') || '';
  if (/^sk_live_/.test(k) && prop_('STRIPE_LIVE') !== 'yes') return '';
  return /^(sk|rk)_(test|live)_/.test(k) ? k : '';
}

function stripe_(method, path, params, idem) {
  var key = stripeKey_();
  if (!key) throw new Error('Card payments are not turned on yet.');
  var opts = {method: method, muteHttpExceptions: true, headers: {Authorization: 'Bearer ' + key}};
  if (idem) opts.headers['Idempotency-Key'] = idem;
  var url = 'https://api.stripe.com/v1/' + path;
  if (params && Object.keys(params).length) {
    var q = Object.keys(params).map(function (k) { return encodeURIComponent(k) + '=' + encodeURIComponent(params[k]); }).join('&');
    if (method === 'get') url += '?' + q; else { opts.payload = q; opts.contentType = 'application/x-www-form-urlencoded'; }
  }
  var r = UrlFetchApp.fetch(url, opts);
  var body = JSON.parse(r.getContentText() || '{}');
  if (r.getResponseCode() >= 300) throw new Error('Stripe: ' + (body.error && body.error.message || r.getResponseCode()));
  return body;
}

/* ---------- Sheet helpers ---------- */

function prop_(k) { return PropertiesService.getScriptProperties().getProperty(k); }

function sheet_() {
  var id = prop_('SHEET_ID');
  if (!id) throw new Error('SHEET_ID is not set');
  var ss = SpreadsheetApp.openById(id);
  var sh = ss.getSheetByName(TAB);
  if (!sh) {
    sh = ss.insertSheet(TAB);
    sh.getRange(1, 1, 1, COLS.length).setValues([COLS]).setFontWeight('bold');
    sh.setFrozenRows(1);
  }
  return sh;
}

function rows_(sh) {
  var n = sh.getLastRow();
  if (n < 2) return [];
  return sh.getRange(2, 1, n - 1, COLS.length).getValues().map(function (v) {
    var o = {};
    COLS.forEach(function (c, i) { o[c] = v[i]; });
    return o;
  });
}

function findRow_(sh, id) {
  var n = sh.getLastRow();
  if (n < 2) return 0;
  var ids = sh.getRange(2, 1, n - 1, 1).getValues();
  for (var i = ids.length - 1; i >= 0; i--) if (ids[i][0] === id) return i + 2;
  return 0;
}

function read_(sh, r) {
  var v = sh.getRange(r, 1, 1, COLS.length).getValues()[0], o = {};
  COLS.forEach(function (c, i) { o[c] = v[i]; });
  return o;
}

function write_(sh, r, o) {
  o.updated = new Date();
  var cur = read_(sh, r);
  sh.getRange(r, 1, 1, COLS.length).setValues([COLS.map(function (c) { return o[c] !== undefined ? safe_(o[c]) : cur[c]; })]);
}

function append_(sh, o) {
  o.created = new Date(); o.updated = o.created;
  sh.appendRow(COLS.map(function (c) { return o[c] !== undefined ? safe_(o[c]) : ''; }));
}

/** Stop guest text from being read as a formula. */
function safe_(v) {
  if (typeof v !== 'string') return v;
  v = v.slice(0, 200);
  return /^[=+\-@]/.test(v) ? "'" + v : v;
}

function json_(o) {
  return ContentService.createTextOutput(JSON.stringify(o)).setMimeType(ContentService.MimeType.JSON);
}
