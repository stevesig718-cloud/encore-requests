/**
 * Encore Plan, Phase 2: contracts with e-signatures, payments and balances
 * (Stripe), Instant Quote + availability checker, and post-event surveys.
 *
 * Add this file to the SAME Apps Script project as the Plan back end
 * (File > New > Script, name it Business, paste). It is not part of the live
 * song request script and changes nothing there. It adds four new tabs to the
 * Encore Sheet and never deletes or moves anything:
 *   Plan Contracts  one row per event: price, deposit, due dates, the frozen
 *                   contract text, both signatures
 *   Plan Payments   every payment (Stripe or recorded by hand). Rows are never
 *                   deleted; a mistake is marked "void".
 *   Plan Leads      Instant Quote requests from the website
 *   Plan Surveys    post-event survey answers
 *
 * Steve's steps (see plan/BUSINESS.md):
 *   1. Run setupBusiness() once (adds the tabs above).
 *   2. Script properties (all optional until you use that piece):
 *        STRIPE_SECRET_KEY  sk_test_... from Stripe (Developers > API keys).
 *                           A live key (sk_live_...) is refused unless
 *                           STRIPE_LIVE is set to "yes".
 *        STRIPE_LIVE        "yes" only when you are ready for real money.
 *        MAX_EVENTS_PER_DAY how many gigs one date can hold (default 1)
 *        AVAIL_CALENDAR_ID  optional Google Calendar whose events also block
 *                           a date for the availability checker
 *        SURVEY_DAYS_AFTER  days after the event to send the survey (default 2)
 *        BALANCE_REMIND_DAYS days before the balance due date to send a
 *                           payment reminder (default 7)
 *      It also uses SHEET_ID, PLAN_URL, NOTIFY_EMAIL, FROM_NAME and EMAILS_ON
 *      from the Plan back end. With EMAILS_ON not "yes", emails are only
 *      written to the Plan Email Log tab as "dry run".
 *   3. Run installBusinessTriggers() once: an hourly Stripe check and a daily
 *      survey + balance reminder run.
 */

var CONTRACTS_TAB = 'Plan Contracts';
var CONTRACT_COLS = ['key', 'package', 'total', 'deposit', 'depositDue', 'balanceDue', 'terms', 'status',
  'title', 'text', 'hash', 'sentAt', 'clientName', 'clientSig', 'clientSignedAt', 'clientAgent',
  'djName', 'djSig', 'djSignedAt', 'updated'];
var PAYMENTS_TAB = 'Plan Payments';
var PAYMENT_COLS = ['id', 'key', 'at', 'amount', 'method', 'status', 'kind', 'stripeSession', 'stripeIntent', 'note', 'updated'];
var LEADS_TAB = 'Plan Leads';
var LEAD_COLS = ['id', 'created', 'status', 'name', 'email', 'phone', 'date', 'type', 'hours', 'venue', 'guests',
  'addons', 'estimate', 'available', 'message', 'eventKey', 'updated'];
var SURVEYS_TAB = 'Plan Surveys';
var SURVEY_COLS = ['key', 'at', 'rating', 'answers', 'name'];

var MAX_SIG = 40000;     // a downscaled signature PNG is usually 3-10 KB
var MAX_CONTRACT = 45000; // Sheet cell limit is 50,000 characters
var OPEN_PAY = ['pending', 'processing'];

function setupBusiness() {
  var ss = sheet_();
  ensureTab_(ss, CONTRACTS_TAB, CONTRACT_COLS);
  ensureTab_(ss, PAYMENTS_TAB, PAYMENT_COLS);
  ensureTab_(ss, LEADS_TAB, LEAD_COLS);
  ensureTab_(ss, SURVEYS_TAB, SURVEY_COLS);
  ensureTab_(ss, LOG_TAB, LOG_COLS);
}

/** Run once: hourly Stripe check, daily survey + balance emails. */
function installBusinessTriggers() {
  ScriptApp.getProjectTriggers().forEach(function (t) {
    var f = t.getHandlerFunction();
    if (f === 'hourlyPayments' || f === 'dailyBusiness') ScriptApp.deleteTrigger(t);
  });
  ScriptApp.newTrigger('hourlyPayments').timeBased().everyHours(1).create();
  ScriptApp.newTrigger('dailyBusiness').timeBased().everyDays(1).atHour(10).create();
}

