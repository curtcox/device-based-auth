import { OFFICE_ORIGINS, generateAddinKeyPair, buildAddinEnrollRequest } from './core.js';

const statusEl = document.getElementById('status');
const enrollBtn = document.getElementById('enrollBtn');
const publishBtn = document.getElementById('publishBtn');

const setStatus = msg => { if (statusEl) statusEl.textContent = String(msg); };

async function startDialogEnrollment() {
  setStatus('Preparing device enrollment…');
  const keyPair = await generateAddinKeyPair();
  const enrollJwt = await buildAddinEnrollRequest({ keyPair });
  const res = await fetch(`${OFFICE_ORIGINS.dba}/api/v1/enrollments`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ request: enrollJwt })
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok || !data.approval_url) {
    setStatus(data.error || `Enrollment failed (HTTP ${res.status})`);
    return;
  }
  if (globalThis.Office?.context?.ui?.displayDialogAsync) {
    globalThis.Office.context.ui.displayDialogAsync(data.approval_url, { height: 70, width: 45 });
  } else {
    globalThis.open(data.approval_url, '_blank', 'noopener,noreferrer');
  }
  setStatus('Complete approval in the devicebasedauth.org window.');
}

if (enrollBtn) enrollBtn.addEventListener('click', () => { startDialogEnrollment().catch(e => setStatus(e.message)); });
if (publishBtn) publishBtn.addEventListener('click', () => { setStatus('Select content in Word, PowerPoint, or Excel after enrolling.'); });
setStatus('Ready.');
