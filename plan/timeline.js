/*
 * Encore Plan: event timeline (run of show).
 *
 * One file shared by the couple's planner (plan.html, editor), the shareable
 * timeline page (plan/timeline.html: editor, printable view and vendor link) and the event packet
 * (plan-print.html). It holds no client data; everything comes from the back end.
 *
 * Saved timeline data (section "timeline" in the Plan Data tab):
 *   {v:2, times:bool, start:"17:00",
 *    items:[{name, time:"17:30", dur:15, who, song, note, mc, form}]}
 * Version 1 data ({times, items:[{name,time,note}]}) loads unchanged; the new
 * fields are simply empty.
 */
(function () {
  'use strict';

  /* ---------- helpers ---------- */
  var el = function (tag, attrs) {
    var e = document.createElement(tag);
    attrs = attrs || {};
    Object.keys(attrs).forEach(function (k) {
      var v = attrs[k];
      if (k === 'class') e.className = v;
      else if (k.slice(0, 2) === 'on') e[k] = v;
      else if (v !== false && v != null) e.setAttribute(k, v === true ? '' : v);
    });
    for (var i = 2; i < arguments.length; i++) {
      [].concat(arguments[i]).forEach(function (kid) { if (kid != null && kid !== false && kid !== '') e.append(kid); });
    }
    return e;
  };
  var str = function (v, max) { return v == null ? '' : String(v).slice(0, max || 300); };
  var TIME_RE = /^(\d{1,2}):(\d{2})$/;

  function toMin(t) {
    var m = TIME_RE.exec(t || '');
    return m ? (+m[1]) * 60 + (+m[2]) : null;
  }
  function fromMin(n) {
    n = ((n % 1440) + 1440) % 1440;
    var h = Math.floor(n / 60), m = n % 60;
    return (h < 10 ? '0' : '') + h + ':' + (m < 10 ? '0' : '') + m;
  }
  function fmtTime(t) {
    var n = toMin(t);
    if (n == null) return t || '';
    return new Date(2000, 0, 1, Math.floor(n / 60), n % 60).toLocaleTimeString([], {hour: 'numeric', minute: '2-digit'});
  }
  function fmtDur(min) {
    min = +min || 0;
    if (!min) return '';
    var h = Math.floor(min / 60), m = min % 60;
    return (h ? h + ' hr' : '') + (h && m ? ' ' : '') + (m ? m + ' min' : '');
  }
  function fmtDate(s) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(s || '')) return s || '';
    var p = s.split('-').map(Number);
    return new Date(p[0], p[1] - 1, p[2]).toLocaleDateString([], {weekday: 'long', month: 'long', day: 'numeric', year: 'numeric'});
  }

  /* ---------- data ---------- */
  function cleanItem(it) {
    it = it && typeof it === 'object' ? it : {name: str(it)};
    var dur = parseInt(it.dur, 10);
    return {
      name: str(it.name, 120), time: TIME_RE.test(it.time || '') ? it.time : '',
      dur: dur > 0 && dur < 1440 ? dur : '', who: str(it.who), song: str(it.song), note: str(it.note, 1000),
      mc: str(it.mc, 1000), form: /^[A-Za-z0-9_]{1,40}$/.test(it.form || '') ? it.form : ''
    };
  }

  /* Saved data if any, otherwise a fresh timeline from the template. */
  function normalize(saved, tpl, ev) {
    if (saved && Array.isArray(saved.items)) {
      return {v: 2, times: !!saved.times, start: TIME_RE.test(saved.start || '') ? saved.start : (ev && ev.start) || '',
        items: saved.items.map(cleanItem)};
    }
    tpl = tpl || {};
    var src = Array.isArray(tpl.items) && tpl.items.length ? tpl.items : (tpl.activities || []);
    var start = (ev && TIME_RE.test(ev.start || '') && ev.start) || tpl.start || '';
    return {v: 2, times: false, start: start, items: src.map(cleanItem)};
  }

  /* Rewrite every time from the start time and each moment's length. */
  function fillTimes(tl) {
    var t = toMin(tl.start);
    if (t == null) return false;
    tl.items.forEach(function (it) { it.time = fromMin(t); t += +it.dur || 0; });
    tl.times = true;
    return true;
  }

  /* Song / people from the planning form, used when the timeline leaves them blank. */
  function fromForm(it, form) {
    var m = form && it.form && form[it.form];
    return m && typeof m === 'object' && !Array.isArray(m) ? m : null;
  }
  function effective(it, form) {
    var m = fromForm(it, form) || {};
    return {who: it.who || m.who || '', song: it.song || m.song || '', note: it.note || ''};
  }
  function endOf(it) {
    var s = toMin(it.time);
    return s != null && +it.dur ? fromMin(s + (+it.dur)) : '';
  }
  function totalMinutes(tl) {
    return tl.items.reduce(function (a, it) { return a + (+it.dur || 0); }, 0);
  }

  /* ---------- styles for the editor (uses the planner's CSS variables) ---------- */
  var CSS = '' +
    '.etl-top{display:flex;flex-wrap:wrap;gap:10px 16px;align-items:end;margin:12px 0 4px}' +
    '.etl-top label{margin:0;display:flex;gap:8px;align-items:center;font-weight:600}' +
    '.etl-top .etl-start{display:block}.etl-top .etl-start input{width:140px;margin-top:4px}' +
    '.etl-sum{font-size:14px;color:var(--mute);margin:6px 0 0}' +
    '.etl{list-style:none;padding:0;margin:8px 0 0}' +
    '.etl>li{border:1px solid var(--line);border-radius:12px;padding:10px;margin-top:8px;background:var(--card)}' +
    '.etl>li.drag{opacity:.55;outline:2px dashed var(--a2)}' +
    '.etl .row1{display:grid;grid-template-columns:auto 26px 132px 1fr 86px auto;gap:6px;align-items:center}' +
    '.etl.notimes .row1{grid-template-columns:auto 26px 1fr 86px auto}.etl.notimes .t{display:none}' +
    '.etl .h{cursor:grab;touch-action:none;user-select:none;color:var(--mute);font-size:20px;line-height:1;padding:6px 2px}' +
    '.etl .n{font:800 17px Archivo,sans-serif;color:var(--a2);text-align:center}' +
    '.etl .dur{position:relative}.etl .dur input{padding-right:34px}.etl .dur span{position:absolute;right:9px;top:50%;transform:translateY(-50%);color:var(--mute);font-size:13px;pointer-events:none}' +
    '.etl .ctl{display:flex;gap:4px}' +
    '.etl .ctl button{background:transparent;border:1px solid var(--line);color:var(--ink);border-radius:8px;width:34px;height:34px;cursor:pointer;font-size:14px}' +
    '.etl .peek{font-size:13px;color:var(--mute);margin:6px 0 0 60px}' +
    '.etl .more{display:none;margin-top:8px;padding-top:8px;border-top:1px dashed var(--line)}.etl li.open .more{display:block}' +
    '.etl .more .g{display:grid;grid-template-columns:1fr 1fr;gap:6px}' +
    '.etl .more label{margin:8px 0 3px;font-size:13px;color:var(--mute)}' +
    '.etl .hint{font-size:13px;color:var(--a3);margin-top:6px}' +
    '.etl-add{display:grid;grid-template-columns:1fr auto;gap:6px;margin-top:12px}' +
    '@media (max-width:560px){.etl .row1,.etl.notimes .row1{grid-template-columns:auto 22px 1fr 92px;grid-template-areas:"h n name name" "h n t dur" "h n ctl ctl"}' +
    '.etl.notimes .row1{grid-template-areas:"h n name name" "h n ctl dur"}' +
    '.etl .h{grid-area:h}.etl .n{grid-area:n}.etl .t{grid-area:t}.etl .nm{grid-area:name}.etl .dur{grid-area:dur}.etl .ctl{grid-area:ctl;justify-content:flex-end}' +
    '.etl .peek{margin-left:0}.etl .more .g{grid-template-columns:1fr}}';
  function injectCss() {
    if (document.getElementById('etl-css')) return;
    document.head.append(el('style', {id: 'etl-css'}, CSS));
  }

  /*
   * Editor. opts = {tpl, locked, onChange(), getForm() -> planning form answers,
   *                 songList: id of a <datalist>, startHint: event start time}
   */
  function editor(root, tl, opts) {
    opts = opts || {};
    injectCss();
    var tpl = opts.tpl || {};
    var locked = !!opts.locked;
    var openSet = {};
    var changed = function () { if (opts.onChange) opts.onChange(); };

    function draw() {
      var form = opts.getForm ? opts.getForm() : null;
      root.innerHTML = '';

      // top controls
      var times = el('input', {type: 'checkbox', disabled: locked, style: 'width:auto'});
      times.checked = !!tl.times;
      times.onchange = function () { tl.times = times.checked; if (tl.times && !tl.items.some(function (i) { return i.time; })) fillTimes(tl); draw(); changed(); };
      var start = el('input', {type: 'time', value: tl.start || '', disabled: locked, 'aria-label': 'Start time'});
      start.onchange = function () { tl.start = start.value; changed(); draw(); };
      var fill = el('button', {type: 'button', class: 'btn ghost sm', disabled: locked,
        onclick: function () { if (!tl.start) { start.focus(); return; } fillTimes(tl); draw(); changed(); }}, 'Fill in times from lengths');
      root.append(el('div', {class: 'etl-top'},
        el('label', {}, times, 'I know the times'),
        tl.times ? el('div', {class: 'etl-start'}, el('span', {class: 'small mute'}, 'Timeline starts at'), el('div', {}, start)) : null,
        tl.times ? fill : null));
      var total = totalMinutes(tl);
      if (total) {
        var lastEnd = tl.times ? endOf(tl.items[tl.items.length - 1] || {}) : '';
        root.append(el('p', {class: 'etl-sum'}, 'Planned moments add up to about ' + fmtDur(total) +
          (tl.times && tl.items[0] && tl.items[0].time ? ', from ' + fmtTime(tl.items[0].time) + (lastEnd ? ' to ' + fmtTime(lastEnd) : '') : '') + '.'));
      }

      // list
      var ul = el('ul', {class: 'etl' + (tl.times ? '' : ' notimes')});
      tl.items.forEach(function (it, i) {
        var li = el('li', {class: openSet[i] ? 'open' : ''});
        var input = function (attrs, key) {
          var x = el('input', Object.assign({disabled: locked, value: it[key] || ''}, attrs));
          x.oninput = function () { it[key] = key === 'dur' ? (parseInt(x.value, 10) || '') : x.value; changed(); if (key === 'name' || key === 'who' || key === 'song') peekUpd(); };
          if (key === 'time' || key === 'dur') x.onchange = function () { draw(); };
          return x;
        };
        var handle = el('span', {class: 'h', title: 'Drag to move', 'aria-hidden': 'true'}, '⠿');
        if (!locked) dragify(handle, li, i);
        var mv = function (d) { var j = i + d; if (j < 0 || j >= tl.items.length) return; var t = tl.items[i]; tl.items[i] = tl.items[j]; tl.items[j] = t; var o = openSet[i]; openSet[i] = openSet[j]; openSet[j] = o; draw(); changed(); };
        var ctl = el('div', {class: 'ctl'},
          el('button', {type: 'button', 'aria-label': 'Details', title: 'Details', onclick: function () { openSet[i] = !openSet[i]; li.classList.toggle('open', !!openSet[i]); }}, '✎'),
          el('button', {type: 'button', 'aria-label': 'Move up', disabled: locked || i === 0, onclick: function () { mv(-1); }}, '↑'),
          el('button', {type: 'button', 'aria-label': 'Move down', disabled: locked || i === tl.items.length - 1, onclick: function () { mv(1); }}, '↓'),
          el('button', {type: 'button', 'aria-label': 'Remove', disabled: locked, onclick: function () { tl.items.splice(i, 1); openSet = {}; draw(); changed(); }}, '✕'));
        var row1 = el('div', {class: 'row1'}, handle, el('div', {class: 'n'}, String(i + 1)),
          input({type: 'time', class: 't', 'aria-label': 'Time'}, 'time'),
          input({class: 'nm', 'aria-label': 'Moment', placeholder: 'What happens'}, 'name'),
          el('div', {class: 'dur'}, input({type: 'number', min: 0, max: 600, step: 5, inputmode: 'numeric', 'aria-label': 'Length in minutes', title: 'Length in minutes'}, 'dur'), el('span', {}, 'min')),
          ctl);
        var peek = el('div', {class: 'peek'});
        function peekUpd() {
          var e = effective(it, form);
          var bits = [e.who && 'With ' + e.who, e.song && '♪ ' + e.song, it.mc && 'MC note added'].filter(Boolean);
          peek.textContent = bits.join(' · ');
          peek.hidden = !bits.length;
        }
        peekUpd();
        var fm = fromForm(it, form);
        var more = el('div', {class: 'more'},
          el('div', {class: 'g'},
            el('div', {}, el('label', {}, 'Who is involved'), input({placeholder: fm && fm.who ? fm.who : 'Names (for example: Best man, Mike)'}, 'who')),
            el('div', {}, el('label', {}, 'Song'), input({list: opts.songList || false, placeholder: fm && fm.song ? fm.song : 'Song and artist'}, 'song'))),
          el('label', {}, 'Notes for the DJ, photographer and venue'), input({placeholder: 'Optional'}, 'note'),
          el('label', {}, 'What should the DJ announce? (spell names how they sound)'), input({placeholder: 'For example: "Please welcome Mr. and Mrs. Kowalski (koh-WALL-skee)!"'}, 'mc'),
          fm && (fm.song || fm.who) ? el('div', {class: 'hint'}, 'From your planning form: ' + [fm.song && '♪ ' + fm.song, fm.who && 'with ' + fm.who].filter(Boolean).join(', ') + '. Leave the boxes above blank to use these.') : null);
        li.append(row1, peek, more);
        ul.append(li);
      });
      root.append(ul);

      // add a moment
      var used = {};
      tl.items.forEach(function (it) { used[(it.name || '').toLowerCase()] = true; });
      var sugg = (tpl.suggestions || []).filter(function (s) { return !used[(s.name || '').toLowerCase()]; });
      var pick = el('select', {disabled: locked, 'aria-label': 'Add a moment'},
        el('option', {value: ''}, 'Add a moment…'),
        sugg.map(function (s, k) { return el('option', {value: String(k)}, s.name); }),
        el('option', {value: 'custom'}, 'Something else (type it in)'));
      var addBtn = el('button', {type: 'button', class: 'btn sm', disabled: locked, onclick: function () {
        var v = pick.value;
        if (!v) { pick.focus(); return; }
        var item = cleanItem(v === 'custom' ? {name: ''} : sugg[+v]);
        var prev = tl.items[tl.items.length - 1];
        if (tl.times && prev && prev.time) item.time = fromMin(toMin(prev.time) + (+prev.dur || 0));
        tl.items.push(item);
        openSet = {}; draw(); changed();
        var names = root.querySelectorAll('.etl > li:last-child .nm');
        if (names[0]) { names[0].focus(); if (v === 'custom') names[0].select(); }
      }}, 'Add');
      root.append(el('div', {class: 'etl-add'}, pick, addBtn));
    }

    /* Drag by the handle; works with mouse and touch. */
    function dragify(handle, li, from) {
      handle.onpointerdown = function (e) {
        e.preventDefault();
        handle.setPointerCapture(e.pointerId);
        li.classList.add('drag');
        document.body.style.userSelect = 'none';
        var to = from, list = li.parentNode;
        handle.onpointermove = function (ev) {
          var others = Array.prototype.filter.call(list.children, function (x) { return x !== li; });
          var idx = others.length;
          for (var k = 0; k < others.length; k++) {
            var r = others[k].getBoundingClientRect();
            if (ev.clientY < r.top + r.height / 2) { idx = k; break; }
          }
          var ref = others[idx] || null;
          if (li.nextElementSibling !== ref) list.insertBefore(li, ref);
          to = idx;
        };
        handle.onpointerup = handle.onpointercancel = function () {
          handle.onpointermove = handle.onpointerup = handle.onpointercancel = null;
          li.classList.remove('drag');
          document.body.style.userSelect = '';
          if (to !== from) { var it = tl.items.splice(from, 1)[0]; tl.items.splice(to, 0, it); openSet = {}; changed(); }
          draw();
        };
      };
    }

    draw();
    return {redraw: draw};
  }

  /* ---------- read-only views ---------- */

  /* A table for the shareable page and the event packet. */
  function table(tl, opts) {
    opts = opts || {};
    var form = opts.form || null;
    var t = el('table', {class: 'etl-table'});
    t.append(el('thead', {}, el('tr', {}, el('th', {}, tl.times ? 'Time' : '#'), el('th', {}, 'Moment'), el('th', {}, 'Who'), el('th', {}, 'Song'), el('th', {}, 'Notes'))));
    var body = el('tbody');
    tl.items.forEach(function (it, i) {
      var e = effective(it, form);
      var when = tl.times && it.time ? fmtTime(it.time) + (endOf(it) ? '–' + fmtTime(endOf(it)) : '') : String(i + 1) + '.';
      body.append(el('tr', {},
        el('td', {class: 'w'}, when, !tl.times && +it.dur ? el('div', {class: 'd'}, fmtDur(it.dur)) : null),
        el('td', {}, el('strong', {}, it.name || ''), tl.times && +it.dur ? el('div', {class: 'd'}, fmtDur(it.dur)) : null),
        el('td', {}, e.who),
        el('td', {}, e.song),
        el('td', {}, e.note ? el('div', {}, e.note) : null, it.mc ? el('div', {class: 'mc'}, el('b', {}, 'Announce: '), it.mc) : null)));
    });
    t.append(body);
    return t;
  }

  /* Plain text, for texting or emailing to a vendor. */
  function text(tl, ev, form) {
    ev = ev || {};
    var lines = [];
    lines.push((ev.couple || 'Event') + ' · Timeline');
    var sub = [fmtDate(ev.date), ev.venue].filter(Boolean).join(' · ');
    if (sub) lines.push(sub);
    lines.push('');
    tl.items.forEach(function (it, i) {
      var e = effective(it, form);
      var when = tl.times && it.time ? fmtTime(it.time) : (i + 1) + '.';
      lines.push(when + '  ' + (it.name || '') + (+it.dur ? ' (' + fmtDur(it.dur) + ')' : ''));
      if (e.who) lines.push('    Who: ' + e.who);
      if (e.song) lines.push('    Song: ' + e.song);
      if (e.note) lines.push('    Notes: ' + e.note);
      if (it.mc) lines.push('    Announce: ' + it.mc);
    });
    return lines.join('\n');
  }

  /* Read-only vendor key: the same formula runs in Code.gs (timelineViewKey_). */
  function viewKey(key) {
    if (!key || !window.crypto || !crypto.subtle) return Promise.resolve('');
    return crypto.subtle.digest('SHA-256', new TextEncoder().encode('timeline:' + key)).then(function (buf) {
      var s = '';
      new Uint8Array(buf).forEach(function (b) { s += String.fromCharCode(b); });
      return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '').slice(0, 24);
    });
  }

  window.EncoreTimeline = {
    normalize: normalize, editor: editor, table: table, text: text, viewKey: viewKey,
    fillTimes: fillTimes, fmtTime: fmtTime, fmtDur: fmtDur, fmtDate: fmtDate
  };
})();