/** Called from handle_() in Code.gs for every action it does not know. */
function business_(p) {
  switch (p.a) {
    // public (website)
    case 'avail': return availability_(p.date);
    case 'quote.request': return quoteRequest_(p.lead || {});
    // client (needs the event's private key)
    case 'money': return money_(p.k, false);
    case 'contract': return contractForClient_(p.k);
    case 'contract.sign': return contractSign_(p);
    case 'pay.start': return payStart_(p.k, p.amount, p.kind);
    case 'pay.confirm': return payConfirm_(p.k, p.session);
    case 'survey': return surveyGet_(p.k);
    case 'survey.save': return surveySave_(p);
    // admin
    case 'admin.money.list': admin_(p); return moneyList_();
    case 'admin.money': admin_(p); return money_(p.k, true);
    case 'admin.terms': admin_(p); return termsSave_(p.k, p.terms || {});
    case 'admin.contract.send': admin_(p); return contractSend_(p.k, p.title, p.text, p.email === true);
    case 'admin.contract.countersign': admin_(p); return contractCountersign_(p.k, p.name, p.sig);
    case 'admin.payment.add': admin_(p); return paymentAdd_(p.k, p.payment || {});
    case 'admin.payment.void': admin_(p); return paymentVoid_(p.id, p.note);
    case 'admin.leads': admin_(p); return {ok: true, leads: rows_(LEADS_TAB).reverse()};
    case 'admin.lead.update': admin_(p); return leadUpdate_(p.id, p.lead || {});
    case 'admin.surveys': admin_(p); return surveysList_();
    default: return {ok: false, error: 'unknown action'};
  }
}

/* ---------- availability + Instant Quote (public) ---------- */

function availability_(date) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date || '')) return {ok: false, error: 'bad date'};
  var today = ymd_(new Date());
  if (date < today) return {ok: true, date: date, available: false, reason: 'past'};
  var cache = CacheService.getScriptCache();
  var hit = cache.get('avail:' + date);
  if (hit) return {ok: true, date: date, available: hit === '1'};
  var max = Number(prop_('MAX_EVENTS_PER_DAY')) || 1;
  var n = eventRows_().filter(function (ev) {
    var s = String(ev.status || '').toLowerCase();
    return ymd_(ev.date) === date && s !== 'cancelled' && s !== 'lead';
  }).length;
  var calId = prop_('AVAIL_CALENDAR_ID');
  if (calId) {
    try {
      var cal = CalendarApp.getCalendarById(calId);
      if (cal) n += cal.getEventsForDay(toDate_(date)).length;
    } catch (err) { /* calendar not reachable: fall back to the Sheet only */ }
  }
  var ok = n < max;
  cache.put('avail:' + date, ok ? '1' : '0', 600);
  // Only yes/no leaves the server: never who is booked or where.
  return {ok: true, date: date, available: ok};
}

function quoteRequest_(l) {
  if (l.website) return {ok: true}; // honeypot field filled in: a bot. Pretend it worked.
  if (!l.name || !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(l.email || '') || !/^\d{4}-\d{2}-\d{2}$/.test(l.date || '')) {
    return {ok: false, error: 'name, email and date are required'};
  }
  // Simple flood guard: at most 20 requests a minute across the whole site.
  var cache = CacheService.getScriptCache();
  var bucket = 'qr:' + Math.floor(Date.now() / 60000);
  var count = Number(cache.get(bucket) || 0);
  if (count >= 20) return {ok: false, error: 'busy, try again in a minute'};
  cache.put(bucket, String(count + 1), 120);

  var avail = availability_(l.date);
  var id = 'L' + newKey_().slice(0, 10);
  var now = new Date();
  var row = LEAD_COLS.map(function (c) {
    if (c === 'id') return id;
    if (c === 'created' || c === 'updated') return now;
    if (c === 'status') return 'New';
    if (c === 'addons') return clean_(JSON.stringify(Array.isArray(l.addons) ? l.addons.slice(0, 30) : []));
    if (c === 'estimate') return Math.max(0, Math.round(Number(l.estimate) || 0)); // cents; what the page showed
    if (c === 'available') return avail.ok && avail.available ? 'yes' : 'no';
    if (c === 'eventKey') return '';
    return clean_(l[c]);
  });
  var lock = LockService.getScriptLock();
  lock.waitLock(10000);
  try { sheet_().getSheetByName(LEADS_TAB).appendRow(row); } finally { lock.releaseLock(); }
  var to = prop_('NOTIFY_EMAIL');
  if (to) {
    try {
      mail_(id, 'lead', to, 'New quote request: ' + clean_(l.name) + ', ' + fmtLong_(l.date), [
        clean_(l.name) + ' asked for ' + (l.type || 'an event') + ' on ' + fmtLong_(l.date) + (l.venue ? ' at ' + clean_(l.venue) : '') + '.',
        'Estimate shown: ' + money$(Number(l.estimate) || 0) + '. Date open: ' + (avail.available ? 'yes' : 'no') + '.',
        'Email: ' + clean_(l.email) + (l.phone ? '  Phone: ' + clean_(l.phone) : ''),
        l.message ? 'Message: ' + clean_(l.message) : '',
        'See all leads: ' + siteBase_() + 'plan/business.html#leads'
      ].filter(String));
    } catch (err) { /* never lose the lead because of email */ }
  }
  return {ok: true, id: id, available: avail.ok && avail.available};
}

