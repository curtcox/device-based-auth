/** New devices waiting on this device's network (spec/pairing.md §1.1): the signed-in side types the number one shows instead of reading its code. */
import { h, replace } from './html.js';
import { labeled, withHelp } from './help.js';
import { errorNotice } from './errors.js';

/** Names shown; a shared network may have more waiting. */
const NAMED = 5;

/**
 * Hidden until `show` is given a device.
 * @param {(number: string) => void} use connects the device that shows this number
 * @returns {{ box: HTMLElement, show: (devices: { name: string|null }[]) => void }}
 */
export function nearbyDevices(use) {
  const names = h('p', { id: 'pair-nearby-names', role: 'status' });
  const said = h('div', { role: 'alert' });
  const typed = h('input', { name: 'nearby', required: true, inputmode: 'numeric', autocomplete: 'off', maxlength: 4, placeholder: '0000' });
  const form = h('form', { class: 'stack' },
    labeled('Number on its screen', typed, 'The 4 digits the new device shows under its code. Type only a number you can see on a device in front of you, never one somebody sent you.'),
    h('div', { class: 'actions' }, withHelp(h('button', { type: 'submit', id: 'pair-nearby-use' }, 'Connect it'), 'Shows you which device it is. Nothing is added until you approve it here.')));
  form.addEventListener('submit', event => {
    event.preventDefault();
    const number = typed.value.trim();
    if (!/^\d{4}$/.test(number)) { replace(said, errorNotice(new Error('The number has 4 digits. It is on the new device, under its code.'))); return; }
    replace(said); typed.value = ''; use(number);
  });
  const box = h('section', { class: 'stack', id: 'pair-nearby', hidden: true }, h('h3', {}, 'Waiting on this network'), names, form, said);
  let shown = '';
  const show = devices => {
    const listed = devices.slice(0, NAMED).map(device => `“${device.name || 'Unnamed device'}”`).join(', ');
    const text = devices.length > NAMED ? `${listed} and ${devices.length - NAMED} more` : listed;
    // Polled: what is being typed stays, and a screen reader hears only changes.
    if (text !== shown) { shown = text; replace(names, text); }
    box.hidden = !devices.length;
  };
  return { box, show };
}
