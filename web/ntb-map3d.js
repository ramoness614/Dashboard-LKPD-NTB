/* =============================================================================
 * NTB 3D map (Beranda) — interactive extruded map of Nusa Tenggara Barat.
 *
 * Plain script (no build step). three.js is loaded lazily through the import
 * map in index.html ("three", "three/addons/"). Region outlines come from
 * window.NTB_MAP.ntb (real GeoJSON already projected to SVG coordinates).
 *
 *   - height of each kab/kota = realisasi belanja (relative to the largest)
 *   - colour = tingkat serapan, ranked among the 10 kab/kota (values often sit
 *     around or above 100%, so a fixed scale would paint every region alike)
 *   - gentle auto-sway, drag to rotate (mouse), hover tooltip, click/tap to
 *     focus a region and show its card; "Buka detail" uses the app's
 *     data-act="godetail" handler.
 *
 * API (window.NTB3D):
 *   mount(host, opts)  host: element to fill (its content is the 2D fallback)
 *                      opts: { regions:[{id,name,short,serapan,belanja,
 *                              serapanTxt,belanjaTxt,pendapatanTxt}],
 *                              dark, selected, onSelect(id|null) }
 *   select(id|null)    focus a region (null = whole province)
 *   hover(id|null)     highlight a region (e.g. from the list)
 * If WebGL or the CDN is unavailable, the host keeps the 2D SVG fallback.
 * ========================================================================== */