function leadUpdate_(id, l) {
  return updateRow_(LEADS_TAB, 'id', id, l, ['status', 'eventKey', 'message']);
}

/* ---------- money: terms, balance, payments ---------- */

function termsSave_(key, t) {
  if (!findEvent_(key)) return {ok: false, error: 'not found'};
  var vals = {};
  ['total', 'deposit'].forEach(function (c) { if (t[c] !== undefined) vals[c] = Math.max(0, Math.round(Number(t[c]) || 0)); });
  ['depositDue', 'balanceDue'].forEach(function (c) { if (t[c] !== undefined) vals[c] = /^\d{4}-\d{2}-\d{2}$/.test(t[c]) ? t[c] : ''; });
  ['package', 'terms'].forEach(function (c) { if (t[c] !== undefined) vals[c] = clean_(t[c]); });
  if (vals.deposit !== undefined && vals.total !== undefined && vals.deposit > vals.total) return {ok: false, error: 'deposit is more than the total'};
  upsertContract_(key, vals);
  return {ok: true};
}

function money_(key, full) {
  var ev = findEvent_(key);
  if (!ev) return {ok: false, error: 'not found'};
  try { reconcile_(key); } catch (err) { /* show what we have if Stripe is slow */ }
  var c = contractRow_(key) || {};
  var pays = payments_(key);
  var paid = 0, processing = 0;
  pays.forEach(function (x) {
    if (x.status === 'paid') paid += Number(x.amount) || 0;
    if (x.status === 'processing') processing += Number(x.amount) || 0;
  });
  var total = Number(c.total) || 0, deposit = Number(c.deposit) || 0;
  var out = {
    ok: true,
    couple: ev.couple, date: ymd_(ev.date), venue: ev.venue, type: ev.type, band: ev.band,
    package: c.package || '', total: total, deposit: deposit,
    depositDue: ymd_(c.depositDue), balanceDue: ymd_(c.balanceDue),
    paid: paid, processing: processing, balance: Math.max(0, total - paid - processing),
    depositPaid: deposit > 0 && paid + processing >= deposit,
    contract: contractStatus_(c),
    stripeOn: !!stripeKey_(),
    payments: pays.filter(function (x) { return full || x.status !== 'void' && x.status !== 'expired'; }).map(function (x) {
      var o = {at: x.at ? new Date(x.at).toISOString() : '', amount: Number(x.amount) || 0, method: x.method, status: x.status, kind: x.kind};
      if (full) { o.id = x.id; o.note = x.note; }
      return o;
    })
  };
  if (full) { out.terms = c.terms || ''; out.email = ev.email; out.status = ev.status; }
  return out;
}

function moneyList_() {
  var contracts = {};
  rows_(CONTRACTS_TAB).forEach(function (c) { contracts[c.key] = c; });
  var sums = {};
  rows_(PAYMENTS_TAB).forEach(function (x) {
    var s = sums[x.key] = sums[x.key] || {paid: 0, processing: 0};
    if (x.status === 'paid') s.paid += Number(x.amount) || 0;
    if (x.status === 'processing') s.processing += Number(x.amount) || 0;
  });
  return {ok: true, events: eventRows_().map(function (ev) {
    var c = contracts[ev.key] || {}, s = sums[ev.key] || {paid: 0, processing: 0};
    var total = Number(c.total) || 0;
    return {key: ev.key, couple: ev.couple, date: ymd_(ev.date), status: ev.status, type: ev.type,
      total: total, deposit: Number(c.deposit) || 0, paid: s.paid, processing: s.processing,
      balance: Math.max(0, total - s.paid - s.processing), balanceDue: ymd_(c.balanceDue), contract: contractStatus_(c)};
  })};
}

