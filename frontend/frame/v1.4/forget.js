/**
 * The top-level confirmation for the frame's `forget` (spec/frame.md §8), opened as a popup from
 * a click in the frame's panel. It only answers its opener (the frame, same origin); the frame
 * then revokes the credential and deletes the key.
 */
const root = document.getElementById('forget');
let request = null;
try { request = JSON.parse(decodeURIComponent(location.hash.slice(1))); } catch { request = null; }
const valid = request && typeof request.nonce === 'string' && /^[0-9a-f-]{36}$/.test(request.nonce) && typeof request.origin === 'string' && /^https?:\/\/[^/\s]{1,260}$/.test(request.origin);

const say = (...nodes) => root.replaceChildren(...nodes);
const p = text => Object.assign(document.createElement('p'), { textContent: text });

if (!valid || !window.opener || window.top !== window) {
  say(p('Open this page from the app’s devicebasedauth.org panel.'));
} else {
  const answer = confirmed => {
    window.opener.postMessage({ source: 'devicebasedauth-frame', type: 'forget', nonce: request.nonce, confirmed }, location.origin);
    say(p(confirmed ? 'Done: the device is being revoked. You can close this window.' : 'Kept. You can close this window.'));
    setTimeout(() => window.close(), 600);
  };
  const origin = document.createElement('strong');
  origin.className = 'mono'; origin.id = 'forget-origin'; origin.textContent = request.origin;
  const intro = document.createElement('p');
  intro.append('Forget the device that ', origin, ' uses? Its credential is revoked everywhere and its key is deleted from this browser. The app can ask for a new one later, which you would approve and pay for again.');
  const yes = Object.assign(document.createElement('button'), { type: 'button', textContent: 'Forget and revoke', id: 'forget-confirm' });
  const no = Object.assign(document.createElement('button'), { type: 'button', textContent: 'Keep it', className: 'secondary' });
  yes.addEventListener('click', () => answer(true));
  no.addEventListener('click', () => answer(false));
  const actions = document.createElement('div'); actions.className = 'actions'; actions.append(yes, no);
  say(intro, actions);
}
