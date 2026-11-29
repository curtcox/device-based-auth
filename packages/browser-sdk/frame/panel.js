/**
 * The frame's own panel (spec/frame.md §8): what the person sees inside the iframe while the
 * embedder shows it. Every string from the embedder is set as text. Buttons here only open
 * top-level devicebasedauth.org windows or cancel; nothing is approved, spent or revoked here.
 */
import { describeGrant } from '../../verify/src/grants.js';

const el = (tag, attrs = {}, ...children) => {
  const node = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) if (k.startsWith('on')) node.addEventListener(k.slice(2), v); else node.setAttribute(k, v);
  for (const child of children.flat()) if (child !== null && child !== undefined && child !== false) node.append(child);
  return node;
};
const buttons = (...items) => el('div', { class: 'actions' }, items);
const button = (text, onclick, secondary = false) => el('button', { type: 'button', ...(secondary ? { class: 'secondary' } : {}), onclick }, text);

const sharedWarning = view => view.shared ? el('p', { class: 'warn', id: 'shared-origin' },
  el('strong', {}, 'Shared address. '), `Many apps can be served from ${view.origin}. Every one of them can use this device, not only this app.`) : null;
const storageNote = view => view.storage === 'session' ? el('p', { class: 'note', id: 'session-only' },
  'This browser does not let devicebasedauth.org keep a device here, so this device lasts only while this tab is open.') : null;

const VIEWS = {
  consent: view => [
    el('h1', {}, 'Connect to devicebasedauth.org?'),
    el('p', { class: 'origin' }, el('strong', {}, view.origin), view.label ? el('span', { class: 'muted' }, ` (calls itself “${view.label}”)`) : null),
    view.purpose ? el('p', {}, view.purpose) : null,
    el('p', {}, `asks for a device of its own on ${view.aud.join(', ')} that may:`),
    el('ul', {}, view.grants.map(grant => el('li', {}, describeGrant(grant)))),
    sharedWarning(view), storageNote(view),
    el('p', { class: 'muted' }, 'You review it, and your devicebasedauth.org account pays for it, in a devicebasedauth.org window. The app never sees the key or the credential.'),
    buttons(button('Review on devicebasedauth.org…', view.review), button('Not now', view.cancel, true))
  ],
  approve: view => [
    el('h1', {}, 'Approve in the devicebasedauth.org window'),
    el('p', {}, `Finish there to connect ${view.origin}. This panel closes by itself.`),
    buttons(button('Open the window again', view.review), button('Cancel', view.cancel, true))
  ],
  gate: view => [
    el('h1', {}, 'Waiting for approval'),
    el('p', {}, `One of your gates must approve a request from ${view.origin}. Check the device or service that approves for you.`)
  ],
  confirm_forget: view => [
    el('h1', {}, 'Forget this app’s device?'),
    el('p', {}, `${view.origin} loses its device here, and its credential is revoked everywhere. Confirm in a devicebasedauth.org window.`),
    sharedWarning(view),
    buttons(button('Continue on devicebasedauth.org…', view.review), button('Cancel', view.cancel, true))
  ]
};

/** The panel in `root`: show(reason, view) renders and returns the height the embedder must allow. */
export function createPanel(root) {
  const measure = () => Math.ceil(root.getBoundingClientRect().height);
  return {
    root, measure,
    show(reason, view) {
      root.replaceChildren(...VIEWS[reason](view));
      root.dataset.reason = reason;
      root.hidden = false;
      return measure();
    },
    hide() { root.hidden = true; root.replaceChildren(); delete root.dataset.reason; }
  };
}
