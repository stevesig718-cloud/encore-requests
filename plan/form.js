/* Encore Plan planning form engine.
 *
 * Renders a planning form from a JSON template (plan/templates/*-form.json)
 * for the couple's planner (plan.html), and the same answers read-only for the
 * event packet (plan-print.html). It holds no data of its own: answers live in
 * the Plan Data tab of the Sheet, keyed by the event's private link.
 *
 * Field types:
 *   text, textarea, tel, email, number, date, time, url  plain inputs
 *   select    options: [...]                       pick one from a list
 *   radio     options: [...]                       pick one, shown as buttons
 *   checks    options: [...]                       pick any
 *   yesno                                          Yes / No buttons
 *   song                                           song and artist, searches the band's list
 *   moment                                         on/off + who + song + notes
 *   pairs     count: N                             wedding party pairs, in order
 *   vendors   roles: [...], legacy: {Role: oldFieldId}  vendor contacts table
 * Any field can also have:
 *   required: true      listed when the couple marks the form complete
 *   help: "..."         small text under the label
 *   placeholder: "..."
 *   showIf: {field: "id", equals: "Yes"}   or  {field: "id", on: true} for a moment
 *                                          or  {field: "id", notEmpty: true}
 * Old answers keep working as long as a field's id does not change.
 */
