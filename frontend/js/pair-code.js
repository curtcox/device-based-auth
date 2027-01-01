/** The parts both sides of a pairing show (spec/pairing.md): a code with its QR, the camera, and a field to type the other screen's code. */
import { api } from './api.js';
import { h, replace } from './html.js';
import { labeled, withHelp } from './help.js';
import { errorNotice } from './errors.js';
import { qrSvg } from './qr.js';
import { cameraView, readPairing } from './pair-scan.js';
import { whyNot } from './pair-neither.js';

/** Codes replaced by themselves before the page waits for a press, so a forgotten tab stops asking. */
const FRESH_CODES = 5;

/** A look at a pairing is given up after this long: a phone that changes network can leave one without an end. */
export const LOOK_TIMEOUT_MS = 15_000;

/** A pairing call of a signed-in device. */
export const signedIn = (path, body, options) => api(`/api/v1/pairings${path}`, { method: 'POST', body, ...options });
/** How the pairing of a code this account showed or read stands. */
export const look = code => signedIn('/status', { code }, { timeoutMs: LOOK_TIMEOUT_MS });

/** Run `step` every `ms` while `box` is on the page, until it says it is done. */
export function repeat(box, ms, step) {
  let stopped = false;
  const again = async () => {
    if (stopped || !box.isConnected) return;
    let done = false;
    try { done = await step(); } catch (error) { console.warn('dba: pairing could not be read', error); }
    if (!done && !stopped) setTimeout(again, ms);
  };
  setTimeout(again, ms);
  return () => { stopped = true; };
}

/**
 * A code to read or type, and the ways to read the other screen's instead.
 * @param {HTMLElement} box drawn into; what follows replaces it
 * @param {object} side
 * @param {() => Promise<any>} side.open asks for a code: { code, url, expires_in, interval, … }
 * @param {(opened: any) => Promise<string>} side.look the pairing's status; anything but 'open' or 'expired' ends this view
 * @param {('add'|'join')[]} side.reads the kinds of code this side reads
 * @param {(code: string, kind?: 'add'|'join'|null) => Promise<void>} side.onCode the other screen's code; its kind is known when it was scanned
 * @param {(opened: any) => any} side.how what to do with the code shown here
 * @param {(take: (read: any) => void) => HTMLElement} [side.also] another way to connect, drawn first; `take` gives onCode what it read
 * @param {string} side.other the other device, as a phrase
 */
export function codeView(box, { open, look: status, reads, onCode, how, other, also }) {
  const shown = h('div', { class: 'pair-shown' });
  const reading = h('div', { class: 'stack' });
  const said = h('div', { role: 'alert' });
  let stop = () => {};
  const take = async (code, kind) => {
    stop(); replace(said);
    try { await onCode(code, kind); } catch (error) { replace(said, errorNotice(error), whyNot(error)); buttons(); fresh(FRESH_CODES); }
  };
  const renew = () => replace(shown, h('p', {}, 'The code ran out.'), withHelp(h('button', { type: 'button', onclick: () => fresh(FRESH_CODES) }, 'Show a new code'), 'Shows another code, good for 2 minutes. Nothing was added.'));
  async function fresh(left) {
    stop();
    let opened;
    try { opened = await open(); } catch (error) { replace(shown, errorNotice(error)); return; }
    replace(shown, h('div', { id: 'pair-qr' }, qrSvg(opened.url, { label: 'QR code for the other device' })), h('div', {}, how(opened), h('p', { id: 'pair-code', class: 'pair-code' }, opened.code), opened.nearby_number ? h('p', { id: 'pair-nearby-number' }, 'On the same Wi-Fi? Then there is nothing to scan: on your signed-in device choose Devices, then Add a device, and enter ', h('strong', { class: 'mono' }, String(opened.nearby_number)), '.') : null));
    stop = repeat(box, opened.interval * 1000, async () => {
      const state = await status(opened);
      if (state === 'expired') { if (left > 1) await fresh(left - 1); else renew(); return true; }
      return state !== 'open';
    });
  }
  const typed = h('input', { name: 'code', required: true, autocomplete: 'off', autocapitalize: 'characters', spellcheck: 'false', maxlength: 12, placeholder: 'XXXX-XXXX' });
  const form = h('form', { class: 'stack', id: 'pair-type' },
    labeled('Or type the code from the other screen', typed, `The 8 letters and digits ${other} shows. Codes last 2 minutes and work once.`),
    h('div', { class: 'actions' }, withHelp(h('button', { type: 'submit', class: 'secondary' }, 'Use this code'), 'Connects the two devices. Nothing is added until you approve it on the signed-in one.')));
  form.addEventListener('submit', event => {
    event.preventDefault();
    const pairing = readPairing(typed.value);
    if (!pairing) { replace(said, errorNotice(new Error('A code has 8 letters and digits, like K7QM-2X9D.'))); return; }
    take(pairing.code);
  });
  const buttons = () => replace(reading, h('div', { class: 'actions' }, withHelp(h('button', { type: 'button', class: 'secondary', id: 'pair-use-camera', onclick: () => {
    replace(said); replace(reading, cameraView({ kinds: reads, onCode: take, onStop: buttons }));
  } }, 'Scan the other screen instead'), `Turns on this device's camera so you can point it at ${other}. The picture stays on this device.`)));
  buttons();
  replace(box, also?.(take), shown, reading, form, said);
  fresh(FRESH_CODES);
}