function paymentAdd_(key, x) {
  if (!findEvent_(key)) return {ok: false, error: 'not found'};
  var amount = Math.round(Number(x.amount) || 0);
  if (amount <= 0) return {ok: false, error: 'amount must be more than 0'};
  var method = ['cash', 'check', 'venmo', 'zelle', 'paypal', 'card', 'other'].indexOf(x.method) >= 0 ? x.method : 'other';
  var at = /^\d{4}-\d{2}-\d{2}$/.test(x.date || '') ? toDate_(x.date) : new Date();
  appendPayment_({key: key, at: at, amount: amount, method: method, status: 'paid', kind: clean_(x.kind || 'payment'), note: clean_(x.note)});
  return {ok: true};
}

function paymentVoid_(id, note) {
  return updateRow_(PAYMENTS_TAB, 'id', id, {status: 'void', note: 'VOID ' + new Date().toISOString().slice(0, 10) + (note ? ': ' + note : '')}, ['status', 'note']);
}

/* ---------- Stripe ---------- */

function stripeKey_() {
  var k = prop_('STRIPE_SECRET_KEY') || '';
  if (/^sk_live_/.test(k) && prop_('STRIPE_LIVE') !== 'yes') return '';
  return /^(sk|rk)_(test|live)_/.test(k) ? k : '';
}

function stripe_(method, path, params, idem) {
  var key = stripeKey_();
  if (!key) throw new Error('online payments are not turned on yet');
  var opts = {method: method, muteHttpExceptions: true, headers: {Authorization: 'Bearer ' + key}};
  if (idem) opts.headers['Idempotency-Key'] = idem;
  var url = 'https://api.stripe.com/v1/' + path;
  if (params) {
    var q = Object.keys(params).map(function (k) { return encodeURIComponent(k) + '=' + encodeURIComponent(params[k]); }).join('&');
    if (method === 'get') url += '?' + q; else { opts.payload = q; opts.contentType = 'application/x-www-form-urlencoded'; }
  }
  var r = UrlFetchApp.fetch(url, opts);
  var body = JSON.parse(r.getContentText() || '{}');
  if (r.getResponseCode() >= 300) throw new Error('Stripe: ' + (body.error && body.error.message || r.getResponseCode()));
  return body;
}

/** Public reference Stripe sees instead of the private event key. */
function payRef_(key) {
  return Utilities.base64EncodeWebSafe(Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, 'pay:' + key, Utilities.Charset.UTF_8)).slice(0, 16);
}

function payStart_(key, amount, kind) {
  var m = money_(key, false);
  if (!m.ok) return m;
  if (!m.stripeOn) return {ok: false, error: 'online payments are not turned on yet'};
  if (m.contract === 'sent') return {ok: false, error: 'please sign your contract first'};
  if (m.total <= 0) return {ok: false, error: 'no price set yet'};
  amount = Math.round(Number(amount) || 0);
  if (amount < 100) return {ok: false, error: 'the smallest payment is $1'};
  if (amount > m.balance) return {ok: false, error: 'that is more than the balance'};
  var ev = findEvent_(key);
  var base = siteBase_() + 'plan/pay.html?event=' + encodeURIComponent(key);
  var label = (kind === 'deposit' ? 'Deposit' : kind === 'balance' ? 'Balance' : 'Payment') + ': ' + (ev.couple || 'Event') + ', ' + fmtLong_(ymd_(ev.date));
  var id = 'P' + newKey_().slice(0, 12);
  var params = {
    mode: 'payment',
    'line_items[0][quantity]': 1,
    'line_items[0][price_data][currency]': 'usd',
    'line_items[0][price_data][unit_amount]': amount,
    'line_items[0][price_data][product_data][name]': label.slice(0, 120),
    success_url: base + '&session={CHECKOUT_SESSION_ID}',
    cancel_url: base + '&cancelled=1',
    client_reference_id: payRef_(key),
    'metadata[ref]': payRef_(key),
    'metadata[payment]': id,
    'payment_intent_data[metadata][ref]': payRef_(key),
    'payment_intent_data[description]': label.slice(0, 200)
  };
  if (/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(String(ev.email || '').split(/[,;\s]/)[0])) params.customer_email = String(ev.email).split(/[,;\s]/)[0];
  var s = stripe_('post', 'checkout/sessions', params, id);
  appendPayment_({id: id, key: key, at: new Date(), amount: amount, method: 'stripe', status: 'pending', kind: kind === 'deposit' || kind === 'balance' ? kind : 'payment', stripeSession: s.id});
  return {ok: true, url: s.url};
}