(function (global) {
  'use strict';

  var TYPES = null; // plan/templates/forms.json, loaded once

  function el(tag, attrs) {
    var e = document.createElement(tag);
    attrs = attrs || {};
    Object.keys(attrs).forEach(function (k) {
      var v = attrs[k];
      if (k === 'class') e.className = v;
      else if (k.slice(0, 2) === 'on') e[k] = v;
      else if (v !== false && v != null) e.setAttribute(k, v === true ? '' : v);
    });
    for (var i = 2; i < arguments.length; i++) {
      [].concat(arguments[i]).forEach(function (k) { if (k != null && k !== false) e.append(k); });
    }
    return e;
  }

  function fmtTime(t) {
    if (!/^\d{1,2}:\d{2}$/.test(t || '')) return t || '';
    var p = t.split(':').map(Number);
    return new Date(2000, 0, 1, p[0], p[1]).toLocaleTimeString([], {hour: 'numeric', minute: '2-digit'});
  }
  function fmtDate(s) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(s || '')) return s || '';
    var p = s.split('-').map(Number);
    return new Date(p[0], p[1] - 1, p[2]).toLocaleDateString([], {weekday: 'long', month: 'long', day: 'numeric', year: 'numeric'});
  }

  /* ---------- which template for which event type ---------- */

  function loadTypes() {
    if (TYPES) return Promise.resolve(TYPES);
    return fetch('plan/templates/forms.json', {cache: 'no-cache'})
      .then(function (r) { return r.ok ? r.json() : null; })
      .catch(function () { return null; })
      .then(function (j) {
        TYPES = (j && Array.isArray(j.types) && j.types.length) ? j.types : [{type: 'Wedding', form: 'wedding'}];
        return TYPES;
      });
  }
  /* Event type as typed on the admin page ("Wedding", "corporate event", ...) -> template id. */
  /* Blank type -> the first entry (Wedding); a type we don't know -> the private party entry. */
  function typeEntry(type, types) {
    var t = String(type || '').trim().toLowerCase();
    var hit = types.filter(function (x) {
      return x.type.toLowerCase() === t || (x.aliases || []).some(function (a) { return a.toLowerCase() === t; });
    })[0];
    if (!hit && t) hit = types.filter(function (x) { return x.form === 'party'; })[0];
    return hit || types[0];
  }
  function templateId(type, types) {
    var e = typeEntry(type, types);
    return /^[a-z0-9-]+$/.test(e.form) ? e.form : 'wedding';
  }
  /* Everything a page needs for one event type: form, timeline and music list ids, and the idea-list tag. */
  function typeInfo(type) {
    return loadTypes().then(function (types) {
      var e = typeEntry(type, types), ok = function (v, d) { return /^[a-z0-9-]+$/.test(v || '') ? v : d; };
      return {type: e.type, form: ok(e.form, 'wedding'), timeline: ok(e.timeline, ok(e.form, 'wedding')),
        music: Array.isArray(e.music) && e.music.length ? e.music : null, ideas: ok(e.ideas, ok(e.form, 'wedding'))};
    });
  }
  function loadTemplate(type) {
    return loadTypes().then(function (types) {
      var id = templateId(type, types);
      return fetch('plan/templates/' + id + '-form.json', {cache: 'no-cache'}).then(function (r) {
        if (r.ok) return r.json();
        return fetch('plan/templates/wedding-form.json', {cache: 'no-cache'}).then(function (x) { return x.json(); });
      });
    });
  }

  /* ---------- answers ---------- */

  function isFilled(f, v) {
    if (v == null) return false;
    if (f.type === 'moment') return !!(v && (v.on || v.song || v.who));
    if (f.type === 'pairs') return Array.isArray(v) && v.some(function (p) { return p && (p[0] || p[1]); });
    if (f.type === 'vendors') return Array.isArray(v) && v.some(function (r) { return r && r.name; });
    if (f.type === 'checks') return Array.isArray(v) && v.length > 0;
    return String(v).trim() !== '';
  }
  function visible(f, data) {
    var s = f.showIf;
    if (!s || !s.field) return true;
    var v = data[s.field];
    if (s.on) return !!(v && v.on);
    if (s.notEmpty) return v != null && String(v).trim() !== '';
    if (Array.isArray(s.equals)) return s.equals.indexOf(v) >= 0;
    return v === s.equals;
  }
  /* Bring answers saved under old field ids into new fields (e.g. photographer -> vendors). */
  function migrate(tpl, data) {
    tpl.sections.forEach(function (sec) {
      sec.fields.forEach(function (f) {
        if (f.type === 'vendors' && f.legacy && !Array.isArray(data[f.id])) {
          var rows = [];
          Object.keys(f.legacy).forEach(function (role) {
            var old = data[f.legacy[role]];
            if (old && String(old).trim()) rows.push({role: role, name: String(old).trim(), phone: '', email: '', social: ''});
          });
          if (rows.length) data[f.id] = rows;
        }
      });
    });
    return data;
  }
  /* Progress for the whole form or one section: {filled, total, missing:[{section, field}]} */
  function progress(tpl, data, onlySection) {
    var out = {filled: 0, total: 0, missing: []};
    tpl.sections.forEach(function (sec, si) {
      if (onlySection != null && onlySection !== si) return;
      sec.fields.forEach(function (f) {
        if (!visible(f, data)) return;
        out.total++;
        var ok = isFilled(f, data[f.id]);
        if (ok) out.filled++;
        else if (f.required) out.missing.push({section: si, field: f});
      });
    });
    return out;
  }

  /* ---------- styles (only for the parts plan.html does not already style) ---------- */

  var CSS = [
    '.ef-steps{display:flex;gap:6px;overflow-x:auto;margin:10px 0 4px;padding-bottom:4px}',
    '.ef-steps button{flex:0 0 auto;background:transparent;color:var(--ink);border:1px solid var(--line);border-radius:999px;padding:7px 11px;font:600 13px Inter,sans-serif;cursor:pointer;display:flex;gap:6px;align-items:center}',
    '.ef-steps button[aria-current=step]{border-color:var(--a2);box-shadow:inset 0 0 0 1px var(--a2)}',
    '.ef-steps .d{font-size:11px;border-radius:99px;padding:1px 6px;background:var(--line);color:var(--mute)}',
    '.ef-steps .d.ok{background:var(--a4);color:#000}',
    '.ef-help{color:var(--mute);font-size:13px;margin:-2px 0 4px}',
    '.ef-req{color:var(--a1);margin-left:3px}',
    '.ef-opts{display:flex;flex-wrap:wrap;gap:6px}',
    '.ef-opts label{margin:0;display:flex;align-items:center;gap:6px;border:1px solid var(--line);border-radius:999px;padding:7px 12px;font-weight:500;cursor:pointer}',
    '.ef-opts input{width:18px;height:18px;margin:0;accent-color:var(--a2)}',
    '.ef-opts label:has(input:checked){border-color:var(--a2);background:rgba(25,211,245,.12)}',
    '.ef-vendor{display:grid;grid-template-columns:1fr 1fr;gap:6px;border:1px solid var(--line);border-radius:12px;padding:10px;margin-top:8px}',
    '.ef-vendor .full{grid-column:1/-1;display:flex;gap:6px}',
    '.ef-vendor .full input{flex:1}',
    '.ef-vendor button,.ef-x{background:transparent;border:1px solid var(--line);color:var(--ink);border-radius:8px;min-width:36px;height:40px;cursor:pointer}',
    '.ef-nav{display:flex;justify-content:space-between;gap:8px;margin-top:18px}',
    '.ef-missing{background:#3a2a00;border:1px solid var(--a3);color:var(--a3);border-radius:12px;padding:10px 12px;margin-top:14px;font-size:14px}',
    '.ef-missing a{color:var(--ink);cursor:pointer;text-decoration:underline}',
    '.ef-missing ul{margin:6px 0 0;padding-left:18px}',
    '.ef-hide{display:none!important}',
    '@media (max-width:520px){.ef-vendor{grid-template-columns:1fr}}',
    '@media print{.ef-steps,.ef-nav{display:none}.ef-sec{display:block!important}}'
  ].join('\n');
  function injectCss() {
    if (document.getElementById('ef-css')) return;
    document.head.append(el('style', {id: 'ef-css'}, CSS));
  }

  /* ---------- editing (plan.html) ---------- */

  var uid = 0;
  // Which <datalist> a song box uses. render() can pass opts.songList(fieldId) to offer ideas for that moment first.
  var listFor = function () { return 'songList'; };
  function labelFor(f, id) {
    return el('label', id ? {'for': id} : {}, f.label, f.required ? el('span', {class: 'ef-req', 'aria-hidden': 'true'}, '*') : null);
  }

  function input(f, val, dis, onch) {
    var id = 'ef_' + f.id + '_' + (++uid), wrap = el('div', {class: 'ef-field', 'data-field': f.id});
    var help = f.help ? el('p', {class: 'ef-help'}, f.help) : '';

    if (f.type === 'moment') {
      var v = val || {}, box = el('div', {class: 'moment' + (v.on ? ' on' : '')});
      var cb = el('input', {type: 'checkbox', disabled: dis}); cb.checked = !!v.on;
      var who = el('input', {placeholder: f.whoPlaceholder || 'Who is involved?', disabled: dis, value: v.who || '', 'aria-label': f.label + ': who'});
      var song = el('input', {placeholder: 'Song and artist', list: listFor(f.id), disabled: dis, value: v.song || '', 'aria-label': f.label + ': song'});
      var note = el('input', {placeholder: 'Notes (optional)', disabled: dis, value: v.note || '', 'aria-label': f.label + ': notes'});
      var upd = function () { box.classList.toggle('on', cb.checked); onch({on: cb.checked, who: who.value, song: song.value, note: note.value}); };
      [who, song, note].forEach(function (i) { i.oninput = upd; }); cb.onchange = upd;
      var parts = f.noSong ? [who, note] : f.noWho ? [song, note] : [el('div', {class: 'row'}, who, song), note];
      box.append(el('label', {}, cb, f.label, f.required ? el('span', {class: 'ef-req'}, '*') : null), el('div', {class: 'more'}, help, parts));
      wrap.append(box); return wrap;
    }

    if (f.type === 'pairs') {
      var pv = Array.isArray(val) ? val : [], rows = [];
      wrap.append(labelFor(f)); if (help) wrap.append(help);
      var n = Math.max(f.count || 10, pv.length);
      for (var i = 0; i < n; i++) {
        var a = el('input', {placeholder: (f.first || 'Pair') + ' ' + (i + 1) + ': name', disabled: dis, value: (pv[i] || [])[0] || '', 'aria-label': 'Pair ' + (i + 1) + ' first name'});
        var b = el('input', {placeholder: f.second || 'escorted by', disabled: dis, value: (pv[i] || [])[1] || '', 'aria-label': 'Pair ' + (i + 1) + ' second name'});
        rows.push([a, b]); wrap.append(el('div', {class: 'row', style: 'margin-top:6px'}, a, b));
      }
      var pupd = function () {
        var out = rows.map(function (r) { return [r[0].value, r[1].value]; });
        while (out.length && !out[out.length - 1][0] && !out[out.length - 1][1]) out.pop();
        onch(out);
      };
      rows.forEach(function (r) { r[0].oninput = r[1].oninput = pupd; });
      return wrap;
    }

    if (f.type === 'vendors') {
      var list = Array.isArray(val) ? val.map(function (r) { return Object.assign({role: '', name: '', phone: '', email: '', social: ''}, r); }) : [];
      if (!list.length) (f.roles || []).forEach(function (r) { list.push({role: r, name: '', phone: '', email: '', social: ''}); });
      var holder = el('div');
      wrap.append(labelFor(f)); if (help) wrap.append(help); wrap.append(holder);
      var emit = function () { onch(list.filter(function (r) { return r.role || r.name || r.phone || r.email || r.social; })); };
      var draw = function () {
        holder.innerHTML = '';
        list.forEach(function (r, i) {
          var mk = function (k, ph, type) {
            var x = el('input', {type: type || 'text', placeholder: ph, value: r[k] || '', disabled: dis, 'aria-label': (r.role || 'Vendor') + ' ' + ph});
            x.oninput = function () { r[k] = x.value; emit(); }; return x;
          };
          holder.append(el('div', {class: 'ef-vendor'},
            el('div', {class: 'full'}, mk('role', 'Role (e.g. Photographer)'),
              el('button', {type: 'button', 'aria-label': 'Remove ' + (r.role || 'vendor'), disabled: dis, onclick: function () { list.splice(i, 1); draw(); emit(); }}, '✕')),
            mk('name', 'Name or company'), mk('phone', 'Phone', 'tel'), mk('email', 'Email', 'email'), mk('social', 'Instagram or website')));
        });
        if (!dis) holder.append(el('div', {class: 'actions', style: 'margin-top:8px'},
          el('button', {type: 'button', class: 'btn ghost sm', onclick: function () { list.push({role: '', name: '', phone: '', email: '', social: ''}); draw(); var ins = holder.querySelectorAll('.ef-vendor:last-of-type input'); if (ins[0]) ins[0].focus(); }}, '+ Add a vendor')));
      };
      draw(); return wrap;
    }

    if (f.type === 'radio' || f.type === 'yesno' || f.type === 'checks') {
      var opts = f.type === 'yesno' ? ['Yes', 'No'] : (f.options || []), multi = f.type === 'checks';
      var cur = multi ? (Array.isArray(val) ? val.slice() : []) : val;
      var group = el('div', {class: 'ef-opts', role: multi ? 'group' : 'radiogroup', 'aria-label': f.label});
      var name = 'ef_r_' + (++uid);
      opts.forEach(function (o) {
        var x = el('input', {type: multi ? 'checkbox' : 'radio', name: name, value: o, disabled: dis});
        x.checked = multi ? cur.indexOf(o) >= 0 : cur === o;
        x.onchange = function () {
          if (multi) { cur = opts.filter(function (_, j) { return group.querySelectorAll('input')[j].checked; }); onch(cur); }
          else onch(o);
        };
        group.append(el('label', {}, x, o));
      });
      wrap.append(labelFor(f), help, group); return wrap;
    }

    var inp;
    if (f.type === 'textarea') inp = el('textarea', {id: id, disabled: dis, placeholder: f.placeholder || false});
    else if (f.type === 'select') inp = el('select', {id: id, disabled: dis}, el('option', {value: ''}, 'Choose…'), (f.options || []).map(function (o) { return el('option', {value: o}, o); }));
    else inp = el('input', {id: id, type: f.type === 'song' ? 'text' : (f.type || 'text'), list: f.type === 'song' ? listFor(f.id) : false,
      placeholder: f.placeholder || (f.type === 'song' ? 'Song and artist' : false), disabled: dis, min: f.min != null ? f.min : false, inputmode: f.type === 'number' ? 'numeric' : false});
    inp.value = val == null ? '' : val;
    inp.oninput = inp.onchange = function () { onch(inp.value); };
    wrap.append(labelFor(f, id), help, inp);
    return wrap;
  }

  /* Draw the form into `root`. opts: {locked, onChange(data), title}
   * Returns {data, check(), showSection(i)}; check() returns the missing required fields. */
  function render(root, tpl, data, opts) {
    injectCss();
    opts = opts || {};
    listFor = typeof opts.songList === 'function' ? function (id) { return opts.songList(id) || 'songList'; } : function () { return 'songList'; };
    data = migrate(tpl, data || {});
    var dis = !!opts.locked, cur = 0, secs = [], chips = [], fields = [];
    root.innerHTML = '';
    root.append(el('h2', {}, tpl.title || 'Planning form'));
    if (tpl.intro) root.append(el('p', {class: 'mute small'}, tpl.intro));
    var steps = el('nav', {class: 'ef-steps', 'aria-label': 'Form sections'});
    root.append(steps);
    var missingBox = el('div', {class: 'ef-missing ef-hide', role: 'status'});

    var refresh = function () {
      fields.forEach(function (x) { x.node.classList.toggle('ef-hide', !visible(x.f, data)); });
      chips.forEach(function (c, i) {
        var p = progress(tpl, data, i);
        c.d.textContent = p.filled + '/' + p.total;
        c.d.classList.toggle('ok', p.total > 0 && p.missing.length === 0 && p.filled > 0);
      });
    };

    tpl.sections.forEach(function (sec, si) {
      var d = el('span', {class: 'd'});
      var b = el('button', {type: 'button', onclick: function () { show(si, true); }}, sec.title, d);
      chips.push({b: b, d: d}); steps.append(b);
      var box = el('section', {class: 'ef-sec', 'data-sec': si});
      box.append(el('h3', {}, sec.title));
      if (sec.note) box.append(el('p', {class: 'mute small'}, sec.note));
      sec.fields.forEach(function (f) {
        var node = input(f, data[f.id], dis, function (v) {
          data[f.id] = v; refresh();
          if (!missingBox.classList.contains('ef-hide')) check();
          if (opts.onChange) opts.onChange(data);
        });
        fields.push({f: f, node: node}); box.append(node);
      });
      var nav = el('div', {class: 'ef-nav'},
        si > 0 ? el('button', {type: 'button', class: 'btn ghost sm', onclick: function () { show(si - 1, true); }}, '← ' + tpl.sections[si - 1].title) : el('span'),
        si < tpl.sections.length - 1 ? el('button', {type: 'button', class: 'btn sm', onclick: function () { show(si + 1, true); }}, 'Next: ' + tpl.sections[si + 1].title + ' →') : el('span'));
      box.append(nav);
      secs.push(box); root.append(box);
    });
    root.append(missingBox);

    function show(i, scroll) {
      cur = i;
      secs.forEach(function (s, j) { s.classList.toggle('ef-hide', j !== i); });
      chips.forEach(function (c, j) { if (j === i) c.b.setAttribute('aria-current', 'step'); else c.b.removeAttribute('aria-current'); });
      if (scroll) { root.scrollIntoView({behavior: 'smooth', block: 'start'}); chips[i].b.scrollIntoView({block: 'nearest', inline: 'nearest'}); }
    }
    function focusField(m) {
      show(m.section, false);
      var n = root.querySelector('[data-field="' + m.field.id + '"]');
      if (n) { n.scrollIntoView({behavior: 'smooth', block: 'center'}); var x = n.querySelector('input,select,textarea'); if (x) x.focus({preventScroll: true}); }
    }
    function check() {
      var miss = progress(tpl, data).missing;
      missingBox.innerHTML = '';
      if (!miss.length) { missingBox.classList.add('ef-hide'); return miss; }
      missingBox.append(el('strong', {}, 'A few details are still blank:'),
        el('ul', {}, miss.map(function (m) { return el('li', {}, el('a', {onclick: function () { focusField(m); }}, m.field.label), ' (' + tpl.sections[m.section].title + ')'); })),
        el('div', {style: 'margin-top:6px'}, 'You can still mark the form complete and tell us later.'));
      missingBox.classList.remove('ef-hide');
      return miss;
    }

    refresh(); show(0, false);
    return {data: data, check: check, showSection: function (i) { show(i, true); }, hideCheck: function () { missingBox.classList.add('ef-hide'); }};
  }

  /* ---------- read-only (plan-print.html and anything else that shows answers) ---------- */

  function blank() { return el('span', {class: 'empty'}, '—'); }
  function value(f, v) {
    if (!isFilled(f, v)) return f.type === 'moment' ? el('span', {class: 'empty'}, 'Not included') : blank();
    if (f.type === 'moment') {
      if (!v.on) return el('span', {class: 'empty'}, 'Not included');
      var parts = [v.song && el('div', {}, el('strong', {}, 'Song: '), v.song), v.who && el('div', {}, el('strong', {}, 'Who: '), v.who), v.note && el('div', {class: 'note'}, v.note)].filter(Boolean);
      return el('div', {}, parts.length ? parts : 'Yes');
    }
    if (f.type === 'pairs') {
      return el('ol', {style: 'margin:0;padding-left:18px'}, v.filter(function (p) { return p && (p[0] || p[1]); })
        .map(function (p) { return el('li', {}, p[0] || '?', p[1] ? ' with ' + p[1] : ''); }));
    }
    if (f.type === 'vendors') {
      return el('div', {}, v.filter(function (r) { return r && (r.name || r.phone || r.email); }).map(function (r) {
        return el('div', {style: 'margin-bottom:3px'}, el('strong', {}, (r.role || 'Vendor') + ': '), [r.name, r.phone, r.email, r.social].filter(Boolean).join(' · '));
      }));
    }
    if (f.type === 'checks') return v.join(', ');
    if (f.type === 'time') return fmtTime(v);
    if (f.type === 'date') return fmtDate(v);
    return String(v);
  }
  /* Append one heading + table per section to `root`. Hidden (showIf) fields are skipped. */
  function printInto(root, tpl, data, opts) {
    opts = opts || {};
    data = migrate(tpl, Object.assign({}, data || {}));
    tpl.sections.forEach(function (sec) {
      var rows = sec.fields.filter(function (f) { return visible(f, data) && (!opts.skipBlank || isFilled(f, data[f.id])); });
      if (!rows.length) return;
      root.append(el('h2', {}, sec.title));
      var t = el('table');
      rows.forEach(function (f) { t.append(el('tr', {}, el('th', {}, f.label), el('td', {}, value(f, data[f.id])))); });
      root.append(t);
    });
  }

  global.EncoreForm = {
    loadTypes: loadTypes, templateId: templateId, typeInfo: typeInfo, loadTemplate: loadTemplate,
    render: render, progress: progress, visible: visible, isFilled: isFilled,
    value: value, printInto: printInto
  };
})(window);
