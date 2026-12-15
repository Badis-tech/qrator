/* ══════════════════════════════════════════════════════════
   PUBLIC CONTACT-CAPTURE FORM
   Point a QR Vault code at "contact.html" (optionally
   "contact.html?qr=<qr_codes.id>" to attribute scans to it)
   and submissions land in the `contacts` table — see app.js
   for the SQL.
   ══════════════════════════════════════════════════════════ */

const db = supabase.createClient(SUPABASE_URL, SUPABASE_KEY);

const sourceQr = new URLSearchParams(location.search).get('qr');

const form   = document.getElementById('contact-form');
const submit = document.getElementById('c-submit');
const msg    = document.getElementById('c-msg');

form.addEventListener('submit', async e => {
  e.preventDefault();

  const name    = document.getElementById('c-name').value.trim();
  const phone   = document.getElementById('c-phone').value.trim();
  const email   = document.getElementById('c-email').value.trim();
  const company = document.getElementById('c-company').value.trim();
  const note    = document.getElementById('c-note').value.trim();

  if (!name) { showMsg('ENTER YOUR NAME'); return; }

  submit.disabled    = true;
  submit.textContent = 'SENDING…';
  showMsg('');

  const { error } = await db.from('contacts').insert({
    name,
    phone:     phone   || null,
    email:     email   || null,
    company:   company || null,
    note:      note    || null,
    source_qr: sourceQr || null,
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
