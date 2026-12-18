/**
 * Help on interactive pages, in one convention (AGENTS.md, "Help on pages"):
 *
 * - every page opens with pageIntro(): what you can do here and why you would;
 * - every field has a hint: what its value means and when to set it (labeled(), checkLabel());
 * - every button has a hint: what it does and when to use it (withHelp(), or describe() pointing
 *   at a hint shared by a row of buttons or a table's per-row buttons);
 * - a button whose action is hard to undo or may surprise says so in its always-visible hint,
 *   and confirmButton() repeats the consequence before acting.
 *
 * A hint is visible text, tied to its control with aria-describedby, so a screen reader reads it
 * as the control's description. frontend/tests/help.spec.js fails for a field or button without
 * one. Hints are built with h(), so they may carry untrusted text safely.
 */
import { h } from './html.js';

let counter = 0;
/** A fresh id for a hint element. */
export const helpId = () => `help-${++counter}`;

/**
 * A hint: a short line of help text with an id, for describe() to point at.
 * @param {...any} children text or nodes
 * @returns {HTMLElement}
 */
export function hint(...children) { return h('span', { class: 'hint', id: helpId() }, ...children); }

/**
 * Make hint elements part of a control's accessible description (added to any already there).
 * @param {HTMLElement} control
 * @param {...HTMLElement} hints elements with ids
 * @returns {HTMLElement} the control
 */
export function describe(control, ...hints) {
  const ids = new Set((control.getAttribute('aria-describedby') || '').split(/\s+/).filter(Boolean));
  for (const el of hints) { if (!el) continue; if (!el.id) el.id = helpId(); ids.add(el.id); }
  if (ids.size) control.setAttribute('aria-describedby', [...ids].join(' '));
  return control;
}

/**
 * A labelled field: the label, then its hint, then the control, in one wrapper (a flex item in a
 * .row form, so controls in a row stay aligned). The hint sits outside the <label>, so the field's
 * name is the label text alone and the hint is its description.
 * @param {any} text the label text (string or nodes)
 * @param {HTMLElement} control input, select or textarea
 * @param {any} help what the value means and when to set it (string, node or array)
 * @param {object} [attrs] attributes for the wrapper (class, id, hidden)
 */
export function labeled(text, control, help, attrs = {}) {
  if (!control.id) control.id = helpId();
  const line = h('span', { class: 'hint hint-line', id: helpId() }, help);
  describe(control, line);
  return h('div', { ...attrs, class: `field ${attrs.class || ''}`.trim() }, h('label', { for: control.id }, text), line, control);
}

/**
 * A checkbox or radio with its label and a hint below it.
 * @param {HTMLElement} control
 * @param {any} text the label text
 * @param {any} help
 * @param {object} [attrs] attributes for the wrapper
 */
export function checkLabel(control, text, help, attrs = {}) {
  const line = h('span', { class: 'hint hint-line', id: helpId() }, help);
  describe(control, line);
  return h('div', { class: 'check-field', ...attrs }, h('label', { class: 'check' }, control, text), line);
}

/**
 * A button (or link styled as one) with its hint below it: what it does and when to use it.
 * @param {HTMLElement} button
 * @param {any} help
 * @returns {HTMLElement} a wrapper holding both
 */
export function withHelp(button, help) {
  const line = h('span', { class: 'hint', id: helpId() }, help);
  describe(button, line);
  return h('span', { class: 'with-help' }, button, line);
}

/**
 * A list of hints for a row of buttons, one item per button, each tied to its button.
 * @param {Array<[HTMLElement, any]>} pairs [button, help] (null entries are skipped)
 * @returns {HTMLElement} a <ul class="button-help">
 */
export function buttonHelp(pairs) {
  return h('ul', { class: 'button-help' }, pairs.filter(Boolean).map(([button, help]) => {
    const item = h('li', { id: helpId() }, h('strong', {}, button.textContent.trim()), ': ', help);
    describe(button, item);
    return item;
  }));
}

/**
 * The opening of a page: what you can do here and why you would want to, with optional detail
 * folded away under "More about this page".
 * @param {object} intro
 * @param {any} intro.what what the page lets you do
 * @param {any} [intro.why] when and why you would use it
 * @param {any} [intro.more] longer explanation (nodes or text), collapsed
 * @returns {HTMLElement}
 */
export function pageIntro({ what, why, more }) {
  return h('div', { class: 'page-intro' },
    h('p', {}, what),
    why ? h('p', { class: 'muted' }, why) : null,
    more ? h('details', { class: 'more-help' }, h('summary', {}, 'More about this page'), [more].flat().map(part => typeof part === 'string' ? h('p', {}, part) : part)) : null);
}
