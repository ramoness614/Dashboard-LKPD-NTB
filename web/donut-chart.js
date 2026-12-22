/* =============================================================================
 * Animated donut (Detail Daerah › Komposisi Belanja)
 *
 * Plain SVG + CSS, no framework (adapted from a framer-motion DonutChart).
 *   - segments sweep in one after another (CSS keyframes, see index.html)
 *   - hovering / focusing / tapping a segment or its legend row highlights it,
 *     dims the rest and swaps the centre text (label, amount, share)
 *   - legend rows slide in after the ring is drawn
 *
 * Markup comes from DonutChart.html(opts) (used by index.html's viewDetail);
 * interaction is wired once through delegated listeners, so the app can
 * re-render the page freely.
 * ========================================================================== */
(function () {
  'use strict';

  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }

  /**
   * opts: { segments:[{label,color,share(0..1),amountTxt,pctTxt}],
   *         totalLabel, totalTxt, size=200, stroke=26, duration=1.1 }
   */
  function html(o) {
    var size = o.size || 200, sw = o.stroke || 26, dur = o.duration || 1.1;
    var r = size / 2 - sw / 2, C = 2 * Math.PI * r, c = size / 2;
    var segs = (o.segments || []).filter(function (s) { return s.share > 0; });
    var gap = segs.length > 1 ? sw * 0.55 : 0; // keeps round caps from overlapping neighbours
    var start = 0;
    var circles = segs.map(function (s, i) {
      // tiny shares get flat ends: a round cap would make them look bigger than they are
      var tiny = s.share * C < sw * 1.3;
      var len = tiny ? Math.max(1.5, s.share * C) : s.share * C - gap;
      var off = -(start * C + (tiny ? 0 : gap / 2));
      var delay = (start * dur).toFixed(3), d = Math.max(0.25, s.share * dur + 0.2).toFixed(3);
      start += s.share;
      return '<circle class="dn-seg" data-dn="' + i + '" tabindex="0" role="button" aria-label="' + esc(s.label + ': ' + s.pctTxt + ', ' + s.amountTxt) + '"' +
        ' cx="' + c + '" cy="' + c + '" r="' + r.toFixed(2) + '" fill="none" stroke="' + esc(s.color) + '" stroke-width="' + sw + '"' +
        ' stroke-linecap="' + (tiny ? 'butt' : 'round') + '" stroke-dashoffset="' + off.toFixed(2) + '"' +
        ' style="--len:' + len.toFixed(2) + ';--c:' + C.toFixed(2) + ';--d:' + delay + 's;--t:' + d + 's;--glow:' + esc(s.color) + '"></circle>';
    }).join('');
    var legend = segs.map(function (s, i) {
      return '<div class="dn-row" data-dn="' + i + '" style="--ld:' + (dur + 0.1 + i * 0.08).toFixed(2) + 's">' +
        '<span class="dn-dot" style="background:' + esc(s.color) + '"></span>' +
        '<span class="dn-name">' + esc(s.label) + '</span>' +
        '<span class="dn-pct">' + esc(s.pctTxt) + '</span>' +
        '<span class="dn-amt">' + esc(s.amountTxt) + '</span></div>';
    }).join('');
    var data = JSON.stringify(segs.map(function (s) { return [s.label, s.amountTxt, s.pctTxt]; }));
    return '<div class="dn-root" data-dn-total="' + esc(JSON.stringify([o.totalLabel, o.totalTxt])) + '" data-dn-segs="' + esc(data) + '">' +
      '<div class="dn-chart" style="width:' + size + 'px;height:' + size + 'px">' +
      '<svg width="' + size + '" height="' + size + '" viewBox="0 0 ' + size + ' ' + size + '" aria-hidden="false">' +
      '<circle cx="' + c + '" cy="' + c + '" r="' + r.toFixed(2) + '" fill="none" class="dn-track" stroke-width="' + sw + '"></circle>' +
      '<g transform="rotate(-90 ' + c + ' ' + c + ')">' + circles + '</g></svg>' +
      '<div class="dn-center" style="inset:' + Math.round(sw * 1.25) + 'px" aria-live="polite"><div class="dn-in">' +
      '<div class="dn-l">' + esc(o.totalLabel) + '</div><div class="dn-v">' + esc(o.totalTxt) + '</div><div class="dn-p"></div>' +
      '</div></div></div>' +
      '<div class="dn-legend">' + legend + '</div></div>';
  }

  /* ---------------- interaction (delegated, set up once) ---------------- */
  function setActive(root, idx) {
    var cur = root.getAttribute('data-dn-active');
    var next = idx == null ? '' : String(idx);
    if (cur === next) return;
    root.setAttribute('data-dn-active', next);
    root.classList.toggle('dn-has', next !== '');
    var els = root.querySelectorAll('[data-dn]');
    for (var i = 0; i < els.length; i++) els[i].classList.toggle('on', els[i].getAttribute('data-dn') === next);
    var inner = root.querySelector('.dn-in');
    var l, v, p = '';
    try {
      if (next === '') { var t = JSON.parse(root.getAttribute('data-dn-total')); l = t[0]; v = t[1]; }
      else { var s = JSON.parse(root.getAttribute('data-dn-segs'))[+next]; l = s[0]; v = s[1]; p = s[2]; }
    } catch (e) { return; }
    inner.querySelector('.dn-l').textContent = l;
    inner.querySelector('.dn-v').textContent = v;
    inner.querySelector('.dn-p').textContent = p;
    inner.classList.remove('pop'); void inner.offsetWidth; inner.classList.add('pop'); // restart the swap animation
  }
  function target(e) {
    var el = e.target && e.target.closest ? e.target.closest('[data-dn]') : null;
    var root = el ? el.closest('.dn-root') : null;
    return root ? { root: root, idx: el.getAttribute('data-dn') } : null;
  }
  document.addEventListener('mouseover', function (e) {
    var t = target(e); if (t) setActive(t.root, t.idx);
  });
  document.addEventListener('mouseout', function (e) {
    var t = target(e); if (!t) return;
    var to = e.relatedTarget && e.relatedTarget.closest ? e.relatedTarget.closest('[data-dn]') : null;
    if (to && to.closest('.dn-root') === t.root) return;
    setActive(t.root, null);
  });
  document.addEventListener('focusin', function (e) { var t = target(e); if (t) setActive(t.root, t.idx); });
  document.addEventListener('focusout', function (e) { var t = target(e); if (t) setActive(t.root, null); });
  // touch: tapping a segment selects it (the emulated mouseover may already
  // have done so); tapping anywhere else releases it via the emulated mouseout
  document.addEventListener('click', function (e) {
    var t = target(e); if (t && e.pointerType !== 'mouse') setActive(t.root, t.idx);
  });

  window.DonutChart = { html: html };
})();
