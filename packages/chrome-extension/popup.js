/* global chrome */
/**
 * Popup script for the devicebasedauth.org Chrome extension (STATUS B16 GO11 §15.3).
 * Uses textContent only (never innerHTML) and opens devicebasedauth.org for all approvals.
 */

const el = id => document.getElementById(id);

async function refresh() {
  const res = await chrome.runtime.sendMessage({ type: 'status' });
  const enrolled = Boolean(res?.enrolled);
  const pending = Boolean(res?.pending);
  el('status').textContent = enrolled
    ? 'Enrolled (non-extractable device key)'
    : pending ? 'Waiting for approval on devicebasedauth.org…' : 'Not enrolled yet';
  el('enrollBtn').hidden = enrolled;
  el('publishBtn').hidden = !enrolled;
  el('watchBtn').hidden = !enrolled;
  el('topicBox').hidden = !enrolled;
  el('disconnectBtn').hidden = !enrolled && !pending;
  if (res?.subethaTopic) el('topicInput').value = res.subethaTopic;
}

el('enrollBtn').addEventListener('click', async () => {
  const res = await chrome.runtime.sendMessage({ type: 'enroll' });
  el('feedback').textContent = res?.ok ? 'Opened approval page on devicebasedauth.org.' : (res?.error || 'Enrollment failed');
  await refresh();
});

el('publishBtn').addEventListener('click', async () => {
  el('feedback').textContent = 'Publishing…';
  const res = await chrome.runtime.sendMessage({ type: 'publishTab' });
  el('feedback').textContent = res?.ok ? `Published: ${res.url}` : (res?.error || 'Publish failed');
});

el('watchBtn').addEventListener('click', async () => {
  el('feedback').textContent = 'Creating watch job…';
  const res = await chrome.runtime.sendMessage({ type: 'watchTab' });
  el('feedback').textContent = res?.ok ? 'Watch job created on cronly.org.' : (res?.error || 'Watch failed');
});

el('saveTopicBtn').addEventListener('click', async () => {
  const topic = el('topicInput').value.trim();
  const res = await chrome.runtime.sendMessage({ type: 'setTopic', topic });
  el('feedback').textContent = res?.ok ? (topic ? `Watching subetha topic "${topic}".` : 'Topic notifications cleared.') : (res?.error || 'Save failed');
});

el('dashboardBtn').addEventListener('click', async () => {
  await chrome.tabs.create({ url: 'https://devicebasedauth.org/dashboard.html' });
});

el('disconnectBtn').addEventListener('click', async () => {
  await chrome.runtime.sendMessage({ type: 'disconnect' });
  el('feedback').textContent = 'Disconnected.';
  await refresh();
});

refresh();
