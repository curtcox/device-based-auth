/** The button for what cannot be undone or may surprise. The dashboard's confirmButton is this one. */
import { h, replace } from './html.js';
import { describe, helpId, hint } from './help.js';

/**
 * Two-step confirmation: the first click reveals a confirm button. The consequence is stated
 * before the first click too: pass `help` (shown under the button: what it does, when to use it,
 * and what cannot be undone), or `describedBy` (a hint shared by a table's per-row buttons).
 * @param {{ onError: (error: Error) => void }} options onError: shows why it failed
 */
export function askingButton(label, question, onConfirm, { onError, confirmLabel = `Yes, ${label.toLowerCase()}`, help, describedBy } = {}) {
  const wrap = h('span', { class: 'confirm' });
  const start = h('button', { type: 'button', class: 'danger small' }, label);
  if (describedBy) describe(start, describedBy);
  const reset = () => replace(wrap, start);
  start.addEventListener('click', () => {
    const asked = h('span', { class: 'small', id: helpId() }, question, ' ');
    const yes = describe(h('button', { type: 'button', class: 'danger small' }, confirmLabel), asked);
    yes.addEventListener('click', async () => {
      yes.disabled = true;
      try { await onConfirm(); } catch (error) { onError(error); reset(); }
    });
    const cancel = describe(h('button', { type: 'button', class: 'secondary small', onclick: reset }, 'Cancel'), asked);
    replace(wrap, asked, yes, ' ', cancel);
  });
  replace(wrap, start);
  if (!help) return wrap;
  const line = hint(help);
  describe(start, line);
  return h('span', { class: 'with-help' }, wrap, line);
}