function payConfirm_(key, session) {
  if (!/^cs_[A-Za-z0-9_]+$/.test(session || '')) return {ok: false, error: 'bad session'};
  var row = rows_(PAYMENTS_TAB).filter(function (x) { return x.key === key && x.stripeSession === session; })[0];
  if (!row) return {ok: false, error: 'not found'};
  var status = checkSession_(row);
  return {ok: true, status: status};
}

/** Look up open Stripe payments for one event (or all events when key is empty). */
function reconcile_(key) {
  if (!stripeKey_()) return;
  rows_(PAYMENTS_TAB).forEach(function (x) {
    if (x.method !== 'stripe' || OPEN_PAY.indexOf(x.status) < 0) return;
    if (key && x.key !== key) return;
    try { checkSession_(x); } catch (err) { /* try again next time */ }
  });
}

function checkSession_(row) {
  if (OPEN_PAY.indexOf(row.status) < 0) return row.status;
  var s = stripe_('get', 'checkout/sessions/' + row.stripeSession, {'expand[]': 'payment_intent'});
  if (s.metadata && s.metadata.ref !== payRef_(row.key)) throw new Error('session does not match this event');
  var pi = s.payment_intent && typeof s.payment_intent === 'object' ? s.payment_intent : null;
  var status = row.status;
  if (s.payment_status === 'paid' || (pi && pi.status === 'succeeded')) status = 'paid';
  else if (s.status === 'expired') status = 'expired';
  else if (s.status === 'complete' && pi && pi.status === 'processing') status = 'processing'; // bank (ACH) payments take a few days
  else if (s.status === 'complete' && pi && (pi.status === 'requires_payment_method' || pi.status === 'canceled')) status = 'failed';
  if (status !== row.status) {
    var upd = {status: status, stripeIntent: pi ? pi.id : ''};
    if (s.amount_total && Number(s.amount_total) !== Number(row.amount)) upd.amount = Number(s.amount_total);
    updateRow_(PAYMENTS_TAB, 'id', row.id, upd, ['status', 'stripeIntent', 'amount']);
    if (status === 'paid') {
      var to = prop_('NOTIFY_EMAIL'), ev = findEvent_(row.key);
      if (to && ev) {
        try { mail_(row.key, 'paid-' + row.id, to, 'Payment received: ' + ev.couple, [money$(upd.amount || row.amount) + ' ' + (row.kind || 'payment') + ' paid online by ' + ev.couple + ' (' + fmtLong_(ymd_(ev.date)) + ').']); } catch (err) {}
      }
    }
  }
  return status;
}

function hourlyPayments() { reconcile_(''); }

/* ---------- contracts ---------- */

function contractStatus_(c) {
  if (!c || !c.hash) return 'none';
  if (c.clientSignedAt && c.djSignedAt) return 'signed';
  if (c.clientSignedAt) return 'client-signed';
  return 'sent';
}

