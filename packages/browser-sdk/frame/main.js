/**
 * Entry point of the embeddable frame, protocol v1 (spec/frame.md). Bundled with the browser SDK
 * into frontend/frame/v<release>/frame.js by scripts/build-frame.mjs.
 */
import { FrameSession } from './session.js';
import { FrameDBA, probeStorage, browserName } from './store.js';
import { isSharedOrigin } from './origins.js';
import { checkBinding } from './policy.js';
import { createPanel } from './panel.js';

/** This release's name, as `ready.release` reports it. Bump it (and release) for any change. */
export const RELEASE = '1.3';

let bound = false;

// §3: the first { dba: "frame", v: 1 } from the parent window binds the session to its origin;
// every later window message is ignored here (the SDK separately hears its own approval popup).
addEventListener('message', event => {
  if (bound) return;
  const binding = checkBinding(event, { parent: window.parent, self: window, ancestorOrigins: location.ancestorOrigins });
  if (!binding) return;
  bound = true;
  if (binding.refused) { binding.port?.close(); return; }
  start(binding.port, binding.embedder).catch(() => binding.port.close());
});

async function start(port, { origin, development }) {
  const storage = await probeStorage();
  const panel = createPanel(document.getElementById('panel'));
  const slot = name => new FrameDBA({ origin: location.origin, name: name ? `${origin}#${name}` : origin, storage, requestedBy: origin });
  const session = new FrameSession({
    port, embedder: { origin, development, shared: isSharedOrigin(origin) }, slot,
    panel,
    openPopup: (url, name) => window.open(url, name, 'popup,width=520,height=760'),
    listen: handler => { addEventListener('message', handler); return () => removeEventListener('message', handler); },
    release: RELEASE, storage, selfOrigin: location.origin, label: `${origin} (${browserName()})`,
    base: new URL('.', import.meta.url).href
  });
  await session.start();
  // The panel is measured while the embedder may still hide the iframe; once shown at its real
  // width, a changed height is sent again as `show`.
  new ResizeObserver(() => { if (!panel.root.hidden) session.resized(panel.measure()); }).observe(panel.root);
  port.addEventListener('message', event => { session.handle(event.data); });
  port.addEventListener('messageerror', () => session.error('limit_exceeded'));
  // Browsers that fire `close` on a MessagePort tell the frame when the embedder closed its end.
  port.addEventListener('close', () => session.close());
  addEventListener('pagehide', () => session.close());
  port.start();
}
