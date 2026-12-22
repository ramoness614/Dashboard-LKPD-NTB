/* =============================================================================
 * Region skyline (Beranda › Perbandingan Antar Daerah)
 *
 * One scene, two views: a heat map of kab/kota (columns) × metrics (rows)
 * seen straight down, and the same grid seen from the corner as an isometric
 * skyline. Switching swings one camera between the two while the bars rise
 * (or settle) in a wave from the first region to the last.
 *
 * Plain canvas 2D, no dependencies. Colour level and bar height are relative
 * within each metric row (the metrics differ by orders of magnitude).
 * Hover/tap a cell for its value, click opens the region detail, arrow keys
 * walk the grid, hover a legend swatch to isolate a level, drag to orbit in 3D
 * (double-click resets). The active metric row is emphasised.
 *
 * Adapted from the "Contribution Skyline" concept (daily heat map → skyline).
 *
 * API: window.NTBSkyline.mount(host, {
 *   cols:[{id,label,name}], rows:[{id,label}], values:[[row][col]] (numbers),
 *   activeRow, fmt(v) -> string, onCellClick(colId,rowId), dark })
 * ========================================================================== */
(function () {
  'use strict';

  /* ---------------- maths ---------------- */
  function clamp01(v) { return v > 0 ? (v < 1 ? v : 1) : 0; }
  function lerp(a, b, t) { return a + (b - a) * t; }
  function easeInOutCubic(x) { var t = clamp01(x); return t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2; }
  function easeOutCubic(x) { return 1 - Math.pow(1 - clamp01(x), 3); }
  function smoothstep(a, b, x) { var t = clamp01((x - a) / (b - a)); return t * t * (3 - 2 * t); }

  var WAVE = 0.42;
  function riseAt(t, col, cols, row, rows) {
    var d = (cols > 1 ? col / (cols - 1) : 0) * 0.36 + (rows > 1 ? row / (rows - 1) : 0) * 0.06;
    return easeOutCubic((t - d) / (1 - WAVE));
  }
  var DEG = Math.PI / 180;
  var YAW_3D = 30 * DEG, ELEV_3D = 34 * DEG;
  var YAW_RANGE = [6 * DEG, 72 * DEG], ELEV_RANGE = [18 * DEG, 62 * DEG];
  function camera(e, dYaw, dElev) {
    var yaw = Math.min(YAW_RANGE[1], Math.max(0, lerp(0, YAW_3D + (dYaw || 0), e)));
    var elev = lerp(Math.PI / 2, Math.min(ELEV_RANGE[1], Math.max(ELEV_RANGE[0], ELEV_3D + (dElev || 0))), e);
    return { cs: Math.cos(yaw), sn: Math.sin(yaw), se: Math.sin(elev), ce: Math.cos(elev) };
  }
  function project(c, x, y, z) { return [x * c.cs - y * c.sn, (x * c.sn + y * c.cs) * c.se - z * c.ce]; }
  function levelOf(v, max) { return v <= 0 ? 0 : max <= 0 ? 4 : 1 + Math.min(3, Math.floor((v / max) * 4)); }
  function barHeight(v, max) { return v > 0 && max > 0 ? 0.35 + Math.pow(v / max, 0.85) * 4.2 : 0.15; }
  function mixRGB(a, b, t) { return [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t]; }
  function luminance(c) { return (0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2]) / 255; }
  function rgb(r, g, b) { return 'rgb(' + Math.round(r) + ',' + Math.round(g) + ',' + Math.round(b) + ')'; }
  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }

  var PALETTE = {
    light: ['#C9E2D3', '#7FC4A0', '#289865', '#15512F'],
    dark: ['#1C4A33', '#21774C', '#3FB47C', '#8BE3B5']
  };

  var probe = null;
  function toRGB(color, fallback) {
    if (!probe) { var c = document.createElement('canvas'); c.width = c.height = 1; probe = c.getContext('2d', { willReadFrequently: true }); }
    if (!probe) return fallback;
    probe.clearRect(0, 0, 1, 1);
    probe.fillStyle = 'rgba(0,0,0,0)';
    probe.fillStyle = color;
    probe.fillRect(0, 0, 1, 1);
    var d = probe.getImageData(0, 0, 1, 1).data;
    return d[3] < 8 ? fallback : [d[0], d[1], d[2]];
  }
  function pointInQuad(p, o, x, y) {
    var sign = 0;
    for (var k = 0; k < 4; k++) {
      var ax = p[o + k * 2], ay = p[o + k * 2 + 1], bx = p[o + ((k + 1) % 4) * 2], by = p[o + ((k + 1) % 4) * 2 + 1];
      var cross = (bx - ax) * (y - ay) - (by - ay) * (x - ax);
      if (Math.abs(cross) < 1e-9) continue;
      var s = cross > 0 ? 1 : -1;
      if (sign === 0) sign = s; else if (s !== sign) return false;
    }
    return sign !== 0;
  }
  function quadPath(ctx, p, o, r) {
    if (r < 0.3) {
      ctx.moveTo(p[o], p[o + 1]); ctx.lineTo(p[o + 2], p[o + 3]); ctx.lineTo(p[o + 4], p[o + 5]); ctx.lineTo(p[o + 6], p[o + 7]); ctx.closePath();
      return;
    }
    ctx.moveTo((p[o + 6] + p[o]) / 2, (p[o + 7] + p[o + 1]) / 2);
    for (var k = 0; k < 4; k++) { var b = (k + 1) % 4; ctx.arcTo(p[o + k * 2], p[o + k * 2 + 1], p[o + b * 2], p[o + b * 2 + 1], r); }
    ctx.closePath();
  }

  /* ---------------- state ---------------- */
  var root, stage, canvas, ctx, tip, statsEl, legendEl, hintEl, toggle;
  var opts = null, built = false;
  var view = '3d', t = 0, target = 0, entered = false;
  var yaw = 0, elev = 0, yawGoal = 0, elevGoal = 0;
  var W = 0, H2 = 0, H3 = 0, Hmax = 0, lastH = -1, dpr = 1, gutter = 0;
  var font = '600 10px sans-serif', fontRow = '600 10.5px sans-serif';
  var col = new Float32Array(15), colGoal = new Float32Array(15), colReady = false;
  var fg = [23, 39, 30], bg = [255, 255, 255], isDark = false;
  var C = 0, R = 0, n = 0;
  var cx = new Float32Array(0), cy = new Float32Array(0), lv = new Uint8Array(0), hgt = new Float32Array(0), zs = new Float32Array(0);
  var hover = new Float32Array(0), dim = new Float32Array(0), polys = new Float32Array(0), faces = new Uint8Array(0), order = [];
  var hovered = -1, pinned = -1, activeIdx = -1, legendLevel = -1, activeRow = -1;
  var raf = 0, last = 0, reduced = false, drag = null;

  function build() {
    root = document.createElement('section');
    root.className = 'sky-root';
    root.innerHTML =
      '<div class="sky-top"><span class="sky-cap"></span>' +
      '<div class="sky-toggle" role="group" aria-label="Tampilan grafik"><span class="sky-thumb" aria-hidden="true"></span>' +
      '<button type="button" data-v="2d" title="Heat map datar" aria-label="Heat map datar"><svg viewBox="0 0 16 16" width="14" height="14" aria-hidden="true"><rect x="1.5" y="1.5" width="5.5" height="5.5" rx="1" fill="currentColor"/><rect x="9" y="1.5" width="5.5" height="5.5" rx="1" fill="currentColor"/><rect x="1.5" y="9" width="5.5" height="5.5" rx="1" fill="currentColor"/><rect x="9" y="9" width="5.5" height="5.5" rx="1" fill="currentColor"/></svg></button>' +
      '<button type="button" data-v="3d" title="Skyline 3D" aria-label="Skyline 3D"><svg viewBox="0 0 16 16" width="14" height="14" aria-hidden="true"><path d="M8 1.2 14.2 4.6v6.8L8 14.8 1.8 11.4V4.6Z" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linejoin="round"/><path d="M1.8 4.6 8 8l6.2-3.4M8 8v6.8" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linejoin="round"/></svg></button>' +
      '</div></div>' +
      '<div class="sky-frame"><div class="sky-stage"><canvas tabindex="0" role="img"></canvas></div>' +
      '<div class="sky-tip" role="tooltip"></div></div>' +
      '<div class="sky-stats"></div>' +
      '<div class="sky-foot"><span class="sky-hint"></span><div class="sky-legend"></div></div>';
    stage = root.querySelector('.sky-stage');
    canvas = root.querySelector('canvas');
    ctx = canvas.getContext('2d');
    tip = root.querySelector('.sky-tip');
    statsEl = root.querySelector('.sky-stats');
    legendEl = root.querySelector('.sky-legend');
    hintEl = root.querySelector('.sky-hint');
    toggle = root.querySelector('.sky-toggle');
    toggle.addEventListener('click', function (e) {
      var b = e.target.closest('button[data-v]'); if (!b) return;
      setView(b.getAttribute('data-v'));
    });
    legendEl.addEventListener('mouseover', function (e) {
      var s = e.target.closest('[data-lv]'); if (s) { legendLevel = +s.getAttribute('data-lv'); kick(); }
    });
    legendEl.addEventListener('mouseleave', function () { legendLevel = -1; kick(); });
    legendEl.addEventListener('click', function (e) {
      var s = e.target.closest('[data-lv]'); if (!s) return;
      var l = +s.getAttribute('data-lv'); legendLevel = legendLevel === l ? -1 : l; kick();
    });

    var mq = window.matchMedia ? matchMedia('(prefers-reduced-motion: reduce)') : null;
    reduced = !!(mq && mq.matches);

    canvas.addEventListener('pointerdown', onDown);
    canvas.addEventListener('pointermove', onMove);
    canvas.addEventListener('pointerup', onUp);
    canvas.addEventListener('pointercancel', function () { drag = null; });
    canvas.addEventListener('pointerleave', function () { if (drag) return; hovered = -1; refreshActive(); });
    canvas.addEventListener('dblclick', function () { yawGoal = 0; elevGoal = 0; kick(); });
    canvas.addEventListener('keydown', onKey);
    canvas.addEventListener('blur', function () { pinned = -1; refreshActive(); });

    if (window.ResizeObserver) new ResizeObserver(function () { if (Math.round(stage.clientWidth) !== W) relayout(); }).observe(stage);
    if ('IntersectionObserver' in window) {
      var io = new IntersectionObserver(function (en) {
        if (en.some(function (x) { return x.isIntersecting; })) { enter(); io.disconnect(); }
      }, { threshold: 0.35 });
      io.observe(stage);
    } else enter();
    built = true;
  }

  function enter() {
    if (entered) return;
    entered = true;
    if (reduced) t = view === '3d' ? 1 : 0;
    setTarget();
  }
  function setView(v) {
    view = v === '2d' ? '2d' : '3d';
    root.classList.toggle('is3d', view === '3d');
    hintEl.textContent = view === '3d' ? 'Seret untuk memutar · klik sel untuk detail' : 'Arahkan ke sel untuk nilai · klik untuk detail';
    setTarget();
  }
  function setTarget() {
    var goal = view === '3d' ? 1 : 0;
    if (!entered) return;
    if (goal !== target) {
      target = goal;
      if (goal === 0) { yawGoal = 0; elevGoal = 0; }
      canvas.style.cursor = target === 1 ? 'grab' : 'default';
      kick();
    }
  }

  /* ---------------- data / theme / layout ---------------- */
  function load() {
    C = opts.cols.length; R = opts.rows.length; n = C * R;
    if (cx.length !== n) {
      cx = new Float32Array(n); cy = new Float32Array(n); lv = new Uint8Array(n); hgt = new Float32Array(n);
      zs = new Float32Array(n); hover = new Float32Array(n); dim = new Float32Array(n);
      polys = new Float32Array(n * 24); faces = new Uint8Array(n);
      order = []; for (var k = 0; k < n; k++) order.push(k);
    }
    for (var r = 0; r < R; r++) {
      var row = opts.values[r] || [], max = 0;
      for (var c = 0; c < C; c++) if (Math.abs(+row[c] || 0) > max) max = Math.abs(+row[c] || 0);
      for (c = 0; c < C; c++) {
        var i = r * C + c, v = Math.abs(+row[c] || 0);
        cx[i] = c; cy[i] = r; lv[i] = levelOf(v, max); hgt[i] = barHeight(v, max);
      }
    }
    activeRow = -1;
    for (r = 0; r < R; r++) if (opts.rows[r].id === opts.activeRow) activeRow = r;
    if (hovered >= n) hovered = -1;
    if (pinned >= n) pinned = -1;
  }

  function retheme() {
    var cs = getComputedStyle(root);
    fg = toRGB(cs.color, fg) || fg;
    bg = toRGB(cs.backgroundColor, null) || (luminance(fg) > 0.5 ? [21, 35, 28] : [255, 255, 255]);
    isDark = luminance(bg) < 0.45;
    var fam = cs.fontFamily || 'sans-serif';
    font = '700 9.5px ' + fam; fontRow = '600 10.5px ' + fam;
    var pal = PALETTE[isDark ? 'dark' : 'light'];
    var all = [mixRGB(bg, fg, isDark ? 0.11 : 0.075)].concat(pal.map(function (c) { return toRGB(c, fg); }));
    for (var k = 0; k < 5; k++) for (var ch = 0; ch < 3; ch++) colGoal[k * 3 + ch] = all[k][ch];
    if (!colReady || reduced) { col.set(colGoal); colReady = true; }
    ctx.font = fontRow;
    var lw = 0;
    (opts.rows || []).forEach(function (r) { lw = Math.max(lw, ctx.measureText(r.label).width); });
    gutter = Math.ceil(lw) + 10;
    var names = ['Kosong', 'Rendah', 'Sedang', 'Tinggi', 'Tertinggi'];
    legendEl.innerHTML = '<span>Rendah</span>' + all.map(function (c, i) {
      return '<button type="button" data-lv="' + i + '" title="' + names[i] + ' (relatif per metrik)" aria-label="Sorot ' + names[i].toLowerCase() + '" style="background:' + rgb(c[0], c[1], c[2]) + '"></button>';
    }).join('') + '<span>Tinggi</span>';
    kick();
  }

  function extent(cam, e, full) {
    var w = lerp(0.86, 0.72, e), off = (1 - w) / 2;
    var minx = Infinity, maxx = -Infinity, miny = Infinity, maxy = -Infinity;
    function add(x, y, z) {
      var p = project(cam, x, y, z);
      if (p[0] < minx) minx = p[0]; if (p[0] > maxx) maxx = p[0];
      if (p[1] < miny) miny = p[1]; if (p[1] > maxy) maxy = p[1];
    }
    for (var i = 0; i < n; i++) {
      var x0 = cx[i] + off, y0 = cy[i] + off, z = full ? hgt[i] * e : zs[i];
      add(x0, y0, z); add(x0 + w, y0, z); add(x0, y0 + w, z);
      add(x0 + w, y0 + w, 0); add(x0, y0 + w, 0); add(x0 + w, y0, 0);
    }
    // room for labels: regions along the front edge, metrics along the left edge (3D)
    add(0, R + 1.1 * e, 0); add(C, R + 1.1 * e, 0);
    add(-2.4 * e, 0, 0); add(-2.4 * e, R, 0);
    return { minx: minx, maxx: maxx, miny: miny, maxy: maxy };
  }

  function relayout() {
    var w = Math.round(stage.clientWidth);
    if (!w || !n) return;
    W = w;
    dpr = Math.min(2, window.devicePixelRatio || 1);
    var b2 = extent(camera(0), 0, true);
    H2 = 18 + 4 + ((b2.maxy - b2.miny) / (b2.maxx - b2.minx)) * (W - gutter - 4);
    var b3 = extent(camera(1), 1, true);
    var natural = ((b3.maxy - b3.miny) / (b3.maxx - b3.minx)) * (W - 28) + 28;
    H3 = Math.max(Math.min(natural, W * 0.72, 360), Math.min(natural, 200));
    Hmax = Math.ceil(Math.max(H2, H3));
    canvas.width = Math.round(W * dpr);
    canvas.height = Math.round(Hmax * dpr);
    canvas.style.width = W + 'px';
    canvas.style.height = Hmax + 'px';
    lastH = -1;
    draw();
  }

  function renderStats() {
    var r = activeRow >= 0 ? activeRow : 0;
    var row = opts.values[r] || [], vals = [];
    for (var c = 0; c < C; c++) vals.push({ v: +row[c] || 0, c: opts.cols[c] });
    if (!vals.length) { statsEl.innerHTML = ''; return; }
    var total = vals.reduce(function (s, x) { return s + x.v; }, 0);
    var sorted = vals.slice().sort(function (a, b) { return b.v - a.v; });
    var hi = sorted[0], lo = sorted[sorted.length - 1];
    var f = opts.fmt || String;
    var blocks = [
      ['Total ' + opts.rows[r].label, f(total), C + ' kab/kota'],
      ['Tertinggi', f(hi.v), hi.c.name],
      ['Terendah', f(lo.v), lo.c.name],
      ['Rata-rata', f(total / C), 'per kab/kota']
    ];
    statsEl.innerHTML = blocks.map(function (b) {
      return '<div class="sky-stat"><div class="sky-stat-l">' + esc(b[0]) + '</div><div class="sky-stat-v">' + esc(b[1]) + '</div><div class="sky-stat-s">' + esc(b[2]) + '</div></div>';
    }).join('');
  }

  /* ---------------- drawing ---------------- */
  function draw() {
    if (!W || !n) return;
    var e = easeInOutCubic(t);
    var cam = camera(e, yaw, elev);
    var Hc = lerp(H2, H3, e);
    if (Math.abs(Hc - lastH) > 0.2) { stage.style.height = Hc.toFixed(1) + 'px'; lastH = Hc; }
    for (var i = 0; i < n; i++) zs[i] = riseAt(t, cx[i], C, cy[i], R) * hgt[i];
    var b = extent(cam, e, false);
    var pad = lerp(2, 10, e);
    var left = pad + gutter * (1 - e), top = pad + 18 * (1 - e);
    var aw = W - left - pad, ah = Hc - top - pad;
    var bw = Math.max(1e-6, b.maxx - b.minx), bh = Math.max(1e-6, b.maxy - b.miny);
    var s = Math.min(aw / bw, ah / bh);
    var ox = left + (aw - bw * s) / 2 - b.minx * s;
    var oy = top + (ah - bh * s) / 2 - b.miny * s;
    var cs = cam.cs, sn = cam.sn, se = cam.se, ce = cam.ce;
    function px(x, y) { return ox + (x * cs - y * sn) * s; }
    function py(x, y, z) { return oy + ((x * sn + y * cs) * se - z * ce) * s; }

    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, W, Hmax);
    order.sort(function (a, c2) { return ((cx[a] + 0.5) * sn + (cy[a] + 0.5) * cs) - ((cx[c2] + 0.5) * sn + (cy[c2] + 0.5) * cs); });

    var w = lerp(0.86, 0.72, e), off = (1 - w) / 2;
    var radius = lerp(0.14, 0.03, e) * s, outline = (1 - e) * 0.07, lift = 0.5 * e;
    var ex = col[0], ey = col[1], ez = col[2];

    for (var k = 0; k < n; k++) {
      i = order[k];
      var x0 = cx[i] + off, y0 = cy[i] + off, x1 = x0 + w, y1 = y0 + w;
      var z = zs[i] + hover[i] * lift, o = i * 24;
      polys[o] = px(x0, y0); polys[o + 1] = py(x0, y0, z);
      polys[o + 2] = px(x1, y0); polys[o + 3] = py(x1, y0, z);
      polys[o + 4] = px(x1, y1); polys[o + 5] = py(x1, y1, z);
      polys[o + 6] = px(x0, y1); polys[o + 7] = py(x0, y1, z);
      polys[o + 8] = px(x0, y1); polys[o + 9] = py(x0, y1, 0);
      polys[o + 10] = px(x1, y1); polys[o + 11] = py(x1, y1, 0);
      polys[o + 12] = polys[o + 4]; polys[o + 13] = polys[o + 5];
      polys[o + 14] = polys[o + 6]; polys[o + 15] = polys[o + 7];
      polys[o + 16] = px(x1, y0); polys[o + 17] = py(x1, y0, 0);
      polys[o + 18] = polys[o + 10]; polys[o + 19] = polys[o + 11];
      polys[o + 20] = polys[o + 4]; polys[o + 21] = polys[o + 5];
      polys[o + 22] = polys[o + 2]; polys[o + 23] = polys[o + 3];

      var tall = z * ce * s, f = 0;
      if (tall > 0.35 && w * cs * s > 0.35) f |= 1;
      if (tall > 0.35 && w * sn * s > 0.35) f |= 2;
      faces[i] = f;

      var L = lv[i] * 3, r = col[L], g = col[L + 1], bl = col[L + 2];
      var d = dim[i];
      if (d > 0.002) { r += (ex - r) * 0.7 * d; g += (ey - g) * 0.7 * d; bl += (ez - bl) * 0.7 * d; }
      var hv = hover[i];
      if (hv > 0.002) { var m = 0.16 * hv; r += (fg[0] - r) * m; g += (fg[1] - g) * m; bl += (fg[2] - bl) * m; }
      if (f & 1) { ctx.beginPath(); quadPath(ctx, polys, o + 8, 0); ctx.fillStyle = rgb(r * 0.84, g * 0.84, bl * 0.84); ctx.fill(); }
      if (f & 2) { ctx.beginPath(); quadPath(ctx, polys, o + 16, 0); ctx.fillStyle = rgb(r * 0.68, g * 0.68, bl * 0.68); ctx.fill(); }
      ctx.beginPath(); quadPath(ctx, polys, o, radius); ctx.fillStyle = rgb(r, g, bl); ctx.fill();
      if (outline > 0.004) { ctx.strokeStyle = 'rgba(' + fg[0] + ',' + fg[1] + ',' + fg[2] + ',' + outline.toFixed(3) + ')'; ctx.lineWidth = 1; ctx.stroke(); }
      if (hv > 0.02) { ctx.strokeStyle = 'rgba(' + fg[0] + ',' + fg[1] + ',' + fg[2] + ',' + (0.85 * hv).toFixed(3) + ')'; ctx.lineWidth = 1.5; ctx.stroke(); }
    }

    // labels: regions on top + metrics on the left in 2D; along the front/left edges in 3D
    var muted = mixRGB(bg, fg, 0.6), strong = mixRGB(bg, fg, 0.92);
    var a2 = 1 - smoothstep(0, 0.4, e), a3 = smoothstep(0.62, 1, e);
    function fill(c, a) { return 'rgba(' + Math.round(c[0]) + ',' + Math.round(c[1]) + ',' + Math.round(c[2]) + ',' + a.toFixed(3) + ')'; }
    function colLabels(alpha, yWorld, baseline, dy) {
      // shrink the font (down to 7.5px) until the widest region label fits its column
      ctx.font = font;
      var widest = 0, cell = Math.abs(px(1.5, yWorld) - px(0.5, yWorld));
      for (var q = 0; q < C; q++) widest = Math.max(widest, ctx.measureText(opts.cols[q].label).width);
      var size = Math.max(7.5, Math.min(9.5, 9.5 * (cell - 3) / Math.max(1, widest)));
      ctx.font = font.replace('9.5px', size.toFixed(1) + 'px');
      ctx.textAlign = 'center'; ctx.textBaseline = baseline;
      var edge = -Infinity;
      for (var c = 0; c < C; c++) {
        var lab = opts.cols[c].label, tw = ctx.measureText(lab).width;
        var x = px(c + 0.5, yWorld), y = py(c + 0.5, yWorld, 0) + dy;
        if (x - tw / 2 < edge || x + tw / 2 > W + 2) continue;
        ctx.fillStyle = fill(muted, alpha);
        ctx.fillText(lab, x, y);
        edge = x + tw / 2 + 2;
      }
    }
    function rowLabels(alpha, xWorld) {
      ctx.font = fontRow; ctx.textAlign = 'right'; ctx.textBaseline = 'middle';
      // rows too close on screen (tilted view, narrow card): label only the active metric
      var gap = R > 1 ? Math.abs(py(xWorld, 1.5, 0) - py(xWorld, 0.5, 0)) : 99;
      for (var r = 0; r < R; r++) {
        if (gap < 14 && r !== activeRow && activeRow >= 0) continue;
        ctx.fillStyle = fill(r === activeRow ? strong : muted, alpha);
        ctx.fillText(opts.rows[r].label, px(xWorld, r + 0.5) - 6, py(xWorld, r + 0.5, 0));
      }
    }
    if (a2 > 0.004) { colLabels(a2, -0.15, 'bottom', -2); rowLabels(a2, 0); }
    if (a3 > 0.004) { colLabels(a3, R + 0.3, 'top', 2); rowLabels(a3, -0.2); }

    // tooltip rides the active cell through morphs and orbits
    if (activeIdx >= 0 && activeIdx < n) {
      i = activeIdx;
      var zz = zs[i] + hover[i] * lift;
      var tx = px(cx[i] + 0.5, cy[i] + 0.5);
      var ty = Math.min(py(cx[i] + off, cy[i] + off, zz), py(cx[i] + off + w, cy[i] + off, zz), py(cx[i] + off, cy[i] + off + w, zz));
      var tipW = tip.offsetWidth, half = tipW / 2;
      var cxp = Math.min(W - half - 2, Math.max(half + 2, tx));
      tip.style.transform = 'translate(' + (cxp - half).toFixed(1) + 'px,' + (ty - 8).toFixed(1) + 'px) translateY(-100%)';
      tip.style.setProperty('--arrow', (tx - cxp + half).toFixed(1) + 'px');
    }
  }

  function tick(now) {
    raf = 0;
    var dt = Math.min(0.05, Math.max(0, (now - last) / 1000));
    last = now;
    var moving = false;
    if (t !== target) {
      var step = reduced ? 1 : (dt * 1000) / 1300;
      t = target > t ? Math.min(target, t + step) : Math.max(target, t - step);
      moving = true;
    }
    var ko = reduced ? 1 : 1 - Math.exp(-dt * 12);
    yaw += (yawGoal - yaw) * ko; elev += (elevGoal - elev) * ko;
    if (Math.abs(yawGoal - yaw) > 1e-4 || Math.abs(elevGoal - elev) > 1e-4) moving = true; else { yaw = yawGoal; elev = elevGoal; }
    var kc = reduced ? 1 : 1 - Math.exp(-dt * 7);
    for (var k = 0; k < 15; k++) {
      var dd = colGoal[k] - col[k];
      if (Math.abs(dd) > 0.4) { col[k] += dd * kc; moving = true; } else col[k] = colGoal[k];
    }
    var kh = reduced ? 1 : 1 - Math.exp(-dt * 16), kd = reduced ? 1 : 1 - Math.exp(-dt * 10);
    for (var i = 0; i < n; i++) {
      var hg = i === activeIdx ? 1 : 0;
      var dg = (legendLevel >= 0 && lv[i] !== legendLevel) ? 1 : (legendLevel < 0 && activeRow >= 0 && cy[i] !== activeRow) ? 0.55 : 0;
      if (hover[i] !== hg) { hover[i] = Math.abs(hg - hover[i]) < 0.003 ? hg : hover[i] + (hg - hover[i]) * kh; moving = true; }
      if (dim[i] !== dg) { dim[i] = Math.abs(dg - dim[i]) < 0.003 ? dg : dim[i] + (dg - dim[i]) * kd; moving = true; }
    }
    draw();
    if (moving && root.isConnected) raf = requestAnimationFrame(tick);
  }
  function kick() {
    if (raf || !root || !root.isConnected) return;
    last = performance.now();
    raf = requestAnimationFrame(tick);
  }

  /* ---------------- interaction ---------------- */
  function showTip(i) {
    if (i < 0) { tip.classList.remove('show'); return; }
    var c = opts.cols[cx[i]], r = opts.rows[cy[i]], v = (opts.values[cy[i]] || [])[cx[i]];
    tip.innerHTML = '<b>' + esc(c.name) + '</b><span> · ' + esc(r.label) + ' ' + esc((opts.fmt || String)(+v || 0)) + '</span>';
    tip.classList.add('show');
  }
  function refreshActive() {
    var next = hovered >= 0 ? hovered : pinned;
    if (next === activeIdx) return;
    activeIdx = next;
    showTip(next);
    kick();
  }
  function hit(x, y) {
    for (var k = n - 1; k >= 0; k--) {
      var i = order[k], o = i * 24;
      if (pointInQuad(polys, o, x, y)) return i;
      if (faces[i] & 1 && pointInQuad(polys, o + 8, x, y)) return i;
      if (faces[i] & 2 && pointInQuad(polys, o + 16, x, y)) return i;
    }
    return -1;
  }
  function local(ev) { var r = canvas.getBoundingClientRect(); return [ev.clientX - r.left, ev.clientY - r.top]; }
  function onDown(ev) {
    if (ev.button !== 0) return;
    var can = target === 1;
    drag = { id: ev.pointerId, x: ev.clientX, y: ev.clientY, yaw: yawGoal, elev: elevGoal, moved: false, orbit: can, mouse: ev.pointerType === 'mouse' };
    if (can) { try { canvas.setPointerCapture(ev.pointerId); } catch (e) { /* optional */ } }
  }
  function onMove(ev) {
    if (drag && drag.orbit && ev.pointerId === drag.id) {
      var dx = ev.clientX - drag.x, dyy = ev.clientY - drag.y;
      if (drag.moved || Math.hypot(dx, dyy) > 4) {
        drag.moved = true;
        yawGoal = Math.min(YAW_RANGE[1] - YAW_3D, Math.max(YAW_RANGE[0] - YAW_3D, drag.yaw + dx * 0.006));
        if (drag.mouse) elevGoal = Math.min(ELEV_RANGE[1] - ELEV_3D, Math.max(ELEV_RANGE[0] - ELEV_3D, drag.elev + dyy * 0.004));
        canvas.style.cursor = 'grabbing';
        hovered = -1; refreshActive(); kick();
        return;
      }
    }
    if (ev.pointerType !== 'mouse') return;
    var p = local(ev), i = hit(p[0], p[1]);
    if (i !== hovered) { hovered = i; refreshActive(); }
    canvas.style.cursor = i >= 0 ? 'pointer' : target === 1 ? 'grab' : 'default';
  }
  function onUp(ev) {
    if (!drag || ev.pointerId !== drag.id) return;
    var wasMoved = drag.moved, mouse = drag.mouse;
    drag = null;
    if (canvas.hasPointerCapture && canvas.hasPointerCapture(ev.pointerId)) canvas.releasePointerCapture(ev.pointerId);
    canvas.style.cursor = target === 1 ? 'grab' : 'default';
    if (wasMoved) return;
    var p = local(ev), i = hit(p[0], p[1]);
    // mouse: click opens the region. touch: first tap shows the value, second tap opens it.
    if (i >= 0 && (mouse || i === pinned)) { open(i); return; }
    pinned = i === pinned ? -1 : i;
    if (!mouse) hovered = -1;
    refreshActive();
  }
  function open(i) {
    if (typeof opts.onCellClick === 'function') opts.onCellClick(opts.cols[cx[i]].id, opts.rows[cy[i]].id);
  }
  function onKey(ev) {
    var keys = ['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'Home', 'End', 'Escape', 'Enter', ' '];
    if (keys.indexOf(ev.key) < 0 || !n) return;
    ev.preventDefault();
    if (ev.key === 'Escape') { pinned = -1; hovered = -1; refreshActive(); return; }
    var i = pinned >= 0 ? pinned : activeIdx >= 0 ? activeIdx : (activeRow >= 0 ? activeRow * C : 0);
    if (ev.key === 'Enter' || ev.key === ' ') { if (pinned >= 0 || activeIdx >= 0) open(i); return; }
    if (pinned >= 0 || activeIdx >= 0) {
      var c = cx[i], r = cy[i];
      if (ev.key === 'ArrowLeft') c = Math.max(0, c - 1);
      if (ev.key === 'ArrowRight') c = Math.min(C - 1, c + 1);
      if (ev.key === 'ArrowUp') r = Math.max(0, r - 1);
      if (ev.key === 'ArrowDown') r = Math.min(R - 1, r + 1);
      if (ev.key === 'Home') c = 0;
      if (ev.key === 'End') c = C - 1;
      i = r * C + c;
    }
    pinned = i; hovered = -1; refreshActive();
  }

  /* ---------------- public ---------------- */
  window.NTBSkyline = {
    mount: function (host, o) {
      if (!host || !o || !o.cols || !o.rows) return;
      if (!built) build();
      opts = o;
      host.textContent = '';
      host.appendChild(root);
      if (!root.classList.contains('ready')) { root.classList.add('ready'); setView(view); }
      root.querySelector('.sky-cap').textContent = o.caption || '';
      canvas.setAttribute('aria-label', 'Perbandingan ' + o.rows.map(function (r) { return r.label; }).join(', ') + ' antar ' + o.cols.length + ' kabupaten/kota, ' + (view === '3d' ? 'skyline 3D' : 'heat map') + '. Gunakan tombol panah untuk membaca tiap sel.');
      hovered = -1; pinned = -1; activeIdx = -1; showTip(-1); // fresh page: no stale tooltip
      load();
      retheme();
      relayout();
      renderStats();
      kick();
    }
  };
})();
