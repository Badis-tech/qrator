/* ═══════════════════════════════════════════════════════════
   CONFIG — see config.js (loaded before this file)
   ═══════════════════════════════════════════════════════════

   SUPABASE SQL — paste this in your SQL Editor once
   ═══════════════════════════════════════════════════════════

   CREATE TABLE qr_codes (
     id               UUID        DEFAULT gen_random_uuid() PRIMARY KEY,
     name             TEXT        NOT NULL,
     destination_url  TEXT        NOT NULL,
     place            TEXT,
     fg_color         TEXT        DEFAULT '#d9d9d9',
     bg_color         TEXT        DEFAULT '#0d0d0d',
     error_correction TEXT        DEFAULT 'M' CHECK (error_correction IN ('L', 'M', 'Q', 'H')),
     created_at       TIMESTAMPTZ DEFAULT NOW(),
     scan_count       INTEGER     DEFAULT 0
   );

   ALTER TABLE qr_codes ENABLE ROW LEVEL SECURITY;
   CREATE POLICY "allow_all" ON qr_codes
     FOR ALL USING (true) WITH CHECK (true);

   -- One row per physical scan — powers the per-code trend chart and log.
   -- scan_count above stays as a fast running total; this is the detail.
   CREATE TABLE scan_events (
     id         UUID        DEFAULT gen_random_uuid() PRIMARY KEY,
     qr_code_id UUID        NOT NULL REFERENCES qr_codes(id) ON DELETE CASCADE,
     scanned_at TIMESTAMPTZ DEFAULT NOW()
   );

   CREATE INDEX idx_scan_events_qr_code_id ON scan_events(qr_code_id);

   ALTER TABLE scan_events ENABLE ROW LEVEL SECURITY;
   CREATE POLICY "allow_all" ON scan_events
     FOR ALL USING (true) WITH CHECK (true);

   -- Contacts captured through a scanned "contact capture" QR code.
   -- See contact.js for the public form that inserts into this table.
   CREATE TABLE contacts (
     id          UUID        DEFAULT gen_random_uuid() PRIMARY KEY,
     name        TEXT        NOT NULL,
     phone       TEXT,
     email       TEXT,
     message     TEXT,
     attachments TEXT[]      DEFAULT '{}',
     source_qr   UUID        REFERENCES qr_codes(id) ON DELETE SET NULL,
     created_at  TIMESTAMPTZ DEFAULT NOW()
   );

   ALTER TABLE contacts ENABLE ROW LEVEL SECURITY;
   CREATE POLICY "allow_all" ON contacts
     FOR ALL USING (true) WITH CHECK (true);

   -- Public bucket for contact.html's file/image attachments.
   INSERT INTO storage.buckets (id, name, public)
   VALUES ('contact-attachments', 'contact-attachments', true)
   ON CONFLICT (id) DO NOTHING;

   CREATE POLICY "allow_all_contact_attachments" ON storage.objects
     FOR ALL USING (bucket_id = 'contact-attachments')
     WITH CHECK (bucket_id = 'contact-attachments');

   ═══════════════════════════════════════════════════════════ */

/* ── QR Render Options ───────────────────────────────────── */
const QR_PREVIEW = {
  width: 286,
  margin: 2,
  errorCorrectionLevel: 'M',
  color: { dark: '#d9d9d9', light: '#0d0d0d' },
};

const QR_CARD = {
  width: 118,
  margin: 1,
  errorCorrectionLevel: 'M',
  color: { dark: '#d9d9d9', light: '#090909' },
};

const QR_DOWNLOAD = {
  width: 512,
  margin: 3,
  errorCorrectionLevel: 'Q',
  color: { dark: '#111111', light: '#f8f8f8' },
};

/* ── Supabase Client ─────────────────────────────────────── */
const db = supabase.createClient(SUPABASE_URL, SUPABASE_KEY);

/* ── State ───────────────────────────────────────────────── */
let codes = [];
let contacts = [];
let pendingId = crypto.randomUUID(); // id reserved for the code currently being created

/* ══════════════════════════════════════════════════════════
   BOOT — scan redirect or normal app init
   ══════════════════════════════════════════════════════════ */
