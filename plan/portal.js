/* Encore Plan shared helpers: event ID, links, back end (real or demo), theme.
   Every plan page loads config.js then this file and uses window.EncorePlan.
   See plan/PORTAL.md for the event ID scheme and the API contract. */
(function () {
  'use strict';
  var CFG = window.ENCORE_PLAN_CONFIG || {};
  var P = new URLSearchParams(location.search);
  var DEMO = !CFG.API || P.get('demo') === '1';
  var DB_KEY = 'encore-plan-demo-v1';
  var ADMIN_STORE = 'encore-plan-admin';
  var SECTIONS = ['form', 'timeline', 'music'];

  /* ---------- event ID ----------
     Real events: 32-character URL-safe random key made by the back end
     (A-Z a-z 0-9 - _). Demo events: "demo-" plus 8 of the same characters.
     Pages accept ?event=ID and, for older links, ?k=ID. */
  var ID_RE = /^(?:[A-Za-z0-9_-]{32}|demo-[A-Za-z0-9_-]{8})$/;
  function validId(id) { return typeof id === 'string' && ID_RE.test(id); }
  function eventId() {
    var id = P.get('event') || P.get('k') || '';
    return validId(id) ? id : '';
  }
  function randomId(n) {
    var abc = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';
    var b = new Uint8Array(n); crypto.getRandomValues(b);
    var s = ''; for (var i = 0; i < n; i++) s += abc[b[i] & 63]; return s;
  }

  /* ---------- links ---------- */
  function base() { return new URL('.', location.href).href; } // .../plan/
  function links(id) {
    var q = '?event=' + encodeURIComponent(id) + (DEMO && P.get('demo') === '1' ? '&demo=1' : '');
    var b = base();
    // Form and music live as tabs in the couple's planner (plan.html), one folder up.
    var planner = new URL('../plan.html', b).href + '?k=' + encodeURIComponent(id) + (DEMO && P.get('demo') === '1' ? '&demo=1' : '');
    return {
      portal: b + 'event.html' + q,
      form: planner + '#form',
      timeline: b + 'timeline.html' + q,
      music: planner + '#music',
      print: b + 'print.html' + q
    };
  }

  /* ---------- demo store (localStorage) ---------- */
  function db() { try { return JSON.parse(localStorage.getItem(DB_KEY)) || {events: {}}; } catch (e) { return {events: {}}; } }
  function saveDb(d) { localStorage.setItem(DB_KEY, JSON.stringify(d)); }
  function ymd(d) { return d.toISOString().slice(0, 10); }
  function addDays(s, n) { var d = new Date(s + 'T12:00:00'); d.setDate(d.getDate() + n); return ymd(d); }
  function seedDemo() {
    var d = db(); if (Object.keys(d.events).length) return d;
    var in120 = new Date(); in120.setDate(in120.getDate() + 120);
    var in40 = new Date(); in40.setDate(in40.getDate() + 40);
    var past = new Date(); past.setDate(past.getDate() - 10);
    [
      {id: 'demo-AlexJrdn', couple: 'Alex & Jordan (demo)', date: ymd(in120), venue: 'The Barn at Oak Hill', start: '17:00', end: '23:00', type: 'Wedding', status: 'Booked', email: 'demo@example.com', sections: {form: {data: {}, complete: false, updated: new Date().toISOString()}}},
      {id: 'demo-SamRiley', couple: 'Sam & Riley (demo)', date: ymd(in40), venue: 'Greensboro Country Club', start: '18:00', end: '23:30', type: 'Wedding', status: 'Booked', email: 'demo2@example.com', sections: {form: {data: {}, complete: true}, timeline: {data: {}, complete: true}, music: {data: {}, complete: false}}},
      {id: 'demo-AcmeHoli', couple: 'Acme Holiday Party (demo)', date: ymd(past), venue: 'Downtown Hall', start: '19:00', end: '23:00', type: 'Corporate', status: 'Done', email: 'demo3@example.com', sections: {}}
    ].forEach(function (e) {
      var id = e.id; delete e.id; e.lockoutDays = 0; e.band = CFG.BAND || 'booyah'; e.guestLink = ''; d.events[id] = e;
    });
    saveDb(d); return d;
  }
  function pub(ev, full) {
    var lockout = addDays(ev.date, -(Number(ev.lockoutDays) || 0));
    var o = {couple: ev.couple, date: ev.date, venue: ev.venue, start: ev.start, end: ev.end, type: ev.type,
      band: ev.band, guestLink: ev.guestLink, lockout: lockout, locked: ymd(new Date()) > lockout, sections: ev.sections || {}};
    if (full) { o.email = ev.email; o.phone = ev.phone; o.status = ev.status; o.notes = ev.notes; o.lockoutDays = ev.lockoutDays; }
    return o;
  }
  function demoCall(b) {
    var d = seedDemo(), ev = d.events[b.k];
    switch (b.a) {
      case 'event': return ev ? {ok: true, event: pub(ev)} : {ok: false, error: 'not found'};
      case 'admin.detail': return ev ? {ok: true, event: pub(ev, true)} : {ok: false, error: 'not found'};
      case 'save':
        if (!ev) return {ok: false, error: 'not found'};
        if (SECTIONS.indexOf(b.section) < 0) return {ok: false, error: 'bad section'};
        if (pub(ev).locked) return {ok: false, error: 'locked'};
        ev.sections = ev.sections || {};
        ev.sections[b.section] = {data: b.data, complete: b.complete === true, updated: new Date().toISOString()};
        saveDb(d); return {ok: true, updated: ev.sections[b.section].updated, complete: b.complete === true};
      case 'admin.list':
        return {ok: true, events: Object.keys(d.events).map(function (k) {
          var e = d.events[k], p = pub(e, true), prog = {};
          Object.keys(e.sections || {}).forEach(function (s) { prog[s] = {started: true, complete: !!e.sections[s].complete, updated: e.sections[s].updated || ''}; });
          return {key: k, couple: e.couple, date: e.date, venue: e.venue, type: e.type, status: e.status, email: e.email, band: e.band, guestLink: e.guestLink, lockout: p.lockout, locked: p.locked, progress: prog};
        })};
      case 'admin.update':
        if (!ev) return {ok: false, error: 'not found'};
        Object.keys(b.event || {}).forEach(function (k) { if (['couple','email','phone','date','start','end','venue','type','status','lockoutDays','notes'].indexOf(k) >= 0 && b.event[k] !== '') ev[k] = b.event[k]; });
        saveDb(d); return {ok: true};
      case 'admin.create':
        var id = 'demo-' + randomId(8), e = b.event || {};
        d.events[id] = {couple: e.couple || 'New event', date: e.date || ymd(new Date()), venue: e.venue || '', start: e.start || '', end: e.end || '',
          type: e.type || 'Wedding', status: e.status || 'Booked', email: e.email || '', phone: e.phone || '', lockoutDays: Number(e.lockoutDays) || 0, band: CFG.BAND || 'booyah', guestLink: '', sections: {}};
        saveDb(d); return {ok: true, key: id};
      default:
        // Phase 2 pages load business-demo.js, which handles their actions in demo mode.
        if (window.EncoreBusinessDemo) return window.EncoreBusinessDemo(b, d, saveDb, pub);
        return {ok: false, error: 'unknown action'};
    }
  }

  /* ---------- back end ---------- */
  function api(body) {
    if (DEMO) return Promise.resolve(demoCall(JSON.parse(JSON.stringify(body))));
    // text/plain avoids a CORS preflight, which Apps Script cannot answer
    return fetch(CFG.API, {method: 'POST', headers: {'Content-Type': 'text/plain;charset=utf-8'}, body: JSON.stringify(body)})
      .then(function (r) { return r.json(); })
      .catch(function () { return {ok: false, error: 'network'}; });
  }
  function getEvent(id) { return api({a: 'event', k: id}); }
  function save(id, section, data, complete) { return api({a: 'save', k: id, section: section, data: data, complete: complete === true}); }
  function adminKey(v) {
    // encoremix.com: the act's Encore sign-in replaces the admin key (plan/cloud.js).
    if (window.EncoreCloud) { if (v === '') window.EncoreCloud.signOut(); return window.EncoreCloud.signedIn() ? 'cloud' : ''; }
    try { if (v !== undefined) { if (v) localStorage.setItem(ADMIN_STORE, v); else localStorage.removeItem(ADMIN_STORE); } return localStorage.getItem(ADMIN_STORE) || ''; } catch (e) { return ''; } }
  function admin(action, extra) { var b = Object.assign({a: action, admin: adminKey()}, extra || {}); return api(b); }

  /* ---------- theme + formatting ---------- */
  function theme(band) {
    var b = /^[a-z0-9-]+$/.test(band || '') ? band : (CFG.BAND || 'booyah');
    return fetch('../themes/' + b + '.json', {cache: 'no-cache'}).then(function (r) { return r.ok ? r.json() : null; }).catch(function () { return null; }).then(function (t) {
      // Acts on encoremix.com without a theme file: use their dashboard profile (name, logo, colours, contact).
      if (!t && window.EncoreCloud) t = window.EncoreCloud.actTheme();
      if (!t) return null;
      var r = document.documentElement.style, map = {bg: '--bg', card: '--card', ink: '--ink', mute: '--mute', line: '--line', accent: '--a1', accent2: '--a2', accent3: '--a3', accent4: '--a4'};
      Object.keys(map).forEach(function (k) { if (/^#[0-9a-f]{3,8}$/i.test(t[k] || '')) r.setProperty(map[k], t[k]); });
      if (window.EncoreCloud) {
        // The act's dashboard look wins over the theme file once saved.
        var act = window.EncoreCloud.act;
        if (act && /^https:\/\//.test(act.logo || '')) t.logo = act.logo;
        window.EncoreCloud.brand(act);
      }
      return t;
    }).catch(function () { return null; });
  }
  function fmtDate(s, opts) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(s || '')) return s || '';
    return new Date(s + 'T12:00:00').toLocaleDateString('en-US', opts || {weekday: 'long', month: 'long', day: 'numeric', year: 'numeric'});
  }
  function fmtTime(t) {
    var m = /^(\d{1,2}):(\d{2})/.exec(t || ''); if (!m) return t || '';
    var h = +m[1], ap = h >= 12 ? 'PM' : 'AM'; h = h % 12 || 12; return h + ':' + m[2] + ' ' + ap;
  }
  function daysUntil(s) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(s || '')) return null;
    var t = new Date(); t.setHours(12, 0, 0, 0);
    return Math.round((new Date(s + 'T12:00:00') - t) / 864e5);
  }
  function esc(s) { return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) { return {'&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'}[c]; }); }

  window.EncorePlan = {
    DEMO: DEMO, SECTIONS: SECTIONS, validId: validId, eventId: eventId, links: links,
    api: api, getEvent: getEvent, save: save, admin: admin, adminKey: adminKey,
    theme: theme, fmtDate: fmtDate, fmtTime: fmtTime, daysUntil: daysUntil, esc: esc
  };
})();
