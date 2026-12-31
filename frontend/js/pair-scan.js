/**
 * Reading a pairing code (spec/pairing.md) with this device's camera, inside the page: an installed
 * web app on an iPhone keeps its own storage, and the Camera app would open the link in Safari
 * instead. Browsers without a barcode reader of their own (Safari) load a vendored one when needed.
 */
import { h, replace } from './html.js';
import { withHelp } from './help.js';
import { errorNotice } from './errors.js';

const LOOK_EVERY_MS = 150;
const WIDEST = 1024;

/** { kind: 'add' | 'join', code } from a pairing link of this site; { code } from a typed code; or null. */
export function readPairing(text) {
  const value = String(text || '').trim();
  let hash = value.startsWith('#') ? value : '';
  try { const url = new URL(value); if (url.origin !== location.origin) return null; hash = url.hash; } catch { /* not a link */ }
  const link = /^#(add|join)-([0-9a-z]{4}-[0-9a-z]{4})$/i.exec(hash);
  if (link) return { kind: link[1].toLowerCase(), code: link[2].toUpperCase() };
  const typed = value.toUpperCase().replace(/[\s-]/g, '');
  return /^[0-9A-Z]{8}$/.test(typed) ? { kind: null, code: `${typed.slice(0, 4)}-${typed.slice(4)}` } : null;
}

/** The host of a pairing link made for another copy of this site, such as staging, or null. */
function otherSite(text) {
  try { const url = new URL(text); return url.origin !== location.origin && /^\/pair(\.html)?$/.test(url.pathname) && /^#(add|join)-/.test(url.hash) ? url.host : null; } catch { return null; }
}

/** Why a code that was seen is no use here. */
function notThisCode(text, pairing) {
  if (pairing) return 'That device is not signed in either. Point this one at a device that is.';
  const site = otherSite(text);
  return site ? `That code is from ${site}, and this page is on ${location.host}. Each has accounts of its own: open the same one on both devices.` : 'That is a different QR code. Look for the one on the other device\'s devicebasedauth.org page.';
}

/** A function that reads the text of a QR code in a video frame, or null. */
async function frameReader() {
  const Native = globalThis.BarcodeDetector;
  if (Native && (await Native.getSupportedFormats?.().catch(() => []))?.includes('qr_code')) {
    const detector = new Native({ formats: ['qr_code'] });
    return async video => (await detector.detect(video))[0]?.rawValue ?? null;
  }
  await import('/vendor/jsqr/jsQR-fk.js');
  const canvas = document.createElement('canvas');
  const context = canvas.getContext('2d', { willReadFrequently: true });
  return async video => {
    const ratio = Math.min(1, WIDEST / Math.max(video.videoWidth, video.videoHeight));
    canvas.width = Math.round(video.videoWidth * ratio); canvas.height = Math.round(video.videoHeight * ratio);
    if (!canvas.width || !canvas.height) return null;
    context.drawImage(video, 0, 0, canvas.width, canvas.height);
    const { data, width, height } = context.getImageData(0, 0, canvas.width, canvas.height);
    return globalThis.jsQR(data, width, height)?.data ?? null;
  };
}

const CAMERA_ERRORS = {
  NotAllowedError: 'This page may not use the camera. Allow it in the browser\'s settings for this site, or type the code instead.',
  NotFoundError: 'This device has no camera the page can use. Type the code instead.',
  NotReadableError: 'Another app is using the camera. Close it, or type the code instead.'
};

/**
 * The camera's view, looking for a pairing code of one of `kinds` until it finds one or is removed.
 * @param {{ kinds: ('add'|'join')[], onCode: (code: string, kind: 'add'|'join') => void, onStop: () => void }} options
 * @returns {HTMLElement}
 */
export function cameraView({ kinds, onCode, onStop }) {
  const video = h('video', { id: 'pair-camera', class: 'pair-camera', playsinline: true, muted: true, 'aria-label': 'What the camera sees' });
  video.muted = true;
  const said = h('p', { id: 'pair-camera-said', role: 'status' }, 'Point this device at the code on the other screen.');
  let stream = null; let stopped = false;
  const stop = () => { stopped = true; stream?.getTracks().forEach(track => track.stop()); video.srcObject = null; };
  const box = h('div', { class: 'stack' }, video, said,
    h('div', { class: 'actions' }, withHelp(h('button', { type: 'button', class: 'secondary', onclick: () => { stop(); onStop(); } }, 'Stop the camera'), 'Turns the camera off and goes back to the code. Pictures never leave this device.')));

  const found = text => {
    const pairing = readPairing(text);
    if (kinds.includes(pairing?.kind)) { stop(); onCode(pairing.code, pairing.kind); return true; }
    replace(said, notThisCode(text, pairing));
    return false;
  };
  const start = async () => {
    if (!navigator.mediaDevices?.getUserMedia) throw Object.assign(new Error('No camera'), { name: 'NotFoundError' });
    stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: 'environment' }, audio: false });
    if (stopped) { stop(); return; }
    video.srcObject = stream; await video.play();
    const read = await frameReader();
    const look = async () => {
      if (!stopped && !box.isConnected) stop();
      if (stopped) return;
      const text = await read(video).catch(() => null);
      if (stopped || (text && found(text))) return;
      setTimeout(look, LOOK_EVERY_MS);
    };
    look();
  };
  start().catch(error => { if (stopped) return; stop(); video.hidden = true; replace(said, CAMERA_ERRORS[error.name] ?? errorNotice(error)); });
  return box;
}