const trackId = new URLSearchParams(location.search).get('track');

if (trackId) {
  showRedirectOverlay();
  handleScanRedirect(trackId);
} else {
  buildPlaceholderGrid();
  initApp();
}

/* ══════════════════════════════════════════════════════════
   SCAN REDIRECT
   ══════════════════════════════════════════════════════════ */
function showRedirectOverlay() {
  document.getElementById('app').style.display = 'none';
  document.getElementById('redirect-overlay').classList.add('active');
}

async function handleScanRedirect(id) {
  try {
    const { data } = await db
      .from('qr_codes')
      .select('destination_url, scan_count')
      .eq('id', id)
      .single();

    if (data?.destination_url) {
      await Promise.all([
        db.from('qr_codes').update({ scan_count: (data.scan_count || 0) + 1 }).eq('id', id),
        db.from('scan_events').insert({ qr_code_id: id }),
      ]);

      setTimeout(() => location.replace(data.destination_url), 500);
    } else {
      location.replace(SITE_URL);
    }
  } catch {
    location.replace(SITE_URL);
  }
}

/* ══════════════════════════════════════════════════════════
   APP INIT
   ══════════════════════════════════════════════════════════ */
function initApp() {
  setupGenerator();
  setupTabs();
  setupContactQuickFill();
  loadCodes();
  loadContacts();
}

/* ══════════════════════════════════════════════════════════
   TABS — switch between VAULT and CONTACTS views
   ══════════════════════════════════════════════════════════ */
function setupTabs() {
  const tabs = document.querySelectorAll('.nav-tab');
  tabs.forEach(tab => {
    tab.addEventListener('click', () => {
      tabs.forEach(t => t.classList.remove('active'));
      tab.classList.add('active');

      const target = tab.dataset.view;
      document.querySelectorAll('.view').forEach(v => v.classList.remove('active'));
      document.getElementById(`view-${target}`).classList.add('active');

      if (target === 'contacts' && !contacts.length) loadContacts();
    });
  });
}

/* Prefills the generator with a ready-made "contact capture" QR */
function setupContactQuickFill() {
  document.getElementById('quick-contact-btn').addEventListener('click', () => {
    const nameInput = document.getElementById('qr-name');
    const urlInput  = document.getElementById('qr-url');
    nameInput.value = 'Contact Capture';
    urlInput.value  = `${SITE_URL}contact.html`;
    urlInput.dispatchEvent(new Event('input'));
  });
}

/* ══════════════════════════════════════════════════════════
   GENERATOR
   ══════════════════════════════════════════════════════════ */
function setupGenerator() {
  const urlInput    = document.getElementById('qr-url');
  const canvas      = document.getElementById('qr-canvas');
  const ph          = document.getElementById('qr-ph');
  const saveBtn     = document.getElementById('save-btn');
  const genBtn      = document.getElementById('generate-btn');
  const custToggle  = document.getElementById('customize-toggle-btn');
  const custPanel   = document.getElementById('customize-panel');
  const fgInput     = document.getElementById('qr-fg');
  const bgInput     = document.getElementById('qr-bg');
  const eccSelect   = document.getElementById('qr-ecc');
  let debounceTimer;

  async function renderPreview(showError = false) {
    const url = urlInput.value.trim();

    if (!url) {
      canvas.style.display = 'none';
      ph.style.display = 'flex';
      saveBtn.disabled = true;
      if (showError) showMsg('');
      return;
    }

    if (!isValidUrl(url)) {
      canvas.style.display = 'none';
      ph.style.display = 'flex';
      saveBtn.disabled = true;
      if (showError) showMsg('INVALID URL — CHECK FOR STRAY CHARACTERS', 'err');
      return;
    }

    // The saved QR never encodes the destination directly — it always
    // encodes a short SITE_URL + ?track=<id> redirect link, looked up and
    // forwarded on scan (see handleScanRedirect). pendingId is reserved up
    // front so the preview matches exactly what gets saved, and so an
    // arbitrarily long destination URL never affects the QR's size.
    const trackUrl = `${SITE_URL}?track=${pendingId}`;

    try {
      await QRCode.toCanvas(canvas, trackUrl, currentQrOptions(QR_PREVIEW));
      canvas.style.display = 'block';
      ph.style.display = 'none';
      saveBtn.disabled = false;
      if (showError) showMsg('');
    } catch (err) {
      console.error(err);
      if (showError) showMsg('COULD NOT RENDER QR', 'err');
    }
  }

  function currentQrOptions(base) {
    return {
      ...base,
      color: { dark: fgInput.value, light: bgInput.value },
      errorCorrectionLevel: eccSelect.value,
    };
  }

  // Live preview while typing — but a missing protocol (e.g. "example.com"
  // instead of "https://example.com") fails URL validation silently, so
  // this alone can look like "nothing happened". GENERATE QR below fixes
  // that by normalizing the URL first.
  urlInput.addEventListener('input', () => {
    clearTimeout(debounceTimer);
    debounceTimer = setTimeout(renderPreview, 280);
  });

  genBtn.addEventListener('click', () => {
    normalizeUrlInput(urlInput);
    renderPreview(true);
  });

  custToggle.addEventListener('click', () => custPanel.classList.toggle('open'));
  fgInput.addEventListener('input', () => renderPreview(true));
  bgInput.addEventListener('input', () => renderPreview(true));
  eccSelect.addEventListener('change', () => renderPreview(true));

  saveBtn.addEventListener('click', saveCode);
}

