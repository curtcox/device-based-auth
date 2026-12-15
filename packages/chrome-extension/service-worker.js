/* global chrome */
/**
 * MV3 service worker for the devicebasedauth.org Chrome extension (task B16 GO11 §15.3).
 * Stateless across restarts: all settings and credentials live in chrome.storage.local, and the
 * non-extractable P-256 device keypair lives in IndexedDB (key-store.js).
 */
import {
  DEFAULT_ORIGINS, startEnrollment, completeEnrollment,
  publishToHashbin, watchWithCronly, pollSubethaTopic, SUBETHA_TOPIC
} from './core.js';
import { getOrCreateDeviceKeyPair } from './key-store.js';

const MENU_PUBLISH = 'dba-publish-hashbin';
const MENU_WATCH = 'dba-watch-cronly';
const ALARM_SUBETHA = 'dba-subetha-poll';
const ALARM_ENROLL = 'dba-enroll-poll';

/** Runtime-generated PNG data URL so notifications never depend on external icon files. */
async function getNotificationIconUrl() {
  const canvas = new OffscreenCanvas(64, 64);
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = '#0f172a';
  ctx.fillRect(0, 0, 64, 64);
  ctx.fillStyle = '#38bdf8';
  ctx.beginPath();
  ctx.arc(32, 32, 18, 0, Math.PI * 2);
  ctx.fill();
  const blob = await canvas.convertToBlob({ type: 'image/png' });
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onloadend = () => resolve(String(reader.result));
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(blob);
  });
}

async function notify(id, title, message) {
  const iconUrl = await getNotificationIconUrl();
  await chrome.notifications.create(id, { type: 'basic', iconUrl, title, message });
}

chrome.runtime.onInstalled.addListener(async () => {
  await chrome.contextMenus.removeAll();
  chrome.contextMenus.create({
    id: MENU_PUBLISH,
    title: 'Publish page or selection to hashbin.org',
    contexts: ['page', 'selection']
  });
  chrome.contextMenus.create({
    id: MENU_WATCH,
    title: 'Watch this page with cronly.org',
    contexts: ['page']
  });
  await chrome.alarms.create(ALARM_SUBETHA, { periodInMinutes: 5 });
});

async function handlePublish({ pageUrl, title, selection }) {
  const { credential } = await chrome.storage.local.get('credential');
  if (!credential) {
    await notify('dba-not-enrolled', 'devicebasedauth.org', 'Enroll this extension first from the toolbar popup.');
    return { ok: false, error: 'Not enrolled' };
  }
  const keyPair = await getOrCreateDeviceKeyPair();
  const res = await publishToHashbin({ keyPair, credential, pageUrl, title, selection });
  const link = res.url || (res.cid ? `${DEFAULT_ORIGINS.hashbin}/${res.cid}` : DEFAULT_ORIGINS.hashbin);
  await notify(`dba-pub-${Date.now()}`, 'Published to hashbin.org', link);
  return { ok: true, url: link };
}

async function handleWatch({ pageUrl, title }) {
  const { credential } = await chrome.storage.local.get('credential');
  if (!credential) {
    await notify('dba-not-enrolled', 'devicebasedauth.org', 'Enroll this extension first from the toolbar popup.');
    return { ok: false, error: 'Not enrolled' };
  }
  const keyPair = await getOrCreateDeviceKeyPair();
  const res = await watchWithCronly({ keyPair, credential, pageUrl, title });
  await notify(`dba-watch-${Date.now()}`, 'Watching with cronly.org', res.name || pageUrl);
  return { ok: true, job: res };
}

chrome.contextMenus.onClicked.addListener(async (info, tab) => {
  try {
    const pageUrl = info.pageUrl || tab?.url;
    const title = tab?.title || '';
    if (info.menuItemId === MENU_PUBLISH) {
      await handlePublish({ pageUrl, title, selection: info.selectionText || '' });
    } else if (info.menuItemId === MENU_WATCH) {
      await handleWatch({ pageUrl, title });
    }
  } catch (err) {
    await notify(`dba-err-${Date.now()}`, 'devicebasedauth.org error', String(err.message || err));
  }
});

