/* ═══════════════════════════════════════════════════════════
   CONFIG — edit these three lines before deploying
   ═══════════════════════════════════════════════════════════ */
const SUPABASE_URL = 'https://slaoxauldqnlavyyezkr.supabase.co';
const SUPABASE_KEY = 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6InNsYW94YXVsZHFubGF2eXllemtyIiwicm9sZSI6ImFub24iLCJpYXQiOjE3NzgzMzQxNjIsImV4cCI6MjA5MzkxMDE2Mn0.LflMQ-oleflNfs_J-Ch1pxSk6fRGEsaSrpSGE85o7E8';
const SITE_URL     = 'https://badis-tech.github.io/qrator/'; // e.g. https://badis.github.io/qr-vault  (no trailing slash)

/* ═══════════════════════════════════════════════════════════
   SUPABASE SQL — paste this in your SQL Editor once
   ═══════════════════════════════════════════════════════════

   CREATE TABLE qr_codes (
     id              UUID        DEFAULT gen_random_uuid() PRIMARY KEY,
     name            TEXT        NOT NULL,
     destination_url TEXT        NOT NULL,
     created_at      TIMESTAMPTZ DEFAULT NOW(),
     scan_count      INTEGER     DEFAULT 0
   );

   ALTER TABLE qr_codes ENABLE ROW LEVEL SECURITY;
   CREATE POLICY "allow_all" ON qr_codes
     FOR ALL USING (true) WITH CHECK (true);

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
      await db
        .from('qr_codes')
        .update({ scan_count: (data.scan_count || 0) + 1 })
        .eq('id', id);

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
  loadCodes();
}

/* ══════════════════════════════════════════════════════════
   GENERATOR
   ══════════════════════════════════════════════════════════ */
function setupGenerator() {
  const urlInput = document.getElementById('qr-url');
  const canvas   = document.getElementById('qr-canvas');
  const ph       = document.getElementById('qr-ph');
  const saveBtn  = document.getElementById('save-btn');
  let debounceTimer;

  urlInput.addEventListener('input', () => {
    clearTimeout(debounceTimer);
    const url = urlInput.value.trim();

    if (!isValidUrl(url)) {
      canvas.style.display = 'none';
      ph.style.display = 'flex';
      saveBtn.disabled = true;
      return;
    }

    debounceTimer = setTimeout(async () => {
      try {
        await QRCode.toCanvas(canvas, url, QR_PREVIEW);
        canvas.style.display = 'block';
        ph.style.display = 'none';
        saveBtn.disabled = false;
      } catch { /* invalid URL edge case */ }
    }, 280);
  });

  saveBtn.addEventListener('click', saveCode);
}

async function saveCode() {
  const name    = document.getElementById('qr-name').value.trim();
  const url     = document.getElementById('qr-url').value.trim();
  const saveBtn = document.getElementById('save-btn');

  if (!name)           { showMsg('ENTER A NAME', 'err'); return; }
  if (!isValidUrl(url)){ showMsg('INVALID URL',  'err'); return; }

  saveBtn.disabled    = true;
  saveBtn.textContent = 'SAVING…';
  showMsg('');

  const { data, error } = await db
    .from('qr_codes')
    .insert({ name, destination_url: url })
    .select()
    .single();

  saveBtn.textContent = 'SAVE TO VAULT';

  if (error) {
    console.error(error);
    showMsg('ERROR — CHECK CONSOLE', 'err');
    saveBtn.disabled = false;
    return;
  }

  // Reset form
  document.getElementById('qr-name').value = '';
  document.getElementById('qr-url').value  = '';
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
      imgSrc = await QRCode.toDataURL(trackUrl, QR_CARD);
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
        <div class="card-url"  title="${escHtml(code.destination_url)}">${escHtml(code.destination_url)}</div>
        <div class="card-scans">
          <span class="scans-val">${code.scan_count || 0}</span>
          <span class="scans-lbl">SCANS</span>
        </div>
      </div>
      <hr class="card-sep">
      <div class="card-actions">
        <button class="act-btn" data-action="dl"   title="Download QR">DL</button>
        <button class="act-btn" data-action="copy" title="Copy tracking URL">COPY</button>
        <button class="act-btn del" data-action="del" title="Delete">DEL</button>
      </div>`;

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

  if (action === 'dl')   await downloadQR(code, trackUrl);
  if (action === 'copy') copyTrackingUrl(trackUrl);
  if (action === 'del')  await deleteCode(code.id, card);
});

async function downloadQR(code, trackUrl) {
  try {
    const dataUrl = await QRCode.toDataURL(trackUrl, QR_DOWNLOAD);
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
   STATS
   ══════════════════════════════════════════════════════════ */
function updateStats() {
  document.getElementById('st-codes').textContent = codes.length;
  document.getElementById('st-scans').textContent =
    codes.reduce((sum, c) => sum + (c.scan_count || 0), 0);
}

/* ══════════════════════════════════════════════════════════
   HELPERS
   ══════════════════════════════════════════════════════════ */
function isValidUrl(str) {
  try { new URL(str); return true; } catch { return false; }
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
