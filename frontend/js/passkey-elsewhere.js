/**
 * For a passkey that is on another device than this one: the approval page's link, to open there. No
 * browser says whether it holds a passkey, and one that does not only offers a QR code or a security
 * key, so every page that asks for one shows this beside it.
 */
import { copyButton, h } from './html.js';
import { withHelp } from './help.js';
import { qrSvg } from './qr.js';

/** @param {string} url the approval page with its signed link @param {string} [number] the number to type there */
export const onAnotherDevice = (url, number) => h('details', { class: 'passkey-elsewhere' }, h('summary', {}, 'The passkey is on another device?'),
  h('p', {}, 'Open the approval page on the device that has it: point that device\'s camera at this code, or send it the link.', number ? [' It asks for the number ', h('strong', { class: 'mono' }, number), '.'] : null),
  h('div', { class: 'pair-shown' }, h('div', {}, qrSvg(url, { label: 'QR code of the approval page' }))),
  h('div', { class: 'actions' }, withHelp(copyButton('Copy the link', () => url), 'Copies the address of the approval page for this request. Send it only to yourself: it shows what is asked, and works until the request is over.')));
