/**
 * Dashboard handoffs from the interactive docs (todo/interactive_docs.md §5.2, STATUS B18): an
 * example that changes a security setting opens a dashboard page as `#<page>&prefill=<json>`,
 * where json is `{ form, fields }`. The values fill that form, which is then marked as filled in
 * from elsewhere. Nothing is ever submitted: the owner reads the form and submits it through the
 * page's own checks (a recent sign-in for gates). Any page can make such a link, so only the forms
 * listed here can be filled, values are set as plain text, and a form's other fields keep their
 * defaults.
 */
import { h } from './html.js';

/** Form ids that a docs example may fill, with the page each is on. */
export const PREFILL_FORMS = Object.freeze({ 'gate-webhook-form': 'gates', 'gate-totp-form': 'gates', 'gate-device-form': 'gates', 'joined-consent': 'sites' });
const MAX_LENGTH = 4096;

/**
 * Split a hash route from its prefill.
 * @param {string} raw the hash without its '#'
 * @returns {{ route: string, prefill: { form: string, fields: Record<string, unknown> } | null }}
 */
export function splitPrefill(raw) {
  const at = raw.indexOf('&prefill=');
  if (at < 0) return { route: raw, prefill: null };
  const route = raw.slice(0, at);
  try {
    const text = decodeURIComponent(raw.slice(at + '&prefill='.length));
    if (text.length > MAX_LENGTH) return { route, prefill: null };
    const value = JSON.parse(text);
    const page = route.split('/')[0];
    if (!value || typeof value.form !== 'string' || PREFILL_FORMS[value.form] !== page) return { route, prefill: null };
    if (!value.fields || typeof value.fields !== 'object' || Array.isArray(value.fields)) return { route, prefill: null };
    return { route, prefill: { form: value.form, fields: value.fields } };
  } catch { return { route, prefill: null }; }
}

/** A field's value as the text an input shows: objects as indented JSON. */
const asText = value => (typeof value === 'string' ? value : JSON.stringify(value, null, 2));

/**
 * Fill the named form in root from a prefill. Returns the names filled, or null when the form is
 * not on the page.
 * @param {ParentNode} root
 * @param {{ form: string, fields: Record<string, unknown> }} prefill
 */
export function applyPrefill(root, prefill) {
  const form = root.querySelector(`form#${prefill.form}`);
  if (!form) return null;
  const filled = [];
  for (const [name, value] of Object.entries(prefill.fields)) {
    const elements = [...form.elements].filter(el => el.name === name && el.type !== 'hidden' && el.type !== 'password' && el.type !== 'file');
    if (!elements.length) continue;
    for (const el of elements) {
      if (el.type === 'checkbox' || el.type === 'radio') el.checked = Array.isArray(value) ? value.includes(el.value) : value === true || value === el.value;
      else el.value = asText(value);
    }
    filled.push(name);
  }
  if (filled.length) {
    form.prepend(h('div', { class: 'notice warn', role: 'status', 'data-prefilled': '' },
      h('strong', {}, 'Filled in by a devicebasedauth.org docs example. '),
      `Check every field (${filled.join(', ')}) before you submit; nothing has been sent.`));
    form.scrollIntoView?.({ block: 'start' });
  }
  return filled;
}