/** Steve freezes the contract text (rendered on the admin page from the template). */
function contractSend_(key, title, text, email) {
  var ev = findEvent_(key);
  if (!ev) return {ok: false, error: 'not found'};
  text = String(text || '').replace(/^[=+\-@]/, ' $&'); // never let Sheets read it as a formula
  if (text.length < 50) return {ok: false, error: 'contract text is empty'};
  if (text.length > MAX_CONTRACT) return {ok: false, error: 'contract is too long'};
  var c = contractRow_(key) || {};
  if (c.clientSignedAt) return {ok: false, error: 'already signed by the client; it cannot be changed'};
  upsertContract_(key, {title: clean_(title || 'Performance Agreement'), text: text, hash: sha256Hex_(text), sentAt: new Date(), status: 'sent',
    clientName: '', clientSig: '', clientSignedAt: '', clientAgent: '', djName: '', djSig: '', djSignedAt: ''});
  if (email && ev.email) {
    mail_(key, 'contract-' + Date.now(), String(ev.email), 'Your agreement is ready to sign', [
      'Hi ' + (ev.couple || 'there') + ',',
      'Your agreement for ' + fmtLong_(ymd_(ev.date)) + ' is ready. Please read it and sign online (it takes about two minutes):',
      siteBase_() + 'plan/contract.html?event=' + encodeURIComponent(key),
      'Keep this link private.']);
  }
  return {ok: true, hash: sha256Hex_(text)};
}

function contractForClient_(key) {
  var ev = findEvent_(key);
  if (!ev) return {ok: false, error: 'not found'};
  var c = contractRow_(key);
  if (!c || !c.hash) return {ok: true, status: 'none', couple: ev.couple, date: ymd_(ev.date), band: ev.band};
  return {ok: true, status: contractStatus_(c), couple: ev.couple, date: ymd_(ev.date), band: ev.band,
    title: c.title, text: c.text, hash: c.hash, sentAt: iso_(c.sentAt),
    clientName: c.clientName, clientSig: c.clientSig, clientSignedAt: iso_(c.clientSignedAt),
    djName: c.djName, djSig: c.djSig, djSignedAt: iso_(c.djSignedAt)};
}

function contractSign_(p) {
  var lock = LockService.getScriptLock();
  lock.waitLock(10000);
  try {
    var ev = findEvent_(p.k);
    if (!ev) return {ok: false, error: 'not found'};
    var c = contractRow_(p.k);
    if (!c || !c.hash) return {ok: false, error: 'no contract to sign'};
    if (c.clientSignedAt) return {ok: false, error: 'already signed'};
    if (p.hash !== c.hash) return {ok: false, error: 'the contract changed; please reload and read it again'};
    if (p.consent !== true) return {ok: false, error: 'please agree to sign electronically'};
    var name = String(p.name || '').trim();
    if (name.length < 2) return {ok: false, error: 'type your full name'};
    if (!validSig_(p.sig)) return {ok: false, error: 'please draw your signature'};
    upsertContract_(p.k, {clientName: clean_(name).slice(0, 120), clientSig: p.sig, clientSignedAt: new Date(),
      clientAgent: clean_(String(p.agent || '').slice(0, 300)), status: 'client-signed'});
  } finally {
    lock.releaseLock();
  }
  var to = prop_('NOTIFY_EMAIL');
  if (to) { try { mail_(p.k, 'signed-client', to, ev.couple + ' signed their agreement', [ev.couple + ' signed the agreement for ' + fmtLong_(ymd_(ev.date)) + '. Countersign it on the business page: ' + siteBase_() + 'plan/business.html']); } catch (err) {} }
  return {ok: true};
}

function contractCountersign_(key, name, sig) {
  var c = contractRow_(key);
  if (!c || !c.clientSignedAt) return {ok: false, error: 'the client has not signed yet'};
  if (c.djSignedAt) return {ok: false, error: 'already countersigned'};
  name = String(name || '').trim();
  if (name.length < 2) return {ok: false, error: 'type your name'};
  if (sig && !validSig_(sig)) return {ok: false, error: 'bad signature image'};
  upsertContract_(key, {djName: clean_(name).slice(0, 120), djSig: sig || '', djSignedAt: new Date(), status: 'signed'});
  var ev = findEvent_(key);
  if (ev && ev.email) {
    try {
      mail_(key, 'contract-signed', String(ev.email), 'Your signed agreement', [
        'Hi ' + (ev.couple || 'there') + ',', 'Your agreement for ' + fmtLong_(ymd_(ev.date)) + ' is signed by both of us. You can view or print it anytime:',
        siteBase_() + 'plan/contract.html?event=' + encodeURIComponent(key)]);
    } catch (err) {}
  }
  return {ok: true};
}

function validSig_(s) {
  return typeof s === 'string' && s.length <= MAX_SIG && /^data:image\/png;base64,[A-Za-z0-9+\/=]+$/.test(s);
}

/* ---------- surveys ---------- */

