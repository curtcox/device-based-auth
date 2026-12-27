/** The sites and grants part of a dashboard form: issuing by API, enrollment tokens and trust policies. */
import { h, notice, field } from './html.js';
import { validateGrants } from '/lib/verify/index.js';
import { reveal } from './dashboard.js';
import { labeled, hint, describe } from './help.js';

/** Audience checkboxes, all described by one hint. */
export function audienceBoxes(audiences, help) {
  const line = hint(help);
  line.classList.add('hint-line');
  return h('fieldset', {}, h('legend', {}, 'Audiences'), line, audiences.map(a => h('label', { class: 'check', title: a.description || '' },
    describe(h('input', { type: 'checkbox', name: 'aud', value: a.name, checked: a.name === 'hashbin.org' }), line), a.name)));
}

/** The audiences ticked in a form. */
export const chosenAudiences = form => [...form.querySelectorAll('input[name="aud"]:checked')].map(i => i.value);

/** The grants, as JSON text; `help` says what they are for. */
export const grantsField = (help, value, rows = 6) => labeled('Grants (JSON array)', h('textarea', { name: 'grants', rows, required: true, spellcheck: 'false', value }),
  [help, ' Build them with the ', h('a', { href: '/tools/builder.html' }, 'grant builder'), ' or read ', h('a', { href: '/docs/concepts/grant.html' }, 'Grant'), '.']);

/** The form's grants, or null after saying in `out` what is wrong with them. */
export function grantsFrom(form, out) {
  let grants;
  try { grants = JSON.parse(field(form, 'grants')); } catch { reveal(out, notice('error', 'The grants are not valid JSON.')); return null; }
  const problems = validateGrants(grants);
  if (!problems.length) return grants;
  reveal(out, notice('error', h('strong', {}, 'The grants are not valid: '), h('ul', {}, problems.map(p => h('li', {}, p)))));
  return null;
}