/* Strips common copy-paste artifacts (markdown bold/italic, <angle-bracket>
   wrapping) and adds https:// when a URL is typed without a protocol
   (e.g. "example.com"). */
function normalizeUrlInput(urlInput) {
  let v = urlInput.value.trim();
  v = v.replace(/^[*_<]+|[*_>]+$/g, '').trim();
  if (v && !/^[a-zA-Z][a-zA-Z0-9+.-]*:\/\//.test(v)) {
    v = `https://${v}`;
  }
  urlInput.value = v;
}

async function saveCode() {
  const urlInput = document.getElementById('qr-url');
  normalizeUrlInput(urlInput);

  const name    = document.getElementById('qr-name').value.trim();
  let   url     = urlInput.value.trim();
  const place   = document.getElementById('qr-place').value.trim();
  const fg      = document.getElementById('qr-fg').value;
  const bg      = document.getElementById('qr-bg').value;
  const ecc     = document.getElementById('qr-ecc').value;
  const saveBtn = document.getElementById('save-btn');

  if (!name)           { showMsg('ENTER A NAME', 'err'); return; }
  if (!isValidUrl(url)){ showMsg('INVALID URL',  'err'); return; }

  // Tag the contact-capture form's own QR id onto its destination up front
  // (the id is already reserved for this code's tracking URL) so every
  // submission through it can be attributed back to this code.
  if (url === `${SITE_URL}contact.html`) {
    url = `${url}?qr=${pendingId}`;
  }

  saveBtn.disabled    = true;
  saveBtn.textContent = 'SAVING…';
  showMsg('');

  const { data, error } = await db
    .from('qr_codes')
    .insert({
      id: pendingId,
      name,
      destination_url: url,
      place: place || null,
      fg_color: fg,
      bg_color: bg,
      error_correction: ecc,
    })
    .select()
    .single();

  saveBtn.textContent = 'SAVE TO VAULT';

  if (error) {
    console.error(error);
    showMsg('ERROR — CHECK CONSOLE', 'err');
    saveBtn.disabled = false;
    return;
  }

  // Reset form, reserve a fresh id for the next code
  pendingId = crypto.randomUUID();
  document.getElementById('qr-name').value  = '';
  document.getElementById('qr-url').value   = '';
  document.getElementById('qr-place').value = '';
  document.getElementById('qr-canvas').style.display = 'none';
  document.getElementById('qr-ph').style.display = 'flex';
  saveBtn.disabled = true;

  showMsg('SAVED ✓', 'ok');
  setTimeout(() => showMsg(''), 2500);

  codes.unshift(data);
  renderCodes();
  updateStats();
}

/* ══════════════════════════════════════════════════════════
   MANAGER — load & render
   ══════════════════════════════════════════════════════════ */
