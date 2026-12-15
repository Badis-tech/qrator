/* ══════════════════════════════════════════════════════════
   PUBLIC CONTACT-CAPTURE FORM
   Point a QR Vault code at "contact.html" (optionally
   "contact.html?qr=<qr_codes.id>" to attribute scans to it)
   and submissions land in the `contacts` table — see app.js
   for the SQL. Attachments upload to the public
   CONTACT_BUCKET storage bucket (see config.js).
   ══════════════════════════════════════════════════════════ */

const db = supabase.createClient(SUPABASE_URL, SUPABASE_KEY);

const sourceQr = new URLSearchParams(location.search).get('qr');

const MAX_FILES     = 5;
const MAX_FILE_SIZE = 10 * 1024 * 1024; // 10MB per file

const form      = document.getElementById('contact-form');
const submit    = document.getElementById('c-submit');
const msg       = document.getElementById('c-msg');
const fileInput = document.getElementById('c-files');
const fileList  = document.getElementById('c-file-list');

let selectedFiles = [];

fileInput.addEventListener('change', () => {
  selectedFiles = selectedFiles.concat([...fileInput.files]);
  syncFileInput();
  renderFileList();
});

function removeFile(index) {
  selectedFiles.splice(index, 1);
  syncFileInput();
  renderFileList();
}

/* Keeps fileInput.files in sync with selectedFiles (native FileList is read-only) */
function syncFileInput() {
  const dt = new DataTransfer();
  selectedFiles.forEach(f => dt.items.add(f));
  fileInput.files = dt.files;
}

function renderFileList() {
  fileList.innerHTML = '';
  selectedFiles.forEach((f, i) => {
    const chip = document.createElement('div');
    chip.className = 'file-chip';
    chip.innerHTML = `
      <span>${escHtml(f.name)}</span>
      <span class="file-chip-size">${formatBytes(f.size)}</span>
      <button type="button" class="file-chip-remove" data-i="${i}">✕</button>`;
    fileList.appendChild(chip);
  });
}

fileList.addEventListener('click', e => {
  const btn = e.target.closest('.file-chip-remove');
  if (btn) removeFile(Number(btn.dataset.i));
});

form.addEventListener('submit', async e => {
  e.preventDefault();

  const name    = document.getElementById('c-name').value.trim();
  const phone   = document.getElementById('c-phone').value.trim();
  const email   = document.getElementById('c-email').value.trim();
  const message = document.getElementById('c-message').value.trim();

  if (!name) { showMsg('ENTER YOUR NAME'); return; }
  if (selectedFiles.length > MAX_FILES) { showMsg(`MAX ${MAX_FILES} FILES`); return; }
  if (selectedFiles.some(f => f.size > MAX_FILE_SIZE)) { showMsg('A FILE IS OVER 10MB'); return; }

  submit.disabled    = true;
  submit.textContent = selectedFiles.length ? 'UPLOADING…' : 'SENDING…';
  showMsg('');

  const attachments = [];
  for (const file of selectedFiles) {
    const safeName = file.name.replace(/[^a-zA-Z0-9_.-]/g, '_');
    const path = `${crypto.randomUUID()}/${safeName}`;

    const { error: upErr } = await db.storage.from(CONTACT_BUCKET).upload(path, file);
    if (upErr) {
      console.error(upErr);
      showMsg('FILE UPLOAD FAILED — TRY AGAIN');
      submit.disabled    = false;
      submit.textContent = 'SEND';
      return;
    }
    attachments.push(path);
  }

  submit.textContent = 'SENDING…';

  const { error } = await db.from('contacts').insert({
    name,
    phone:       phone   || null,
    email:       email   || null,
    message:     message || null,
    attachments,
    source_qr:   sourceQr || null,
  });

  if (error) {
    console.error(error);
    showMsg('SOMETHING WENT WRONG — TRY AGAIN');
    submit.disabled    = false;
    submit.textContent = 'SEND';
    return;
  }

  if (sourceQr) bumpScanCount(sourceQr);

  form.style.display = 'none';
  document.getElementById('contact-success').classList.add('active');
});

async function bumpScanCount(id) {
  try {
    const { data } = await db.from('qr_codes').select('scan_count').eq('id', id).single();
    if (data) {
      await db.from('qr_codes').update({ scan_count: (data.scan_count || 0) + 1 }).eq('id', id);
    }
  } catch { /* best-effort — a failed scan count shouldn't block the submission */ }
}

function showMsg(text) {
  msg.textContent = text;
  msg.className   = text ? 'err' : '';
}

function formatBytes(bytes) {
  if (bytes < 1024) return `${bytes}B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)}KB`;
  return `${(bytes / 1024 / 1024).toFixed(1)}MB`;
}

function escHtml(str) {
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}
