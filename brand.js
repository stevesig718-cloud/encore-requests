/* Encore act branding: turns an act's colors {accent, bg} into page colors.
   Used by the guest request page, the TV screen and the dashboard preview. */
(function () {
  var HEX = /^#[0-9a-f]{6}$/i;
  function rgb(h) { return [1, 3, 5].map(function (i) { return parseInt(h.slice(i, i + 2), 16); }); }
  function hex(c) { return '#' + c.map(function (v) { return ('0' + Math.max(0, Math.min(255, Math.round(v))).toString(16)).slice(-2); }).join(''); }
  function mix(a, b, t) { var x = rgb(a), y = rgb(b); return hex(x.map(function (v, i) { return v + (y[i] - v) * t; })); }
  function lum(h) { var c = rgb(h).map(function (v) { v /= 255; return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4); }); return 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2]; }
  var ACCENTS = [
    ['Stage Gold', '#f5b700'], ['Electric Violet', '#8b6cff'], ['Ocean Teal', '#19c6b4'], ['Party Pink', '#ff2fb3'],
    ['Fire Red', '#ff4d4d'], ['Sunset Orange', '#ff8a1f'], ['Lime', '#9be22d'], ['Royal Blue', '#3d7bff'], ['Ice', '#7fd8ff'], ['Silver', '#d6d9e0']
  ];
  var BACKS = [['Midnight', '#0b0d14'], ['Black', '#050505'], ['Navy', '#0a1630'], ['Plum', '#1a0b24'], ['Forest', '#08170f'], ['Wine', '#22070d'], ['Charcoal', '#16181c']];
  // Keep the background dark enough for white text.
  function safeBg(h) { if (!HEX.test(h || '')) return '#0b0d14'; var i = 0; while (lum(h) > 0.06 && i++ < 20) h = mix(h, '#000000', 0.15); return h; }
  function vars(colors) {
    colors = colors || {};
    var a = HEX.test(colors.accent || '') ? colors.accent.toLowerCase() : '#f5b700';
    var bg = safeBg(colors.bg);
    return {
      '--accent': a, '--bg': bg,
      '--card': mix(bg, '#ffffff', 0.06), '--line': mix(bg, '#ffffff', 0.16), '--field': mix(bg, '#000000', 0.25),
      '--on': lum(a) > 0.35 ? '#111111' : '#ffffff', '--sel': mix(mix(bg, '#ffffff', 0.06), a, 0.22)
    };
  }
  function apply(colors, el) {
    var v = vars(colors), s = (el || document.documentElement).style;
    Object.keys(v).forEach(function (k) { s.setProperty(k, v[k]); });
    var m = document.querySelector('meta[name=theme-color]'); if (m) m.content = v['--bg'];
    return v;
  }
  window.EncoreBrand = {apply: apply, vars: vars, ACCENTS: ACCENTS, BACKS: BACKS};
})();
