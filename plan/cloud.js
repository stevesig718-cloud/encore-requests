/* Encore Plan on encoremix.com (Supabase back end).

   Every Plan page still sends the same JSON it always did ({a: 'action', k: eventKey, ...}).
   When plan/config.js sets API: 'cloud', this file catches those calls and sends them to
   Supabase instead of the old Google Apps Script:
     - most actions  -> the plan_api() database function (supabase/plan.sql)
     - file.*        -> the plan-files Edge Function (files in private Storage)
     - pay.*         -> the plan-pay Edge Function (Stripe, on the act's own account)
   "admin.*" calls carry the act's encoremix.com sign-in (the same one as the dashboard,
   act.html), so there is no admin key any more. Clients never sign in: their private
   event link is their access, exactly as before.

   Load order on a page: plan/config.js, encore-config.js, plan/cloud.js, then the page. */
(function () {
  'use strict';
  var PC = window.ENCORE_PLAN_CONFIG || {};
  var E = window.ENCORE || {};
  if (PC.API !== 'cloud') return;
  if (!E.supabaseUrl || !E.supabaseAnonKey) { console.warn('Encore Plan: encore-config.js is missing'); return; }

  var URL_ = E.supabaseUrl.replace(/\/$/, '');
  var REF = (/^https:\/\/([a-z0-9]+)\./.exec(URL_) || [])[1] || '';
  var SKEY = 'sb-' + REF + '-auth-token';     // where supabase-js (act.html) keeps the sign-in
  var ACT_KEY = 'encore-plan-act';            // which act the admin pages show, if the user has several
  var Q = new URLSearchParams(location.search);
  var realFetch = window.fetch.bind(window);

  function readSession() { try { var s = JSON.parse(localStorage.getItem(SKEY) || 'null'); return s && s.access_token ? s : null; } catch (e) { return null; } }
  function signedIn() { return !!readSession(); }

  // A fresh access token for the signed-in act (refreshes it like supabase-js does).
  var refreshing = null;
  function token() {
    var s = readSession();
    if (!s) return Promise.resolve('');
    if ((s.expires_at || 0) * 1000 > Date.now() + 60000) return Promise.resolve(s.access_token);
    if (!s.refresh_token) return Promise.resolve('');
    if (!refreshing) {
      refreshing = realFetch(URL_ + '/auth/v1/token?grant_type=refresh_token', {
        method: 'POST', headers: {apikey: E.supabaseAnonKey, 'Content-Type': 'application/json'},
        body: JSON.stringify({refresh_token: s.refresh_token})
      }).then(function (r) { return r.ok ? r.json() : null; }).then(function (n) {
        refreshing = null;
        if (!n || !n.access_token) return '';
        if (!n.expires_at) n.expires_at = Math.floor(Date.now() / 1000) + (n.expires_in || 3600);
        try { localStorage.setItem(SKEY, JSON.stringify(n)); } catch (e) {}
        return n.access_token;
      }).catch(function () { refreshing = null; return ''; });
    }
    return refreshing;
  }

  function call(body) {
    body = body && typeof body === 'object' ? body : {};
    var a = String(body.a || '');
    var isAdmin = a.indexOf('admin.') === 0;
    delete body.admin;   // old admin key: not used here
    if (!body.act) {
      var act = isAdmin ? (localStorage.getItem(ACT_KEY) || '') : (Q.get('act') || Q.get('band') || Q.get('b') || '');
      if (!act && (a === 'avail' || a === 'quote.request' || a === 'pricing')) act = PC.BAND || '';
      if (/^[a-z0-9-]{1,30}$/.test(act)) body.act = act;
    }
    var url, payload;
    if (/^(admin\.)?file\./.test(a)) { url = URL_ + '/functions/v1/plan-files'; payload = body; }
    else if (/^pay\./.test(a)) { url = URL_ + '/functions/v1/plan-pay'; payload = body; }
    else { url = URL_ + '/rest/v1/rpc/plan_api'; payload = {body: body}; }
    return (isAdmin ? token() : Promise.resolve('')).then(function (t) {
      if (isAdmin && !t) return {ok: false, error: 'not allowed'};
      return realFetch(url, {
        method: 'POST',
        headers: t ? {apikey: E.supabaseAnonKey, Authorization: 'Bearer ' + t, 'Content-Type': 'application/json'}
                   : {apikey: E.supabaseAnonKey, 'Content-Type': 'application/json'},   // publishable keys go in apikey only
        body: JSON.stringify(payload)
      }).then(function (r) {
        return r.json().catch(function () { return null; }).then(function (j) {
          if (!r.ok) return {ok: false, error: (j && (j.error || j.message)) || ('error ' + r.status)};
          if (j && j.act && j.act.handle && isAdmin) { try { localStorage.setItem(ACT_KEY, j.act.handle); } catch (e) {} }
          if (j && (j.act || (j.event && j.event.act))) window.EncoreCloud.act = j.act || j.event.act;
          return j;
        });
      });
    }).catch(function () { return {ok: false, error: 'network'}; });
  }

  // Pages call fetch(API, {body: JSON}) with API === 'cloud': answer those here.
  window.fetch = function (input, init) {
    if (input === 'cloud') {
      var body = {};
      try { body = JSON.parse((init && init.body) || '{}'); } catch (e) {}
      return call(body).then(function (j) {
        return new Response(JSON.stringify(j), {status: 200, headers: {'Content-Type': 'application/json'}});
      });
    }
    return realFetch(input, init);
  };

  // Admin pages: replace the old "admin key" box with a sign-in button.
  function swapKeyBoxes() {
    if (signedIn()) return;
    var link = (E.siteUrl || 'https://encoremix.com').replace(/\/$/, '') + '/act.html';
    ['#keyForm', '#adminKey'].forEach(function (sel) {
      var el = document.querySelector(sel);
      if (!el) return;
      var html = '<p style="margin:0 0 10px">Sign in with your Encore account (the same one as your dashboard), then come back to this page.</p>' +
        '<a class="btn" href="' + link + '">Sign in to Encore</a>';
      if (el.tagName === 'FORM') {
        var prev = el.previousElementSibling;
        if (prev && prev.tagName === 'P') prev.remove();   // the old "enter your admin key" line
        var div = document.createElement('div'); div.innerHTML = html; el.replaceWith(div);
      } else {
        el.parentElement.innerHTML = '<h2>Sign in</h2>' + html;
      }
    });
    var t = document.querySelector('#keyCard h2, #signIn h2');
    if (t) t.textContent = 'Sign in';
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', swapKeyBoxes); else swapKeyBoxes();

  // A theme for acts that have no themes/<act>.json file: built from their encoremix.com profile.
  function actTheme(act) {
    act = act || window.EncoreCloud.act;
    if (!act) return null;
    var c = act.colors || {};
    return {name: '', logo: act.logo || '', bg: c.bg, accent: c.accent,
      booking: {contacts: act.phone || act.email ? [{name: act.name, phone: act.phone, email: act.email}] : []}};
  }

  // An act's song list from its dashboard (for song search in the planner), as [title, artist] rows.
  function songs(handle) {
    if (!/^[a-z0-9-]{1,30}$/.test(handle || '')) return Promise.resolve([]);
    return realFetch(URL_ + '/rest/v1/rpc/act_songs', {method: 'POST',
      headers: {apikey: E.supabaseAnonKey, 'Content-Type': 'application/json'},
      body: JSON.stringify({act_handle: handle})})
      .then(function (r) { return r.ok ? r.json() : []; })
      .then(function (rows) { return (rows || []).map(function (x) { return [x.title, x.artist || '']; }); })
      .catch(function () { return []; });
  }

  // The act's own look (dashboard "Look and logo"): once an act has saved colours they win over
  // themes/<act>.json. Colours come from /brand.js (EncoreBrand.vars), which keeps backgrounds dark and
  // picks black or white text for the accent (--on).
  var brandJs = null;
  function loadBrand() {
    if (window.EncoreBrand) return Promise.resolve(true);
    if (!brandJs) brandJs = new Promise(function (res) {
      var s = document.createElement('script'); s.src = new URL('/brand.js', location.href).href;
      s.onload = function () { res(!!window.EncoreBrand); }; s.onerror = function () { res(false); };
      document.head.appendChild(s);
    });
    return brandJs;
  }
  function fixAccentText() {
    // Every rule that paints a background with the accent gets readable text (--on).
    [].forEach.call(document.styleSheets, function (sh) {
      var rules; try { rules = sh.cssRules; } catch (e) { return; }
      [].forEach.call(rules || [], function (r) {
        if (!r.style) return;
        var bg = (r.style.background || '') + ' ' + (r.style.backgroundColor || '');
        if (/var\(--a[12]\)/.test(bg) && !/gradient/.test(bg)) r.style.color = 'var(--on)';
      });
    });
  }
  function brand(act) {
    act = act || window.EncoreCloud.act;
    var c = act && act.colors;
    if (!c || !/^#[0-9a-f]{6}$/i.test(c.accent || '')) return Promise.resolve(false);
    return loadBrand().then(function (ok) {
      if (!ok) return false;
      var v = window.EncoreBrand.vars(c), st = document.documentElement.style;
      var map = {'--a1': v['--accent'], '--a2': v['--accent'], '--bg': v['--bg'], '--card': v['--card'], '--line': v['--line'], '--on': v['--on']};
      Object.keys(map).forEach(function (k) { if (map[k]) st.setProperty(k, map[k]); });
      fixAccentText();
      return true;
    });
  }

  window.EncoreCloud = {on: true, call: call, songs: songs, brand: brand, signedIn: signedIn, token: token, actTheme: actTheme, act: null,
    setAct: function (h) { try { localStorage.setItem(ACT_KEY, h); } catch (e) {} },
    signOut: function () { try { localStorage.removeItem(SKEY); localStorage.removeItem(ACT_KEY); } catch (e) {} }};
})();