chrome.alarms.onAlarm.addListener(async alarm => {
  if (alarm.name === ALARM_ENROLL) {
    const { pendingEnrollId } = await chrome.storage.local.get('pendingEnrollId');
    if (!pendingEnrollId) { await chrome.alarms.clear(ALARM_ENROLL); return; }
    try {
      const done = await completeEnrollment({ id: pendingEnrollId });
      if (done.credential) {
        await chrome.storage.local.set({ credential: done.credential });
        await chrome.storage.local.remove('pendingEnrollId');
        await chrome.alarms.clear(ALARM_ENROLL);
        await notify('dba-enrolled', 'devicebasedauth.org', 'Extension device enrolled.');
      }
    } catch { /* still pending or expired */ }
    return;
  }

  if (alarm.name === ALARM_SUBETHA) {
    const { credential, subethaTopic, subethaCursor } = await chrome.storage.local.get(['credential', 'subethaTopic', 'subethaCursor']);
    if (!credential || !subethaTopic) return;
    try {
      const keyPair = await getOrCreateDeviceKeyPair();
      const items = await pollSubethaTopic({ keyPair, credential, topic: subethaTopic, sinceId: subethaCursor || null });
      if (items.length) {
        const latest = items[items.length - 1];
        await chrome.storage.local.set({ subethaCursor: latest.id || subethaCursor });
        await notify(`dba-subetha-${latest.id || Date.now()}`, `subetha: ${subethaTopic}`, String(latest.body || latest.subject || 'New message').slice(0, 140));
      }
    } catch { /* retry next alarm */ }
  }
});

chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
  (async () => {
    try {
      if (message?.type === 'status') {
        const data = await chrome.storage.local.get(['credential', 'pendingEnrollId', 'subethaTopic']);
        sendResponse({ ok: true, enrolled: Boolean(data.credential), pending: Boolean(data.pendingEnrollId), subethaTopic: data.subethaTopic || '' });
        return;
      }
      if (message?.type === 'enroll') {
        const keyPair = await getOrCreateDeviceKeyPair();
        const started = await startEnrollment({ keyPair });
        await chrome.storage.local.set({ pendingEnrollId: started.id });
        await chrome.alarms.create(ALARM_ENROLL, { periodInMinutes: 0.5 });
        // Approvals always open devicebasedauth.org in a real tab, never inside the popup.
        await chrome.tabs.create({ url: started.approve_url });
        sendResponse({ ok: true, id: started.id, approve_url: started.approve_url });
        return;
      }
      if (message?.type === 'disconnect') {
        await chrome.storage.local.remove(['credential', 'pendingEnrollId', 'subethaCursor']);
        await chrome.alarms.clear(ALARM_ENROLL);
        sendResponse({ ok: true });
        return;
      }
      if (message?.type === 'setTopic') {
        const topic = String(message.topic || '').trim();
        if (topic && !SUBETHA_TOPIC.test(topic)) { sendResponse({ ok: false, error: 'A subetha topic looks like @handle/name' }); return; }
        await chrome.storage.local.set({ subethaTopic: topic, subethaCursor: null });
        sendResponse({ ok: true, subethaTopic: topic });
        return;
      }
      if (message?.type === 'publishTab') {
        const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
        sendResponse(await handlePublish({ pageUrl: tab?.url, title: tab?.title || '', selection: '' }));
        return;
      }
      if (message?.type === 'watchTab') {
        const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
        sendResponse(await handleWatch({ pageUrl: tab?.url, title: tab?.title || '' }));
        return;
      }
      sendResponse({ ok: false, error: 'Unknown action' });
    } catch (err) {
      sendResponse({ ok: false, error: String(err.message || err) });
    }
  })();
  return true;
});