function surveyGet_(key) {
  var ev = findEvent_(key);
  if (!ev) return {ok: false, error: 'not found'};
  var mine = rows_(SURVEYS_TAB).filter(function (r) { return r.key === key; })[0];
  var answers = null;
  if (mine) { try { answers = JSON.parse(mine.answers || 'null'); } catch (err) {} }
  return {ok: true, couple: ev.couple, date: ymd_(ev.date), type: ev.type, band: ev.band,
    open: ymd_(new Date()) >= ymd_(ev.date), done: !!mine, rating: mine ? Number(mine.rating) || 0 : 0, answers: answers};
}

function surveySave_(p) {
  var ev = findEvent_(p.k);
  if (!ev) return {ok: false, error: 'not found'};
  if (ymd_(new Date()) < ymd_(ev.date)) return {ok: false, error: 'the survey opens after your event'};
  var rating = Math.round(Number(p.rating) || 0);
  if (rating < 1 || rating > 5) return {ok: false, error: 'pick 1 to 5 stars'};
  var json = JSON.stringify(p.answers || {});
  if (json.length > 20000) return {ok: false, error: 'too long'};
  var vals = {at: new Date(), rating: rating, answers: json, name: clean_(p.name || '').slice(0, 120)};
  var done = updateRow_(SURVEYS_TAB, 'key', p.k, vals, ['at', 'rating', 'answers', 'name']);
  if (!done.ok) sheet_().getSheetByName(SURVEYS_TAB).appendRow(SURVEY_COLS.map(function (c) { return c === 'key' ? p.k : vals[c]; }));
  var to = prop_('NOTIFY_EMAIL');
  if (to) { try { mail_(p.k, 'survey-in', to, 'Survey: ' + rating + ' stars from ' + ev.couple, [ev.couple + ' rated their event ' + rating + ' of 5.', 'See all surveys: ' + siteBase_() + 'plan/business.html#surveys']); } catch (err) {} }
  return {ok: true};
}

