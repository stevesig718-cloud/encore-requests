/* Encore Plan contracts: template rendering + signature pad.
   Used by plan/contract.html (client signs) and plan/business.html (Steve
   renders a contract from the template and sends it). The client page only
   ever shows the frozen text stored by the back end, never a fresh render.

   window.EncoreContract = {loadTemplate, render, toHtml, sigPad}
   Money is in cents. Dates are 'YYYY-MM-DD', times 'HH:MM'. */
(function () {
  'use strict';

  function loadTemplate() {
    return fetch(SCRIPT_BASE + 'templates/contract.json', {cache: 'no-cache'}).then(function (r) {
      if (!r.ok) throw new Error('could not load the contract template');
      return r.json();
    });
  }
  // Resolve paths relative to this script (plan/), wherever the page lives.
  var SCRIPT_BASE = (function () {
    var s = document.currentScript && document.currentScript.src;
    return s ? s.replace(/[^\/]*$/, '') : new URL('.', location.href).href;
  })();

  function money(c) {
    var n = Math.round(Number(c) || 0) / 100;
    return '$' + n.toLocaleString('en-US', {minimumFractionDigits: 2, maximumFractionDigits: 2});
  }
  function date(s) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(s || '')) return s || '';
    return new Date(s + 'T12:00:00').toLocaleDateString('en-US', {weekday: 'long', month: 'long', day: 'numeric', year: 'numeric'});
  }
  function time(t) {
    var m = /^(\d{1,2}):(\d{2})/.exec(t || '');
    if (!m) return t || '';
    var h = +m[1], ap = h >= 12 ? 'PM' : 'AM';
    return (h % 12 || 12) + ':' + m[2] + ' ' + ap;
  }

  /** Fill the template. Returns {title, text}; headings are '## ' lines. */
  function render(tpl, info) {
    tpl = tpl || {};
    info = info || {};
    var d = tpl.defaults || {};
    // Cloud (encoremix.com): each act's own settings replace the Booyah! template defaults.
    var cp = window.EncoreCloud && EncoreCloud.act && EncoreCloud.act.plan;
    if (cp) d = {business: cp.business || (EncoreCloud.act.name) || 'Your DJ/band', djName: cp.signer || '', package: cp.package || ''};
    var total = Math.round(Number(info.total) || 0), deposit = Math.round(Number(info.deposit) || 0);
    var raw = {
      business: info.business || d.business || (cp ? 'Your DJ/band' : 'Booyah!'),
      djName: info.djName || d.djName || '',
      couple: info.couple || '',
      type: info.type || 'Event',
      venue: info.venue || 'to be confirmed',
      package: info.package || d.package || '',
      terms: String(info.terms || '').trim(),
      total: total, deposit: deposit
    };
    var tokens = {
      business: raw.business, djName: raw.djName, couple: raw.couple || 'Client', type: raw.type, venue: raw.venue,
      package: raw.package.replace(/[.\s]+$/, ''), terms: raw.terms,   // template adds its own full stop
      date: date(info.date) || 'to be confirmed',
      start: time(info.start) || 'to be confirmed',
      end: time(info.end) || 'to be confirmed',
      total: money(total), deposit: money(deposit), balance: money(Math.max(0, total - deposit)),
      depositDue: info.depositDue ? 'by ' + date(info.depositDue) : 'when this agreement is signed',
      balanceDue: info.balanceDue ? 'by ' + date(info.balanceDue) : 'on or before the event date'
    };
    function fill(s) {
      return String(s || '').replace(/\{(\w+)\}/g, function (m, k) { return Object.prototype.hasOwnProperty.call(tokens, k) ? tokens[k] : m; });
    }
    var parts = [];
    (tpl.sections || []).forEach(function (sec) {
      var req = sec.requires;
      if (req) {
        var v = Object.prototype.hasOwnProperty.call(raw, req) ? raw[req] : info[req];
        if (!v) return; // empty or zero: leave the section out
      }
      parts.push('## ' + fill(sec.heading) + '\n\n' + fill(sec.body).trim());
    });
    return {title: fill(tpl.title || '{business} Performance Agreement'), text: parts.join('\n\n')};
  }

  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) { return {'&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'}[c]; });
  }

  /** Frozen contract text -> safe HTML. */
  function toHtml(text) {
    return String(text || '').replace(/\r\n?/g, '\n').split(/\n{2,}/).map(function (block) {
      block = block.replace(/^\n+|\n+$/g, '');
      if (!block) return '';
      var out = '', lines = block.split('\n'), para = [];
      function flush() { if (para.length) { out += '<p>' + para.map(esc).join('<br>') + '</p>'; para = []; } }
      lines.forEach(function (l) {
        if (/^##\s+/.test(l)) { flush(); out += '<h3>' + esc(l.replace(/^##\s+/, '')) + '</h3>'; }
        else para.push(l);
      });
      flush();
      return out;
    }).join('\n');
  }

  /** Signature pad on a <canvas>. */
  function sigPad(canvas) {
    var ctx = canvas.getContext('2d');
    var drawing = false, last = null, inked = false;
    var minX, minY, maxX, maxY;
    function resetBox() { minX = minY = Infinity; maxX = maxY = -Infinity; }
    function size() {
      var r = canvas.getBoundingClientRect(), dpr = window.devicePixelRatio || 1;
      var w = Math.max(1, Math.round(r.width * dpr)), h = Math.max(1, Math.round(r.height * dpr));
      if (canvas.width !== w || canvas.height !== h) {
        canvas.width = w; canvas.height = h; inked = false; resetBox();
      }
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.lineWidth = 2.4; ctx.lineCap = 'round'; ctx.lineJoin = 'round'; ctx.strokeStyle = '#111';
    }
    function pt(e) {
      var r = canvas.getBoundingClientRect();
      return {x: e.clientX - r.left, y: e.clientY - r.top};
    }
    function mark(p) {
      var dpr = window.devicePixelRatio || 1, pad = 3;
      minX = Math.min(minX, (p.x - pad) * dpr); minY = Math.min(minY, (p.y - pad) * dpr);
      maxX = Math.max(maxX, (p.x + pad) * dpr); maxY = Math.max(maxY, (p.y + pad) * dpr);
    }
    canvas.style.touchAction = 'none'; // no page scroll while drawing
    resetBox(); size();
    canvas.addEventListener('pointerdown', function (e) {
      e.preventDefault();
      if (!inked && !drawing) size();
      drawing = true; last = pt(e);
      try { canvas.setPointerCapture(e.pointerId); } catch (err) {}
      ctx.beginPath(); ctx.arc(last.x, last.y, 1.2, 0, Math.PI * 2); ctx.fillStyle = '#111'; ctx.fill();
      mark(last); inked = true;
    });
    canvas.addEventListener('pointermove', function (e) {
      if (!drawing) return;
      e.preventDefault();
      var p = pt(e);
      ctx.beginPath(); ctx.moveTo(last.x, last.y); ctx.lineTo(p.x, p.y); ctx.stroke();
      mark(p); last = p;
    });
    function end() { drawing = false; last = null; }
    canvas.addEventListener('pointerup', end);
    canvas.addEventListener('pointercancel', end);
    canvas.addEventListener('pointerleave', end);
    return {
      clear: function () { ctx.setTransform(1, 0, 0, 1, 0, 0); ctx.clearRect(0, 0, canvas.width, canvas.height); inked = false; resetBox(); size(); },
      isEmpty: function () { return !inked; },
      toDataURL: function () {
        if (!inked) return '';
        var x = Math.max(0, Math.floor(minX)), y = Math.max(0, Math.floor(minY));
        var w = Math.min(canvas.width, Math.ceil(maxX)) - x, h = Math.min(canvas.height, Math.ceil(maxY)) - y;
        if (w < 2 || h < 2) return '';
        var scale = Math.min(1, 500 / w, 150 / h);
        var out = document.createElement('canvas');
        out.width = Math.max(1, Math.round(w * scale)); out.height = Math.max(1, Math.round(h * scale));
        out.getContext('2d').drawImage(canvas, x, y, w, h, 0, 0, out.width, out.height);
        return out.toDataURL('image/png');
      }
    };
  }

  window.EncoreContract = {loadTemplate: loadTemplate, render: render, toHtml: toHtml, sigPad: sigPad, money: money};
})();
