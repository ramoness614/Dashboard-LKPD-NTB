/* ============================================================================
 * admin.js — Panel Admin (admin.html): login, multi-file upload of BPK .xlsx
 * reports, per-region data status and real upload history.
 *
 * Uses window.APBD from insforge-client.js (loaded with APBD_CONFIG.lazy so
 * the public dashboard dataset is not preloaded here). All writes go through
 * the admin-only import-report / generate-recommendations edge functions,
 * which re-check the app_admin allowlist server-side.
 * ========================================================================== */
(function () {
  const APBD = window.APBD;
  const $ = (id) => document.getElementById(id);
  const show = (el, on) => el.classList.toggle('hidden', !on);
  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const MAX_BYTES = 15 * 1024 * 1024;
  const THIS_YEAR = new Date().getFullYear();
  const YEARS = Array.from({ length: 8 }, (_, i) => THIS_YEAR - i);

  let regions = [];          // [{id, slug, name, short}]
  let queue = [];            // [{id, file, slug, year, state, msg}]
  let busy = false;
  let seq = 0;

  // ---------------------------------------------------------------- helpers
  function fmtTime(iso) {
    if (!iso) return '-';
    const d = new Date(iso);
    const diff = (Date.now() - d.getTime()) / 1000;
    if (diff < 60) return 'baru saja';
    if (diff < 3600) return Math.floor(diff / 60) + ' menit lalu';
    if (diff < 86400) return Math.floor(diff / 3600) + ' jam lalu';
    return d.toLocaleString('id-ID', { day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' });
  }
  function errText(e) {
    if (!e) return 'Terjadi kesalahan.';
    const m = e.message || e.error || (typeof e === 'string' ? e : '');
    if (/fetch|network/i.test(m) || e.statusCode === 0) return 'Tidak dapat menghubungi server. Periksa koneksi lalu coba lagi.';
    return m || 'Terjadi kesalahan.';
  }

  // Guess the region slug from a file name, e.g. "Kabupaten Sumbawa Barat.xlsx".
  // Order matters: specific names before the shorter names they contain.
  function guessRegion(fileName) {
    const n = fileName.toLowerCase().replace(/\.[a-z]+$/, '').replace(/[_\-.]+/g, ' ');
    const has = (...w) => w.every((x) => n.includes(x));
    if (has('sumbawa barat') || /\bksb\b/.test(n)) return 'ksb';
    if (has('sumbawa')) return 'sumbawa';
    if (has('lombok utara') || /\bklu\b/.test(n)) return 'klu';
    if (has('lombok barat') || /\blobar\b/.test(n)) return 'lobar';
    if (has('lombok tengah') || /\bloteng\b/.test(n)) return 'loteng';
    if (has('lombok timur') || /\blotim\b/.test(n)) return 'lotim';
    if (has('mataram')) return 'mataram';
    if (has('kota bima') || /\bkobi\b/.test(n)) return 'kobi';
    if (has('bima')) return 'bima';
    if (has('dompu')) return 'dompu';
    if (has('provinsi') || /\bprov\b/.test(n) || has('ntb')) return 'prov';
    return '';
  }

  // ---------------------------------------------------------------- views
  function setView(v) {
    show($('loading'), v === 'loading');
    show($('noConfig'), v === 'noconfig');
    show($('loginView'), v === 'login');
    show($('panel'), v === 'panel');
    show($('logoutBtn'), v === 'panel');
    show($('who'), v === 'panel');
  }

  async function boot() {
    if (!APBD || !APBD.configured()) { setView('noconfig'); return; }
    show($('httpWarn'), location.protocol !== 'https:' && !/^(localhost|127\.0\.0\.1)$/.test(location.hostname));
    setView('loading');
    try {
      const user = await APBD.auth.getUser();
      if (user && (await APBD.auth.isAdmin())) return enterPanel(user);
      if (user) await APBD.auth.signOut();
    } catch (_e) { /* no session */ }
    setView('login');
  }

  // ---------------------------------------------------------------- auth
  $('loginForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    const email = $('email').value.trim();
    const password = $('password').value;
    const btn = $('loginBtn');
    show($('loginErr'), false);
    btn.disabled = true; btn.innerHTML = '<span class="spin"></span>&nbsp; Memeriksa…';
    try {
      await APBD.auth.signIn(email, password);
      if (!(await APBD.auth.isAdmin())) {
        await APBD.auth.signOut();
        throw new Error('Akun ini bukan admin terdaftar.');
      }
      $('password').value = '';
      await enterPanel(await APBD.auth.getUser());
    } catch (err) {
      const m = errText(err);
      $('loginErr').textContent = /invalid|credential|password|not found|unauthor/i.test(m) ? 'Email atau kata sandi salah.' : m;
      show($('loginErr'), true);
    } finally {
      btn.disabled = false; btn.textContent = 'Masuk';
    }
  });

  $('logoutBtn').addEventListener('click', async () => {
    if (busy && !confirm('Impor sedang berjalan. Tetap keluar?')) return;
    try { await APBD.auth.signOut(); } catch (_e) {}
    queue = []; renderQueue();
    setView('login');
  });

  async function enterPanel(user) {
    $('who').innerHTML = `<b>${esc(user?.email || 'Admin')}</b>Admin`;
    setView('panel');
    await loadRegions();
    renderQueue();
    refreshData();
  }

  // ---------------------------------------------------------------- data
  async function loadRegions() {
    const c = await APBD.client();
    const { data, error } = await c.database.from('region').select('id,slug,name,short').order('id', { ascending: true });
    if (error) throw error;
    regions = data || [];
  }
  const regionById = (id) => regions.find((r) => r.id === id);
  const regionBySlug = (slug) => regions.find((r) => r.slug === slug);

  async function refreshData() {
    const c = await APBD.client();
    const [sum, log] = await Promise.all([
      c.database.from('yearly_summary').select('region_id,year,is_audited,updated_at').order('year', { ascending: false }),
      c.database.from('upload_log').select('id,region_id,year,file_name,status,message,created_at').order('created_at', { ascending: false }).limit(25),
    ]);
    renderStatus(sum.error ? null : sum.data || []);
    renderHistory(log.error ? null : log.data || []);
  }
  $('reloadBtn').addEventListener('click', refreshData);

  function renderStatus(rows) {
    if (!rows) { $('status').innerHTML = '<div class="empty">Gagal memuat status.</div>'; return; }
    const by = {};
    rows.forEach((r) => (by[r.region_id] = by[r.region_id] || []).push(r));
    const body = regions.map((reg) => {
      const list = (by[reg.id] || []).sort((a, b) => b.year - a.year);
      const latest = list[0];
      const years = list.length
        ? list.map((r) => `<span class="pill year${r.is_audited ? ' aud' : ''}">${r.year}</span>`).join('')
        : '<span class="muted small">Belum ada data</span>';
      const action = latest
        ? `<button class="btn small" type="button" data-regen="${esc(reg.slug)}" data-year="${latest.year}" title="Buat ulang rekomendasi AI TA ${latest.year}">Analisis ulang</button>`
        : '';
      return `<tr><td><b>${esc(reg.name)}</b><div class="muted small">${latest ? 'Diperbarui ' + fmtTime(latest.updated_at) : '&nbsp;'}</div></td><td>${years}</td><td class="r">${action}</td></tr>`;
    }).join('');
    $('status').innerHTML = `<table><thead><tr><th>Daerah</th><th>Tahun</th><th class="r"></th></tr></thead><tbody>${body}</tbody></table>`;
  }

  $('status').addEventListener('click', async (e) => {
    const b = e.target.closest('[data-regen]'); if (!b) return;
    const slug = b.dataset.regen, year = +b.dataset.year;
    b.disabled = true; b.innerHTML = '<span class="spin"></span>';
    try {
      const r = await APBD.regenerate(slug, year);
      b.textContent = `✓ ${r.recommendations} rekomendasi`;
    } catch (err) {
      b.textContent = 'Gagal'; b.title = errText(err);
    }
    setTimeout(() => { b.disabled = false; b.textContent = 'Analisis ulang'; }, 4000);
  });

  function renderHistory(rows) {
    if (!rows) { $('history').innerHTML = '<div class="empty">Gagal memuat riwayat.</div>'; return; }
    if (!rows.length) { $('history').innerHTML = '<div class="empty">Belum ada unggahan.</div>'; return; }
    const body = rows.map((r) => {
      const reg = regionById(r.region_id);
      const cls = r.status === 'Sukses' ? 'good' : r.status === 'Gagal' ? 'bad' : 'run';
      return `<tr>
        <td><b>${esc(reg ? reg.name : '-')}</b><div class="muted small">TA ${esc(r.year ?? '-')} · ${esc(r.file_name || '')}</div>
          ${r.status === 'Gagal' && r.message ? `<div class="small" style="color:var(--red);margin-top:2px">${esc(String(r.message).slice(0, 160))}</div>` : ''}</td>
        <td><span class="pill ${cls}">${esc(r.status)}</span>${r.status === 'Sukses' && r.message ? `<div class="muted small" style="margin-top:3px">${esc(r.message)}</div>` : ''}</td>
        <td class="r muted small">${fmtTime(r.created_at)}</td></tr>`;
    }).join('');
    $('history').innerHTML = `<table><thead><tr><th>Daerah / File</th><th>Status</th><th class="r">Waktu</th></tr></thead><tbody>${body}</tbody></table>`;
  }

  // ---------------------------------------------------------------- upload queue
  const validFile = (f) => /\.xlsx?$/i.test(f.name) && f.size <= MAX_BYTES;
  function addFiles(list) {
    for (const file of list) {
      const item = { id: ++seq, file, slug: guessRegion(file.name), year: '', state: 'wait', msg: '' };
      if (!/\.xlsx?$/i.test(file.name)) { item.state = 'bad'; item.msg = 'Bukan file Excel (.xlsx).'; }
      else if (file.size > MAX_BYTES) { item.state = 'bad'; item.msg = 'File lebih dari 15 MB.'; }
      else if (!item.slug) { item.msg = 'Daerah tidak dikenali dari nama file — pilih manual.'; }
      queue.push(item);
    }
    $('importSummary').classList.add('hidden');
    renderQueue();
  }

  const drop = $('drop');
  drop.addEventListener('click', () => !busy && $('fileInput').click());
  drop.addEventListener('keydown', (e) => { if ((e.key === 'Enter' || e.key === ' ') && !busy) { e.preventDefault(); $('fileInput').click(); } });
  $('fileInput').addEventListener('change', (e) => { addFiles(e.target.files); e.target.value = ''; });
  ['dragenter', 'dragover'].forEach((t) => drop.addEventListener(t, (e) => { e.preventDefault(); if (!busy) drop.classList.add('over'); }));
  ['dragleave', 'drop'].forEach((t) => drop.addEventListener(t, (e) => { e.preventDefault(); drop.classList.remove('over'); }));
  drop.addEventListener('drop', (e) => { if (!busy && e.dataTransfer?.files?.length) addFiles(e.dataTransfer.files); });

  const STATE_PILL = {
    wait: ['wait', 'Siap'], read: ['run', 'Membaca file…'], import: ['run', 'Mengimpor…'], ai: ['run', 'Analisis AI…'],
    done: ['good', 'Berhasil'], bad: ['bad', 'Gagal'],
  };

  function renderQueue() {
    const box = $('files');
    if (!queue.length) { box.innerHTML = ''; show($('importBar'), false); return; }
    box.innerHTML = queue.map((q) => {
      const [cls, label] = STATE_PILL[q.state];
      const locked = busy || q.state === 'done';
      const regionOpts = `<option value="">— Pilih daerah —</option>` + regions.map((r) => `<option value="${esc(r.slug)}"${r.slug === q.slug ? ' selected' : ''}>${esc(r.name)}</option>`).join('');
      const yearOpts = `<option value="">Tahun: otomatis</option>` + YEARS.map((y) => `<option value="${y}"${String(y) === String(q.year) ? ' selected' : ''}>TA ${y}</option>`).join('');
      const running = ['read', 'import', 'ai'].includes(q.state);
      return `<div class="file" data-id="${q.id}">
        <div class="name-wrap"><div class="name">${esc(q.file.name)}</div><div class="meta">${(q.file.size / 1024).toFixed(0)} KB · <span class="pill ${cls}">${running ? '<span class="spin"></span> ' : ''}${label}</span></div></div>
        <select class="compact" data-field="slug" ${locked ? 'disabled' : ''} aria-label="Daerah">${regionOpts}</select>
        <select class="compact" data-field="year" ${locked ? 'disabled' : ''} aria-label="Tahun anggaran">${yearOpts}</select>
        <button class="x" type="button" data-remove="${q.id}" ${busy ? 'disabled' : ''} aria-label="Hapus dari daftar" title="Hapus dari daftar">×</button>
        ${q.msg ? `<div class="res ${q.state === 'bad' ? 'err' : 'ok'}" style="margin-top:0">${esc(q.msg)}</div>` : ''}
      </div>`;
    }).join('');
    const todoCount = queue.filter((q) => q.state === 'wait' || (q.state === 'bad' && validFile(q.file))).length;
    show($('importBar'), true);
    $('importBtn').disabled = busy || !todoCount;
    $('importBtn').innerHTML = busy ? '<span class="spin"></span>&nbsp; Memproses…' : `Impor &amp; Analisis AI${todoCount > 1 ? ` (${todoCount})` : ''}`;
    $('clearBtn').disabled = busy;
    $('audited').disabled = busy;
  }

  $('files').addEventListener('change', (e) => {
    const sel = e.target.closest('select[data-field]'); if (!sel) return;
    const item = queue.find((q) => q.id === +sel.closest('.file').dataset.id); if (!item) return;
    item[sel.dataset.field] = sel.value;
    if (item.slug && validFile(item.file) && (item.state === 'bad' || item.state === 'wait')) { item.state = 'wait'; item.msg = ''; }
    renderQueue();
  });
  $('files').addEventListener('click', (e) => {
    const b = e.target.closest('[data-remove]'); if (!b || busy) return;
    queue = queue.filter((q) => q.id !== +b.dataset.remove);
    renderQueue();
  });
  $('clearBtn').addEventListener('click', () => { if (!busy) { queue = []; renderQueue(); $('importSummary').classList.add('hidden'); } });

  $('importBtn').addEventListener('click', async () => {
    if (busy) return;
    // retry failed items whose file itself is fine (e.g. a network/server error)
    queue.forEach((q) => { if (q.state === 'bad' && validFile(q.file)) { q.state = 'wait'; q.msg = ''; } });
    const todo = queue.filter((q) => q.state === 'wait');
    const missing = todo.filter((q) => !q.slug);
    if (missing.length) {
      missing.forEach((q) => { q.state = 'bad'; q.msg = 'Pilih daerah untuk file ini.'; });
      renderQueue(); return;
    }
    const dupes = todo.filter((q, i) => todo.findIndex((o) => o.slug === q.slug && o.year === q.year) !== i);
    if (dupes.length && !confirm('Ada lebih dari satu file untuk daerah & tahun yang sama. File terakhir akan menggantikan yang sebelumnya. Lanjutkan?')) return;

    busy = true; renderQueue();
    window.onbeforeunload = () => 'Impor sedang berjalan.';
    const audited = $('audited').checked;
    let ok = 0, fail = 0;
    for (const q of todo) {
      try {
        const res = await APBD.importFile(q.file, q.slug, q.year ? +q.year : undefined, audited, (step) => { q.state = step; renderQueue(); });
        q.state = 'done';
        const reg = regionBySlug(q.slug);
        q.msg = `${reg ? reg.name : q.slug} TA ${res.year}: ${res.statementLines} baris laporan, ${res.recommendations} rekomendasi ${res.recSource === 'ai' ? 'AI' : '(aturan dasar; AI gagal)'}.`;
        ok++;
      } catch (err) {
        q.state = 'bad'; q.msg = errText(err); fail++;
      }
      renderQueue();
    }
    busy = false;
    window.onbeforeunload = null;
    renderQueue();
    const s = $('importSummary');
    s.className = fail ? 'err' : 'ok';
    s.style.marginTop = '12px';
    s.textContent = fail ? `${ok} file berhasil, ${fail} gagal. Perbaiki lalu klik Impor lagi untuk file yang gagal.` : `✓ ${ok} file berhasil diimpor. Dashboard publik langsung memakai data baru.`;
    refreshData();
  });

  boot();
})();