(function () {
  'use strict';

  var THREE = null, OrbitControls = null;
  var state = 'idle'; // idle | loading | ready | failed
  var pending = null; // {host, opts} waiting for three.js

  var wrap, canvasHost, labelsEl, tipEl, cardEl, resetBtn;
  var renderer, scene, camera, controls, group, hemi, sun, shadowPlane;
  var regions = {}; // id -> {mesh, outline, label, centroid, h, hTarget, lift, liftTarget, color, colorTarget, data}
  var opts = { regions: [], dark: false, selected: null };
  var selected = null, hovered = null, listHover = null;
  var running = false, lastTs = 0, idleUntil = 0, swayDir = 1;
  var zoom = 1, zoomTarget = 1, tween = null;
  var mapCenter = { x: 0, y: 0 }, mapW = 760;
  var reduceMotion = false, coarse = false;
  var raycaster, pointer, downPos = null, labelOrder = [];

  var HEIGHT_MIN = 4, HEIGHT_MAX = 30, SWAY = 0.45;

  function webglOk() {
    try {
      var c = document.createElement('canvas');
      return !!(window.WebGLRenderingContext && (c.getContext('webgl2') || c.getContext('webgl')));
    } catch (e) { return false; }
  }

  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }

  function load() {
    if (state !== 'idle') return;
    if (!window.NTB_MAP || !window.NTB_MAP.ntb || !webglOk()) { state = 'failed'; return; }
    state = 'loading';
    Promise.all([import('three'), import('three/addons/controls/OrbitControls.js')])
      .then(function (m) {
        THREE = m[0]; OrbitControls = m[1].OrbitControls;
        build();
        state = 'ready';
        if (pending && pending.host.isConnected) attach(pending.host, pending.opts);
        pending = null;
      })
      .catch(function (err) {
        state = 'failed'; pending = null;
        if (window.console) console.warn('[NTB3D] 3D map unavailable, keeping 2D map:', err);
      });
  }

  /* ---------------- geometry ---------------- */
  function parsePolys(path) {
    return path.split('M').filter(Boolean).map(function (sp) {
      return sp.replace(/Z/g, '').split('L').map(function (t) {
        var p = t.trim().split(/[ ,]+/); return [+p[0], +p[1]];
      });
    });
  }
  function inside(pt, poly) {
    var c = false;
    for (var i = 0, j = poly.length - 1; i < poly.length; j = i++) {
      var xi = poly[i][0], yi = poly[i][1], xj = poly[j][0], yj = poly[j][1];
      if (((yi > pt[1]) !== (yj > pt[1])) && (pt[0] < (xj - xi) * (pt[1] - yi) / (yj - yi) + xi)) c = !c;
    }
    return c;
  }
  function centroid(polys) { // area-weighted centroid of the largest polygon
    var best = null, bestA = 0;
    polys.forEach(function (p) {
      var a = 0, cx = 0, cy = 0;
      for (var i = 0; i < p.length; i++) {
        var q = p[i], r = p[(i + 1) % p.length], k = q[0] * r[1] - r[0] * q[1];
        a += k; cx += (q[0] + r[0]) * k; cy += (q[1] + r[1]) * k;
      }
      a /= 2;
      if (Math.abs(a) > bestA) { bestA = Math.abs(a); best = [cx / (6 * a), cy / (6 * a)]; }
    });
    return best;
  }

  function build() {
    var src = window.NTB_MAP.ntb.regions;
    var all = {};
    var minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
    src.forEach(function (rg) {
      all[rg.id] = parsePolys(rg.path);
      all[rg.id].forEach(function (p) {
        p.forEach(function (q) {
          if (q[0] < minX) minX = q[0]; if (q[0] > maxX) maxX = q[0];
          if (q[1] < minY) minY = q[1]; if (q[1] > maxY) maxY = q[1];
        });
      });
    });
    mapCenter = { x: (minX + maxX) / 2, y: (minY + maxY) / 2 };
    mapW = maxX - minX;

    // DOM
    wrap = document.createElement('div');
    wrap.className = 'm3d-wrap';
    wrap.innerHTML =
      '<div class="m3d-canvas"></div><div class="m3d-labels" aria-hidden="true"></div>' +
      '<div class="m3d-tip" role="status"></div><div class="m3d-card"></div>' +
      '<button type="button" class="m3d-reset" title="Tampilkan seluruh NTB">Seluruh NTB</button>' +
      '<div class="m3d-hint">' + (('ontouchstart' in window) ? 'Ketuk daerah untuk detail' : 'Seret untuk memutar · klik daerah untuk detail') + '</div>';
    canvasHost = wrap.querySelector('.m3d-canvas');
    labelsEl = wrap.querySelector('.m3d-labels');
    tipEl = wrap.querySelector('.m3d-tip');
    cardEl = wrap.querySelector('.m3d-card');
    resetBtn = wrap.querySelector('.m3d-reset');
    resetBtn.addEventListener('click', function () { select(null); });
    cardEl.addEventListener('click', function (e) {
      if (e.target.closest('.m3d-close')) select(null);
    });

    reduceMotion = !!(window.matchMedia && matchMedia('(prefers-reduced-motion: reduce)').matches);
    coarse = !!(window.matchMedia && matchMedia('(pointer: coarse)').matches);

    renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true });
    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    renderer.setClearColor(0x000000, 0);
    renderer.shadowMap.enabled = true;
    renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    canvasHost.appendChild(renderer.domElement);

    scene = new THREE.Scene();
    camera = new THREE.PerspectiveCamera(30, 2, 1, 6000);

    hemi = new THREE.HemisphereLight(0xffffff, 0x3a5a46, 1.25);
    scene.add(hemi);
    sun = new THREE.DirectionalLight(0xffffff, 2.1);
    sun.position.set(-260, 520, 300);
    sun.castShadow = true;
    sun.shadow.mapSize.set(2048, 1024);
    var sc = sun.shadow.camera; sc.left = -470; sc.right = 470; sc.top = 260; sc.bottom = -260; sc.near = 10; sc.far = 1600;
    sun.shadow.bias = -0.0008;
    sun.shadow.radius = 4;
    scene.add(sun);

    shadowPlane = new THREE.Mesh(new THREE.PlaneGeometry(2400, 1400), new THREE.ShadowMaterial({ opacity: 0.18 }));
    shadowPlane.rotation.x = -Math.PI / 2;
    shadowPlane.position.y = -0.2;
    shadowPlane.receiveShadow = true;
    scene.add(shadowPlane);

    group = new THREE.Group();
    group.rotation.x = -Math.PI / 2; // shape XY plane -> ground; extrusion (local Z) -> world up
    scene.add(group);

    src.forEach(function (rg) {
      var polys = all[rg.id];
      // enclaves of other regions inside this one (e.g. Kota Mataram in Lombok Barat) become holes
      var holes = [];
      src.forEach(function (o) {
        if (o.id === rg.id) return;
        all[o.id].forEach(function (op) {
          polys.forEach(function (p, pi) {
            if (p.length > op.length && inside(op[0], p) && inside(op[Math.floor(op.length / 2)], p)) holes.push({ pi: pi, poly: op });
          });
        });
      });
      var toV = function (q) { return new THREE.Vector2(q[0] - mapCenter.x, -(q[1] - mapCenter.y)); };
      var shapes = polys.map(function (p, pi) {
        var s = new THREE.Shape(p.map(toV));
        holes.forEach(function (h) { if (h.pi === pi) s.holes.push(new THREE.Path(h.poly.map(toV))); });
        return s;
      });
      var geo = new THREE.ExtrudeGeometry(shapes, { depth: 1, bevelEnabled: false, curveSegments: 1 });
      var mat = new THREE.MeshStandardMaterial({ color: 0x9fd3b5, roughness: 0.62, metalness: 0.04, emissive: 0x000000 });
      var mesh = new THREE.Mesh(geo, mat);
      mesh.castShadow = true; mesh.receiveShadow = true;
      mesh.userData.id = rg.id;
      mesh.scale.z = 0.01;

      // crisp coastline on the top face (scales with the extrusion, stays on top)
      var lineMat = new THREE.LineBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0.75 });
      polys.forEach(function (p) {
        var pts = p.map(function (q) { return new THREE.Vector3(q[0] - mapCenter.x, -(q[1] - mapCenter.y), 1.002); });
        var ln = new THREE.LineLoop(new THREE.BufferGeometry().setFromPoints(pts), lineMat);
        mesh.add(ln);
      });
      group.add(mesh);

      var c = centroid(polys) || [rg.cx, rg.cy];
      var label = document.createElement('div');
      label.className = 'm3d-label';
      labelsEl.appendChild(label);

      regions[rg.id] = {
        mesh: mesh, lineMat: lineMat, label: label,
        centroid: { x: c[0] - mapCenter.x, z: c[1] - mapCenter.y },
        area: polys.reduce(function (s, p) { return s + Math.abs(THREE.ShapeUtils.area(p.map(function (q) { return new THREE.Vector2(q[0], q[1]); }))); }, 0),
        h: 0.01, hTarget: HEIGHT_MIN, lift: 0, liftTarget: 0,
        color: new THREE.Color(0x9fd3b5), colorTarget: new THREE.Color(0x9fd3b5), data: null
      };
    });

    // label priority: larger land area first
    labelOrder = Object.keys(regions).sort(function (a, b) { return regions[b].area - regions[a].area; });

    controls = new OrbitControls(camera, renderer.domElement);
    controls.enableDamping = true;
    controls.dampingFactor = 0.08;
    controls.enablePan = false;
    controls.enableZoom = false; // keep page scroll; zoom happens by focusing a region
    controls.minPolarAngle = 0.25;
    controls.maxPolarAngle = 1.2;
    controls.minAzimuthAngle = -1.0;
    controls.maxAzimuthAngle = 1.0;
    controls.rotateSpeed = 0.55;
    controls.autoRotate = !reduceMotion;
    controls.autoRotateSpeed = 0.35;
    if (coarse) controls.enabled = false; // touch: don't trap page scroll, tap to select
    controls.addEventListener('start', function () { idleUntil = Infinity; tween = null; });
    controls.addEventListener('end', function () { idleUntil = performance.now() + 5000; });

    // initial view: slightly from the south, tilted
    controls.target.set(0, 0, 8);
    var d = baseDistance();
    camera.position.set(0, d * Math.cos(0.7), 8 + d * Math.sin(0.7));
    camera.lookAt(controls.target);

    raycaster = new THREE.Raycaster();
    pointer = new THREE.Vector2();
    var el = renderer.domElement;
    el.addEventListener('pointermove', onMove);
    el.addEventListener('pointerleave', function () { setHover(null); tipEl.style.opacity = '0'; });
    el.addEventListener('pointerdown', function (e) { downPos = [e.clientX, e.clientY]; });
    el.addEventListener('pointerup', onUp);

    if (window.ResizeObserver) new ResizeObserver(resize).observe(canvasHost);
    document.addEventListener('visibilitychange', function () { if (!document.hidden) start(); });
  }

  /* ---------------- camera ---------------- */
  function baseDistance() {
    var w = canvasHost && canvasHost.clientWidth || 700, h = canvasHost && canvasHost.clientHeight || 380;
    var aspect = Math.max(0.5, w / h);
    var vf = THREE.MathUtils.degToRad(camera.fov);
    var hf = 2 * Math.atan(Math.tan(vf / 2) * aspect);
    var byW = (mapW * (aspect < 1.6 ? 0.64 : 0.5)) / Math.tan(hf / 2); // narrow boxes: room for the sway
    var byH = 230 / Math.tan(vf / 2);
    return Math.max(byW, byH);
  }
  function focusOn(id) {
    var r = id && regions[id];
    var from = controls.target.clone();
    var to = r ? new THREE.Vector3(r.centroid.x, r.hTarget * 0.5, r.centroid.z) : new THREE.Vector3(0, 0, 8);
    var area = r ? Math.max(40, Math.sqrt(new THREE.Box3().setFromObject(r.mesh).getSize(new THREE.Vector3()).lengthSq())) : 0;
    var zTo = r ? Math.min(0.75, Math.max(0.38, area / mapW * 1.25)) : 1;
    tween = { t0: performance.now(), dur: reduceMotion ? 1 : 950, from: from, to: to, z0: zoom, z1: zTo };
    idleUntil = performance.now() + 2500;
  }
  function ease(t) { return t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2; }

  /* ---------------- interaction ---------------- */
  function pick(e) {
    var rect = renderer.domElement.getBoundingClientRect();
    pointer.x = ((e.clientX - rect.left) / rect.width) * 2 - 1;
    pointer.y = -((e.clientY - rect.top) / rect.height) * 2 + 1;
    raycaster.setFromCamera(pointer, camera);
    var hits = raycaster.intersectObjects(group.children, false);
    return hits.length ? hits[0].object.userData.id : null;
  }
  function onMove(e) {
    if (e.pointerType === 'touch') return;
    var id = pick(e);
    setHover(id);
    renderer.domElement.style.cursor = id ? 'pointer' : 'grab';
    var r = id && regions[id];
    if (r && r.data) {
      var rect = canvasHost.getBoundingClientRect();
      tipEl.innerHTML = '<b>' + esc(r.data.name) + '</b><span>Serapan ' + esc(r.data.serapanTxt) + ' · Belanja ' + esc(r.data.belanjaTxt) + '</span>';
      var x = e.clientX - rect.left + 14, y = e.clientY - rect.top + 14;
      if (x + 230 > rect.width) x = e.clientX - rect.left - 230;
      tipEl.style.transform = 'translate(' + Math.round(x) + 'px,' + Math.round(y) + 'px)';
      tipEl.style.opacity = '1';
    } else tipEl.style.opacity = '0';
  }
  function onUp(e) {
    if (!downPos) return;
    var moved = Math.hypot(e.clientX - downPos[0], e.clientY - downPos[1]);
    downPos = null;
    if (moved > 6) return;
    select(pick(e)); // empty sea = back to the whole province
  }
  function setHover(id) {
    if (hovered === id) return;
    hovered = id;
    syncList();
  }
  function syncList() {
    var items = document.querySelectorAll('[data-m3d]');
    for (var i = 0; i < items.length; i++) {
      var id = items[i].getAttribute('data-m3d');
      items[i].classList.toggle('on', id === selected);
      items[i].classList.toggle('hov', id === hovered || id === listHover);
    }
  }

  function select(id) {
    if (id && !regions[id]) id = null;
    selected = id;
    Object.keys(regions).forEach(function (k) { regions[k].liftTarget = k === id ? 7 : 0; });
    if (THREE) focusOn(id);
    renderCard();
    syncList();
    if (typeof opts.onSelect === 'function') opts.onSelect(id);
  }
  function renderCard() {
    var r = selected && regions[selected];
    if (!r || !r.data) { cardEl.classList.remove('show'); resetBtn.classList.remove('show'); return; }
    var d = r.data;
    cardEl.innerHTML =
      '<button type="button" class="m3d-close" aria-label="Tutup">×</button>' +
      '<div class="m3d-card-name">' + esc(d.name) + '</div>' +
      '<div class="m3d-row"><span>Serapan anggaran</span><b>' + esc(d.serapanTxt) + '</b></div>' +
      '<div class="m3d-row"><span>Realisasi belanja</span><b>' + esc(d.belanjaTxt) + '</b></div>' +
      '<div class="m3d-row"><span>Realisasi pendapatan</span><b>' + esc(d.pendapatanTxt) + '</b></div>' +
      '<button type="button" class="m3d-go" data-act="godetail" data-region="' + esc(d.id) + '">Buka detail daerah →</button>';
    cardEl.classList.add('show');
    resetBtn.classList.add('show');
  }

  /* ---------------- data ---------------- */
  function applyData() {
    var list = opts.regions || [];
    var max = 0;
    list.forEach(function (d) { if (d.belanja > max) max = d.belanja; });
    var byId = {};
    list.forEach(function (d) { byId[d.id] = d; });
    var ranked = list.slice().sort(function (a, b) { return a.serapan - b.serapan; });
    var rank = {};
    ranked.forEach(function (d, i) { rank[d.id] = ranked.length > 1 ? i / (ranked.length - 1) : 0.5; });
    Object.keys(regions).forEach(function (id) {
      var r = regions[id], d = byId[id];
      r.data = d || null;
      var v = d && max > 0 ? Math.max(0, d.belanja) / max : 0;
      r.hTarget = HEIGHT_MIN + (HEIGHT_MAX - HEIGHT_MIN) * v;
      var tt = d ? rank[id] : 0;
      var light = (84 - tt * 54) / 100;
      if (opts.dark) light = Math.max(0.2, light * 0.9);
      r.colorTarget.setHSL(152 / 360, (36 + tt * 30) / 100, light);
      r.label.textContent = d ? (d.short || d.name) : '';
      r.label.classList.toggle('dark-text', light > 0.55);
      r.lineMat.color.set(opts.dark ? 0xcfe8d8 : 0xffffff);
      r.lineMat.opacity = opts.dark ? 0.45 : 0.8;
    });
    hemi.intensity = opts.dark ? 0.9 : 1.25;
    sun.intensity = opts.dark ? 1.7 : 2.1;
    shadowPlane.material.opacity = opts.dark ? 0.35 : 0.18;
    wrap.classList.toggle('m3d-dark', !!opts.dark);
    if (reduceMotion) Object.keys(regions).forEach(function (id) { regions[id].h = regions[id].hTarget; });
    renderCard();
  }

  /* ---------------- loop ---------------- */
  function resize() {
    if (!wrap || !wrap.isConnected) return;
    var w = canvasHost.clientWidth, h = canvasHost.clientHeight;
    if (!w || !h) return;
    renderer.setSize(w, h, false);
    camera.aspect = w / h;
    camera.updateProjectionMatrix();
  }
  function start() {
    if (running || state !== 'ready' || !wrap.isConnected) return;
    running = true; lastTs = performance.now();
    requestAnimationFrame(frame);
  }
  var tmpV, tmpPrev;
  function frame(ts) {
    if (!wrap.isConnected || document.hidden) { running = false; return; }
    var dt = Math.min(0.05, (ts - lastTs) / 1000); lastTs = ts;
    var k = 1 - Math.pow(0.0015, dt); // smoothing factor

    // camera tween (target + zoom)
    if (tween) {
      var t = Math.min(1, (ts - tween.t0) / tween.dur), e = ease(t);
      tmpPrev = tmpPrev || new THREE.Vector3();
      tmpPrev.copy(controls.target);
      controls.target.lerpVectors(tween.from, tween.to, e);
      camera.position.add(tmpPrev.sub(controls.target).negate()); // pan the camera with the target
      zoom = tween.z0 + (tween.z1 - tween.z0) * e;
      if (t >= 1) tween = null;
    }
    tmpV = tmpV || new THREE.Vector3();
    tmpV.copy(camera.position).sub(controls.target);
    var want = baseDistance() * zoom;
    var cur = tmpV.length();
    if (Math.abs(cur - want) > 0.5) { tmpV.setLength(cur + (want - cur) * (tween ? 1 : k)); camera.position.copy(controls.target).add(tmpV); }

    // gentle sway when idle
    var idle = ts > idleUntil && !reduceMotion;
    controls.autoRotate = idle;
    if (idle) {
      var az = controls.getAzimuthalAngle();
      if (az > SWAY) swayDir = -1; else if (az < -SWAY) swayDir = 1;
      controls.autoRotateSpeed = 0.35 * swayDir * -1;
    }
    controls.update(dt);

    // regions: height, lift, colour, highlight
    var hl = hovered || listHover;
    Object.keys(regions).forEach(function (id) {
      var r = regions[id];
      r.h += (r.hTarget - r.h) * k;
      r.lift += (r.liftTarget - r.lift) * k;
      r.color.lerp(r.colorTarget, k);
      r.mesh.scale.z = Math.max(0.01, r.h);
      r.mesh.position.z = r.lift;
      var m = r.mesh.material;
      m.color.copy(r.color);
      var glow = id === selected ? 0.22 : id === hl ? 0.12 : 0;
      m.emissive.setRGB(glow * 0.95, glow * 0.75, glow * 0.15);
    });

    renderer.render(scene, camera);

    // labels follow the top-centre of each region; overlapping ones are hidden,
    // the selected / hovered region always wins, then larger regions
    var w = canvasHost.clientWidth, h = canvasHost.clientHeight, placed = [];
    labelOrder.slice().sort(function (a, b) {
      return ((b === selected) * 2 + (b === hl)) - ((a === selected) * 2 + (a === hl));
    }).forEach(function (id) {
      var r = regions[id], em = id === selected || id === hl;
      tmpV.set(r.centroid.x, r.h + r.lift + 2, r.centroid.z).project(camera);
      var x = (tmpV.x * 0.5 + 0.5) * w, y = (-tmpV.y * 0.5 + 0.5) * h;
      var lw = (r.label.textContent.length * (em ? 7.6 : 6.6)) + (em ? 14 : 4), lh = em ? 20 : 14;
      var box = [x - lw / 2, y - lh, x + lw / 2, y];
      var vis = tmpV.z < 1 && x > -40 && x < w + 40 && y > -20 && y < h + 20 &&
        !placed.some(function (b) { return box[0] < b[2] && box[2] > b[0] && box[1] < b[3] && box[3] > b[1]; });
      if (vis) placed.push(box);
      r.label.style.transform = 'translate(-50%,-100%) translate(' + Math.round(x) + 'px,' + Math.round(y) + 'px)';
      r.label.style.opacity = vis ? (em ? '1' : '0.9') : '0';
      r.label.classList.toggle('em', em);
    });

    requestAnimationFrame(frame);
  }

  /* ---------------- public ---------------- */
  function attach(host, o) {
    opts = o || opts;
    host.textContent = '';
    host.appendChild(wrap);
    host.classList.add('m3d-on');
    applyData();
    resize();
    if (o && o.selected !== undefined && o.selected !== selected) select(o.selected);
    else syncList();
    start();
  }

  window.NTB3D = {
    get active() { return state === 'ready'; },
    mount: function (host, o) {
      if (!host) return;
      if (state === 'ready') { attach(host, o); return; }
      if (state === 'failed') return;
      pending = { host: host, opts: o };
      load();
    },
    select: function (id) { if (state === 'ready') select(id); },
    hover: function (id) { listHover = id; if (state === 'ready') syncList(); }
  };
})();