async function loadCodes() {
  const dot = document.getElementById('loading-dot');
  dot.classList.add('active');

  const { data, error } = await db
    .from('qr_codes')
    .select('*')
    .order('created_at', { ascending: false });

  dot.classList.remove('active');

  if (error) { console.error(error); return; }

  codes = data || [];
  renderCodes();
  updateStats();
}

async function renderCodes() {
  const grid  = document.getElementById('qr-grid');
  const empty = document.getElementById('empty-vault');

  grid.innerHTML = '';

  if (!codes.length) {
    empty.classList.add('active');
    return;
  }
  empty.classList.remove('active');

  for (const [i, code] of codes.entries()) {
    const trackUrl = `${SITE_URL}?track=${code.id}`;
    let imgSrc = '';

    try {
      imgSrc = await QRCode.toDataURL(trackUrl, qrOptionsForCode(code, QR_CARD));
    } catch { imgSrc = ''; }

    const card = document.createElement('div');
    card.className = 'qr-card';
    card.dataset.id = code.id;
    card.style.animationDelay = `${i * 0.04}s`;

    card.innerHTML = `
      <div class="card-img-wrap">
        <img src="${imgSrc}" alt="${escHtml(code.name)}" width="118" height="118">
      </div>
      <div class="card-body">
        <div class="card-name" title="${escHtml(code.name)}">${escHtml(code.name)}</div>
        ${code.place ? `<div class="card-place">📍 ${escHtml(code.place)}</div>` : ''}
        <div class="card-url"  title="${escHtml(code.destination_url)}">${escHtml(code.destination_url)}</div>
        <div class="card-scans">
          <span class="scans-val">${code.scan_count || 0}</span>
          <span class="scans-lbl">SCANS</span>
        </div>
      </div>
      <hr class="card-sep">
      <div class="card-actions">
        <button class="act-btn" data-action="dl"    title="Download QR">DL</button>
        <button class="act-btn" data-action="copy"  title="Copy tracking URL">COPY</button>
        <button class="act-btn" data-action="stats" title="Scan stats">STATS</button>
        <button class="act-btn del" data-action="del" title="Delete">DEL</button>
      </div>
      <div class="card-stats"></div>`;

    // Attach data directly to DOM node for event delegation
    card._qr = { code, trackUrl };
    grid.appendChild(card);
  }
}

/* ── Card actions (event delegation) ────────────────────── */
document.getElementById('qr-grid').addEventListener('click', async e => {
  const btn  = e.target.closest('.act-btn');
  if (!btn) return;

  const card = btn.closest('.qr-card');
  if (!card) return;

  const { code, trackUrl } = card._qr;
  const action = btn.dataset.action;

  if (action === 'dl')    await downloadQR(code, trackUrl);
  if (action === 'copy')  copyTrackingUrl(trackUrl);
  if (action === 'stats') await toggleStats(code.id, card);
  if (action === 'del')   await deleteCode(code.id, card);
});

/* ── Scan stats (trend chart + log), lazy-loaded per card ──── */
async function toggleStats(id, card) {
  const panel = card.querySelector('.card-stats');
  const open  = panel.classList.toggle('open');
  if (!open || panel.dataset.loaded) return;

  panel.innerHTML = '<div class="stats-msg">LOADING…</div>';

  const { data, error } = await db
    .from('scan_events')
    .select('scanned_at')
    .eq('qr_code_id', id)
    .order('scanned_at', { ascending: false })
    .limit(200);

  if (error) {
    console.error(error);
    panel.innerHTML = '<div class="stats-msg">FAILED TO LOAD</div>';
    return;
  }

  panel.dataset.loaded = '1';
  panel.innerHTML = renderStatsPanel(data || []);
}

function renderStatsPanel(events) {
  const days = buildDailyBuckets(events, 14);
  const max  = Math.max(1, ...days.map(d => d.count));

  const chart = days.map(d => `
    <div class="stat-bar" style="height:${Math.max(4, Math.round((d.count / max) * 100))}%" title="${d.label}: ${d.count} scan(s)"></div>
  `).join('');

  const log = events.length
    ? events.slice(0, 50).map(e => `<div class="stat-log-row">${formatDateTime(e.scanned_at)}</div>`).join('')
    : '<div class="stat-log-row empty">No scans yet</div>';

  return `
    <div class="stats-sub">LAST 14 DAYS</div>
    <div class="stats-chart">${chart}</div>
    <div class="stats-sub">SCAN LOG${events.length > 50 ? ' (LAST 50)' : ''}</div>
    <div class="stats-log">${log}</div>`;
}