function surveysList_() {
  var byKey = {};
  eventRows_().forEach(function (ev) { byKey[ev.key] = ev; });
  return {ok: true, surveys: rows_(SURVEYS_TAB).reverse().map(function (r) {
    var ev = byKey[r.key] || {}, a = null;
    try { a = JSON.parse(String(r.answers || 'null').replace(/^'/, '')); } catch (err) {}
    return {key: r.key, couple: ev.couple || '', date: ymd_(ev.date), at: iso_(r.at), rating: Number(r.rating) || 0, answers: a, name: r.name};
  })};
}

/* ---------- daily emails: survey + balance reminder ---------- */

function dailyBusiness() {
  var sent = {};
  sheet_().getSheetByName(LOG_TAB).getDataRange().getValues().slice(1).forEach(function (r) { sent[r[0] + '|' + r[1]] = true; });
  var today = toDate_(ymd_(new Date()));
  var after = Number(prop_('SURVEY_DAYS_AFTER')) || 2;
  var before = Number(prop_('BALANCE_REMIND_DAYS')) || 7;
  var money = {};
  moneyList_().events.forEach(function (m) { money[m.key] = m; });
  eventRows_().forEach(function (ev) {
    var s = String(ev.status || '').toLowerCase();
    if (!ev.email || s === 'cancelled' || s === 'lead') return;
    var date = toDate_(ymd_(ev.date));
    if (!date) return;
    var since = Math.round((today - date) / 864e5);
    var link = siteBase_() + 'plan/';
    var id = encodeURIComponent(ev.key);
    if (since === after && !sent[ev.key + '|survey']) {
      mail_(ev.key, 'survey', String(ev.email), 'How did we do?', [
        'Hi ' + (ev.couple || 'there') + ',', 'Thank you again for having us! Would you answer four quick questions about your event? It takes a minute and helps us a lot.',
        link + 'survey.html?event=' + id]);
    }
    var m = money[ev.key];
    if (m && m.balance > 0 && m.balanceDue) {
      var due = toDate_(m.balanceDue);
      var toDue = Math.round((due - today) / 864e5);
      if (toDue === before && !sent[ev.key + '|balance-' + m.balanceDue]) {
        mail_(ev.key, 'balance-' + m.balanceDue, String(ev.email), 'Your balance is due ' + fmtLong_(m.balanceDue), [
          'Hi ' + (ev.couple || 'there') + ',', 'A friendly reminder that your remaining balance of ' + money$(m.balance) + ' is due ' + fmtLong_(m.balanceDue) + '.',
          'You can see your payments and pay online here: ' + link + 'pay.html?event=' + id]);
      }
    }
  });
}

/* ---------- small helpers (Code.gs has the shared ones) ---------- */

function prop_(name) { return PropertiesService.getScriptProperties().getProperty(name); }

function siteBase_() {
  var base = prop_('PLAN_URL') || 'https://stevesig718-cloud.github.io/encore-requests/';
  return base.slice(-1) === '/' ? base : base + '/';
}

function money$(cents) { return '$' + (Number(cents || 0) / 100).toFixed(2).replace(/\B(?=(\d{3})+(?!\d))/g, ','); }

/** Like clean_() in Code.gs (no formulas) but without its 2,000-character cut. */
function safe_(v) { var s = v === null || v === undefined ? '' : String(v); return /^[=+\-@]/.test(s) ? "'" + s : s; }

function iso_(v) { return v instanceof Date ? v.toISOString() : (v ? String(v) : ''); }

function sha256Hex_(s) {
  return Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, s, Utilities.Charset.UTF_8)
    .map(function (b) { return ('0' + (b & 255).toString(16)).slice(-2); }).join('');
}

function rows_(tab) {
  var sh = sheet_().getSheetByName(tab);
  if (!sh) throw new Error('Run setupBusiness() first (missing tab ' + tab + ')');
  var vals = sh.getDataRange().getValues();
  var head = vals[0];
  return vals.slice(1).filter(function (r) { return r[0]; }).map(function (r) {
    var o = {};
    head.forEach(function (h, i) { o[h] = r[i]; });
    return o;
  });
}

/** Update only the allowed columns of the row whose `idCol` equals `id`. */
function updateRow_(tab, idCol, id, vals, allowed) {
  if (!id) return {ok: false, error: 'not found'};
  var lock = LockService.getScriptLock();
  lock.waitLock(10000);
  try {
    var sh = sheet_().getSheetByName(tab);
    var all = sh.getDataRange().getValues();
    var head = all[0], col = head.indexOf(idCol), upd = head.indexOf('updated');
    for (var i = 1; i < all.length; i++) {
      if (all[i][col] !== id) continue;
      Object.keys(vals).forEach(function (c) {
        var j = head.indexOf(c);
        if (j >= 0 && allowed.indexOf(c) >= 0) all[i][j] = typeof vals[c] === 'string' ? safe_(vals[c]) : vals[c];
      });
      if (upd >= 0) all[i][upd] = new Date();
      sh.getRange(i + 1, 1, 1, head.length).setValues([all[i]]);
      return {ok: true};
    }
    return {ok: false, error: 'not found'};
  } finally {
    lock.releaseLock();
  }
}

function contractRow_(key) {
  return rows_(CONTRACTS_TAB).filter(function (c) { return c.key === key; })[0] || null;
}

function upsertContract_(key, vals) {
  var lock = LockService.getScriptLock();
  lock.waitLock(10000);
  try {
    var sh = sheet_().getSheetByName(CONTRACTS_TAB);
    var all = sh.getDataRange().getValues();
    var head = all[0];
    vals.updated = new Date();
    for (var i = 1; i < all.length; i++) {
      if (all[i][0] !== key) continue;
      Object.keys(vals).forEach(function (c) { var j = head.indexOf(c); if (j > 0) all[i][j] = vals[c]; });
      sh.getRange(i + 1, 1, 1, head.length).setValues([all[i]]);
      return;
    }
    sh.appendRow(head.map(function (c) { return c === 'key' ? key : vals[c] === undefined ? '' : vals[c]; }));
  } finally {
    lock.releaseLock();
  }
}

function payments_(key) {
  return rows_(PAYMENTS_TAB).filter(function (x) { return x.key === key; });
}

function appendPayment_(x) {
  x.id = x.id || 'P' + newKey_().slice(0, 12);
  x.updated = new Date();
  var lock = LockService.getScriptLock();
  lock.waitLock(10000);
  try {
    sheet_().getSheetByName(PAYMENTS_TAB).appendRow(PAYMENT_COLS.map(function (c) { return x[c] === undefined ? '' : x[c]; }));
  } finally {
    lock.releaseLock();
  }
  return x.id;
}
