/* Demo-mode back end for the Phase 2 pages (contract, pay, survey, quote,
   business). Loaded after portal.js; portal.js hands it any action it does
   not know. Everything is kept in this browser's localStorage, like the other
   demo pages. Mirrors the actions in plan/apps-script/Business.gs.
   Money is always in cents. */
(function () {
  'use strict';
  function ymd(d) { return d.toISOString().slice(0, 10); }
  function rid(p) { return p + Math.random().toString(36).slice(2, 12); }
  async function sha(t) {
    var b = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(t));
    return Array.from(new Uint8Array(b)).map(function (x) { return ('0' + x.toString(16)).slice(-2); }).join('');
  }
  function biz(d) {
    d.biz = d.biz || {money: {}, leads: [], surveys: {}};
    return d.biz;
  }
  function m(d, k) {
    var b = biz(d);
    if (!b.money[k]) {
      // Seed believable numbers for the demo events so every page has something to show.
      var seed = {'demo-AlexJrdn': [325000, 100000], 'demo-SamRiley': [280000, 80000], 'demo-AcmeHoli': [150000, 50000]}[k] || [0, 0];
      b.money[k] = {package: seed[0] ? 'Premium DJ + MC' : '', total: seed[0], deposit: seed[1], depositDue: '', balanceDue: '', terms: '', payments: [], contract: null};
      if (k === 'demo-SamRiley') b.money[k].payments.push({id: 'Pdemo1', at: new Date().toISOString(), amount: 80000, method: 'check', status: 'paid', kind: 'deposit', note: 'demo'});
    }
    return b.money[k];
  }
  function cstatus(c) { return !c ? 'none' : c.djSignedAt ? 'signed' : c.clientSignedAt ? 'client-signed' : 'sent'; }
  function summary(d, k, full) {
    var ev = d.events[k], x = m(d, k), paid = 0, proc = 0;
    x.payments.forEach(function (p) { if (p.status === 'paid') paid += p.amount; if (p.status === 'processing') proc += p.amount; });
    var o = {ok: true, couple: ev.couple, date: ev.date, venue: ev.venue, type: ev.type, band: ev.band, package: x.package,
      total: x.total, deposit: x.deposit, depositDue: x.depositDue, balanceDue: x.balanceDue, paid: paid, processing: proc,
      balance: Math.max(0, x.total - paid - proc), depositPaid: x.deposit > 0 && paid + proc >= x.deposit,
      contract: cstatus(x.contract), stripeOn: true,
      payments: x.payments.filter(function (p) { return full || (p.status !== 'void' && p.status !== 'expired'); }).map(function (p) {
        var r = {at: p.at, amount: p.amount, method: p.method, status: p.status, kind: p.kind};
        if (full) { r.id = p.id; r.note = p.note || ''; }
        return r;
      })};
    if (full) { o.terms = x.terms; o.email = ev.email; o.status = ev.status; o.key = k; }
    return o;
  }
  function validSig(s) { return typeof s === 'string' && /^data:image\/png;base64,/.test(s) && s.length <= 40000; }

  window.EncoreBusinessDemo = function (b, d, saveDb) {
    var k = b.k, ev = d.events[k], x, today = ymd(new Date());
    var need = ['money', 'contract', 'contract.sign', 'pay.start', 'pay.confirm', 'survey', 'survey.save',
      'admin.money', 'admin.terms', 'admin.contract.send', 'admin.contract.countersign', 'admin.payment.add'];
    if (need.indexOf(b.a) >= 0 && !ev) return {ok: false, error: 'not found'};
    switch (b.a) {
      case 'avail':
        if (!/^\d{4}-\d{2}-\d{2}$/.test(b.date || '')) return {ok: false, error: 'bad date'};
        var taken = Object.keys(d.events).some(function (id) { return d.events[id].date === b.date && d.events[id].status !== 'Cancelled'; });
        // Demo: every Saturday in the next 60 days is "booked" too, so both answers can be seen.
        var dt = new Date(b.date + 'T12:00:00'), days = (dt - new Date()) / 864e5;
        if (dt.getDay() === 6 && days < 60) taken = true;
        return {ok: true, date: b.date, available: b.date >= today && !taken};
      case 'quote.request':
        var l = b.lead || {};
        if (l.website) return {ok: true};
        if (!l.name || !/@/.test(l.email || '') || !l.date) return {ok: false, error: 'name, email and date are required'};
        var id = rid('L');
        biz(d).leads.push(Object.assign({}, l, {id: id, created: new Date().toISOString(), status: 'New', eventKey: ''}));
        saveDb(d); return {ok: true, id: id, available: true};
      case 'money': return summary(d, k, false);
      case 'admin.money': return summary(d, k, true);
      case 'admin.money.list':
        return {ok: true, events: Object.keys(d.events).map(function (id) {
          var s = summary(d, id, false), e = d.events[id];
          return {key: id, couple: e.couple, date: e.date, status: e.status, type: e.type, total: s.total, deposit: s.deposit,
            paid: s.paid, processing: s.processing, balance: s.balance, balanceDue: s.balanceDue, contract: s.contract};
        })};
      case 'admin.terms':
        x = m(d, k); var t = b.terms || {};
        ['total', 'deposit'].forEach(function (c) { if (t[c] !== undefined) x[c] = Math.max(0, Math.round(+t[c] || 0)); });
        ['depositDue', 'balanceDue', 'package', 'terms'].forEach(function (c) { if (t[c] !== undefined) x[c] = String(t[c]); });
        if (x.deposit > x.total) return {ok: false, error: 'deposit is more than the total'};
        saveDb(d); return {ok: true};
      case 'admin.contract.send':
        x = m(d, k);
        if (x.contract && x.contract.clientSignedAt) return {ok: false, error: 'already signed by the client; it cannot be changed'};
        if (String(b.text || '').length < 50) return {ok: false, error: 'contract text is empty'};
        return sha(b.text).then(function (h) {
          x.contract = {title: b.title || 'Performance Agreement', text: b.text, hash: h, sentAt: new Date().toISOString()};
          saveDb(d); return {ok: true, hash: h};
        });
      case 'contract':
        x = m(d, k);
        if (!x.contract) return {ok: true, status: 'none', couple: ev.couple, date: ev.date, band: ev.band};
        return Object.assign({ok: true, status: cstatus(x.contract), couple: ev.couple, date: ev.date, band: ev.band}, x.contract);
      case 'contract.sign':
        x = m(d, k); var c = x.contract;
        if (!c) return {ok: false, error: 'no contract to sign'};
        if (c.clientSignedAt) return {ok: false, error: 'already signed'};
        if (b.hash !== c.hash) return {ok: false, error: 'the contract changed; please reload and read it again'};
        if (b.consent !== true) return {ok: false, error: 'please agree to sign electronically'};
        if (String(b.name || '').trim().length < 2) return {ok: false, error: 'type your full name'};
        if (!validSig(b.sig)) return {ok: false, error: 'please draw your signature'};
        c.clientName = String(b.name).trim(); c.clientSig = b.sig; c.clientSignedAt = new Date().toISOString();
        saveDb(d); return {ok: true};
      case 'admin.contract.countersign':
        x = m(d, k); c = x.contract;
        if (!c || !c.clientSignedAt) return {ok: false, error: 'the client has not signed yet'};
        if (c.djSignedAt) return {ok: false, error: 'already countersigned'};
        if (String(b.name || '').trim().length < 2) return {ok: false, error: 'type your name'};
        c.djName = String(b.name).trim(); c.djSig = b.sig || ''; c.djSignedAt = new Date().toISOString();
        saveDb(d); return {ok: true};
      case 'pay.start':
        var s = summary(d, k, false), amt = Math.round(+b.amount || 0);
        if (s.contract === 'sent') return {ok: false, error: 'please sign your contract first'};
        if (s.total <= 0) return {ok: false, error: 'no price set yet'};
        if (amt < 100) return {ok: false, error: 'the smallest payment is $1'};
        if (amt > s.balance) return {ok: false, error: 'that is more than the balance'};
        var sess = 'cs_demo_' + Math.random().toString(36).slice(2, 10);
        m(d, k).payments.push({id: rid('P'), at: new Date().toISOString(), amount: amt, method: 'stripe', status: 'pending', kind: b.kind || 'payment', session: sess});
        saveDb(d);
        // Demo: skip Stripe and come straight back as if the card went through.
        return {ok: true, url: 'pay.html?event=' + encodeURIComponent(k) + '&demo=1&session=' + sess};
      case 'pay.confirm':
        var p = m(d, k).payments.filter(function (q) { return q.session === b.session; })[0];
        if (!p) return {ok: false, error: 'not found'};
        if (p.status === 'pending') { p.status = 'paid'; saveDb(d); }
        return {ok: true, status: p.status};
      case 'admin.payment.add':
        var pa = b.payment || {}, a = Math.round(+pa.amount || 0);
        if (a <= 0) return {ok: false, error: 'amount must be more than 0'};
        m(d, k).payments.push({id: rid('P'), at: pa.date ? pa.date + 'T12:00:00Z' : new Date().toISOString(), amount: a, method: pa.method || 'other', status: 'paid', kind: pa.kind || 'payment', note: pa.note || ''});
        saveDb(d); return {ok: true};
      case 'admin.payment.void':
        var found = false;
        Object.keys(biz(d).money).forEach(function (id) { biz(d).money[id].payments.forEach(function (q) { if (q.id === b.id) { q.status = 'void'; q.note = 'VOID' + (b.note ? ': ' + b.note : ''); found = true; } }); });
        saveDb(d); return found ? {ok: true} : {ok: false, error: 'not found'};
      case 'admin.leads': return {ok: true, leads: biz(d).leads.slice().reverse()};
      case 'admin.lead.update':
        var ld = biz(d).leads.filter(function (q) { return q.id === b.id; })[0];
        if (!ld) return {ok: false, error: 'not found'};
        ['status', 'eventKey', 'message'].forEach(function (c) { if ((b.lead || {})[c] !== undefined) ld[c] = b.lead[c]; });
        saveDb(d); return {ok: true};
      case 'survey':
        var sv = biz(d).surveys[k];
        return {ok: true, couple: ev.couple, date: ev.date, type: ev.type, band: ev.band, open: today >= ev.date || /demo=1/.test(location.search),
          done: !!sv, rating: sv ? sv.rating : 0, answers: sv ? sv.answers : null};
      case 'survey.save':
        var r = Math.round(+b.rating || 0);
        if (r < 1 || r > 5) return {ok: false, error: 'pick 1 to 5 stars'};
        biz(d).surveys[k] = {at: new Date().toISOString(), rating: r, answers: b.answers || {}, name: b.name || ''};
        saveDb(d); return {ok: true};
      case 'admin.surveys':
        return {ok: true, surveys: Object.keys(biz(d).surveys).map(function (id) {
          var q = biz(d).surveys[id], e = d.events[id] || {};
          return {key: id, couple: e.couple || '', date: e.date || '', at: q.at, rating: q.rating, answers: q.answers, name: q.name};
        })};
      default: return {ok: false, error: 'unknown action'};
    }
  };
})();