function buildDailyBuckets(events, numDays) {
  const buckets = [];
  const today = new Date();
  today.setHours(0, 0, 0, 0);

  for (let i = numDays - 1; i >= 0; i--) {
    const d = new Date(today);
    d.setDate(d.getDate() - i);
    buckets.push({ time: d.getTime(), label: d.toLocaleDateString(undefined, { month: 'short', day: 'numeric' }), count: 0 });
  }

  events.forEach(e => {
    const d = new Date(e.scanned_at);
    d.setHours(0, 0, 0, 0);
    const bucket = buckets.find(b => b.time === d.getTime());
    if (bucket) bucket.count++;
  });

  return buckets;
}

function formatDateTime(iso) {
  const d = new Date(iso);
  return d.toLocaleString(undefined, { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' });
}

async function downloadQR(code, trackUrl) {
  try {
    const dataUrl = await QRCode.toDataURL(trackUrl, qrOptionsForCode(code, QR_DOWNLOAD));
    const a = document.createElement('a');
    a.href = dataUrl;
    a.download = `${code.name.replace(/\s+/g, '_')}_qr.png`;
    a.click();
  } catch (err) {
    console.error(err);
  }
}

function copyTrackingUrl(url) {
  navigator.clipboard.writeText(url)
    .then(() => {
      showMsg('TRACKING URL COPIED', 'ok');
      setTimeout(() => showMsg(''), 2200);
    })
    .catch(() => showMsg('COPY FAILED', 'err'));
}

async function deleteCode(id, card) {
  if (!confirm('Delete this QR code? All scan data will be lost.')) return;

  // Animate out
  card.style.transition = 'opacity 0.18s, transform 0.18s';
  card.style.opacity    = '0';
  card.style.transform  = 'scale(0.95)';

  const { error } = await db.from('qr_codes').delete().eq('id', id);

  if (error) {
    console.error(error);
    card.style.opacity   = '1';
    card.style.transform = '';
    return;
  }

  codes = codes.filter(c => c.id !== id);
  setTimeout(() => { renderCodes(); updateStats(); }, 200);
}

/* ══════════════════════════════════════════════════════════
   CONTACTS — load, render, delete, export
   ══════════════════════════════════════════════════════════ */
async function loadContacts() {
  const dot = document.getElementById('contacts-loading-dot');
  dot.classList.add('active');

  const { data, error } = await db
    .from('contacts')
    .select('*')
    .order('created_at', { ascending: false });

  dot.classList.remove('active');

  if (error) { console.error(error); return; }

  contacts = data || [];
  renderContacts();
  updateStats();
}

function renderContacts() {
  const list  = document.getElementById('contacts-list');
  const empty = document.getElementById('empty-contacts');

  list.innerHTML = '';

  if (!contacts.length) {
    empty.classList.add('active');
    return;
  }
  empty.classList.remove('active');

  for (const [i, c] of contacts.entries()) {
    const row = document.createElement('div');
    row.className = 'contact-row';
    row.style.animationDelay = `${i * 0.03}s`;

    row.innerHTML = `
      <div class="c-main">
        <div class="c-name">${escHtml(c.name)}</div>
        <div class="c-meta">
          ${c.phone ? `<span>${escHtml(c.phone)}</span>` : ''}
          ${c.email ? `<span>${escHtml(c.email)}</span>` : ''}
        </div>
        ${c.message ? `<div class="c-note">${escHtml(c.message)}</div>` : ''}
        ${renderAttachments(c.attachments)}
      </div>
      <div class="c-side">
        <span class="c-date">${formatDate(c.created_at)}</span>
        <button class="act-btn del" data-id="${c.id}" title="Delete">DEL</button>
      </div>`;

    list.appendChild(row);
  }
}

document.getElementById('contacts-list').addEventListener('click', async e => {
  const btn = e.target.closest('.act-btn.del');
  if (!btn) return;
  await deleteContact(btn.dataset.id);
});

async function deleteContact(id) {
  if (!confirm('Delete this contact?')) return;

  const { error } = await db.from('contacts').delete().eq('id', id);
  if (error) { console.error(error); return; }

  contacts = contacts.filter(c => c.id !== id);
  renderContacts();
  updateStats();
}

document.getElementById('export-contacts-btn').addEventListener('click', exportContactsCSV);

function exportContactsCSV() {
  if (!contacts.length) return;

  const headers = ['name', 'phone', 'email', 'message', 'attachments', 'created_at'];
  const rows = contacts.map(c => {
    const row = { ...c, attachments: (c.attachments || []).map(attachmentUrl).join('; ') };
    return headers.map(h => csvEscape(row[h] ?? '')).join(',');
  });
  const csv = [headers.join(','), ...rows].join('\n');

  const blob = new Blob([csv], { type: 'text/csv' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = `contacts_${new Date().toISOString().slice(0, 10)}.csv`;
  a.click();
  URL.revokeObjectURL(a.href);
}

/* Attachments are stored as storage object paths; build their public URL. */
function attachmentUrl(path) {
  return `${SUPABASE_URL}/storage/v1/object/public/${CONTACT_BUCKET}/${path}`;
}

function attachmentName(path) {
  return path.split('/').pop();
}

function isImagePath(path) {
  return /\.(png|jpe?g|gif|webp|svg|avif)$/i.test(path);
}

function renderAttachments(paths) {
  if (!paths || !paths.length) return '';

  const items = paths.map(p => {
    const url = attachmentUrl(p);
    return isImagePath(p)
      ? `<a href="${url}" target="_blank" rel="noopener"><img src="${url}" class="c-attach-img" alt="${escHtml(attachmentName(p))}"></a>`
      : `<a href="${url}" target="_blank" rel="noopener" class="c-attach-file">${escHtml(attachmentName(p))}</a>`;
  }).join('');

  return `<div class="c-attachments">${items}</div>`;
}

function csvEscape(val) {
  const str = String(val);
  return /[",\n]/.test(str) ? `"${str.replace(/"/g, '""')}"` : str;
}

function formatDate(iso) {
  const d = new Date(iso);
  return d.toLocaleDateString(undefined, { year: 'numeric', month: 'short', day: 'numeric' });
}

/* ══════════════════════════════════════════════════════════
   STATS
   ══════════════════════════════════════════════════════════ */
function updateStats() {
  document.getElementById('st-codes').textContent = codes.length;
  document.getElementById('st-scans').textContent =
    codes.reduce((sum, c) => sum + (c.scan_count || 0), 0);
  document.getElementById('st-contacts').textContent = contacts.length;
}

/* ══════════════════════════════════════════════════════════
   HELPERS
   ══════════════════════════════════════════════════════════ */
function isValidUrl(str) {
  try { new URL(str); return true; } catch { return false; }
}

/* Merges a code's saved appearance (fg/bg/error correction) onto a base
   render option set; falls back to the base's own values for codes saved
   before this feature (fg_color/bg_color/error_correction null). */
function qrOptionsForCode(code, base) {
  return {
    ...base,
    color: {
      dark:  code.fg_color || base.color.dark,
      light: code.bg_color || base.color.light,
    },
    errorCorrectionLevel: code.error_correction || base.errorCorrectionLevel,
  };
}

function escHtml(str) {
  return String(str)
    .replace(/&/g,  '&amp;')
    .replace(/</g,  '&lt;')
    .replace(/>/g,  '&gt;')
    .replace(/"/g,  '&quot;');
}

function showMsg(text, type = '') {
  const el = document.getElementById('gen-msg');
  el.textContent = text;
  el.className   = type;
}

function buildPlaceholderGrid() {
  const grid = document.getElementById('qr-ph-grid');
  for (let i = 0; i < 36; i++) {
    const cell = document.createElement('div');
    cell.style.opacity = Math.random() > 0.45 ? '1' : '0.15';
    grid.appendChild(cell);
  }
}
