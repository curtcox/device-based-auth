/**
 * The browser SDK as the frame runs it (spec/frame.md §7): one slot per embedder origin
 * (new DBA({ name: embedderOrigin })), enrollment requests that name the embedder as
 * requested_by, and a session-only key in memory where the browser gives the frame no IndexedDB.
 */
import { DBA } from '../dba.js';
import { signJws } from '../../verify/src/jose.js';

// Session-only slots: they last as long as this frame document.
const memory = new Map();

export class FrameDBA extends DBA {
  /**
   * @param {object} options { origin, name (the embedder origin, plus "#next" for a pending
   *   enrollment), storage: 'persistent'|'session', requestedBy (the embedder origin) }
   */
  constructor({ origin, name, storage, requestedBy }) {
    super({ origin, name });
    this.storage = storage; this.requestedBy = requestedBy;
  }

  async ready() {
    if (this.storage !== 'session') return super.ready();
    this.state = memory.get(this.name) || null;
    return !!this.credential && this.expiresIn() > 0;
  }

  async save() { if (this.storage === 'session') memory.set(this.name, this.state); else await super.save(); }

  async forget() {
    if (this.storage !== 'session') return super.forget();
    clearTimeout(this.renewTimer); this.state = null; memory.delete(this.name);
  }

  /** As the SDK's, plus requested_by; return_origin stays devicebasedauth.org (§8). */
  async enrollmentRequest(request = {}) {
    const { privateKey, publicJwk } = await this.key();
    const device = { kind: 'browser', ...request.device, key_protection: 'webcrypto-nonextractable' };
    return signJws({ typ: 'dba-enroll+jwt', jwk: publicJwk }, { iat: Math.floor(Date.now() / 1000), aud: request.aud, grants: request.grants, ...(request.manifest ? { manifest: request.manifest } : {}), ...(request.confirm ? { confirm: request.confirm } : {}), device, requested_by: this.requestedBy, return_origin: location.origin }, privateKey);
  }
}

/**
 * 'persistent' when this (possibly partitioned) context can open IndexedDB, else 'session'.
 * Private windows and some third-party storage settings refuse it.
 */
export async function probeStorage(factory = globalThis.indexedDB) {
  if (!factory) return 'session';
  try {
    await new Promise((resolve, reject) => {
      const request = factory.open('devicebasedauth-probe', 1);
      request.onsuccess = () => { request.result.close(); resolve(); };
      request.onerror = () => reject(request.error);
      request.onblocked = () => reject(new Error('blocked'));
    });
    return 'persistent';
  } catch { return 'session'; }
}

/** "Chrome on macOS", for the device label (embedder origin and browser, §7). */
export function browserName(ua = navigator.userAgent) {
  const browser = /Edg\//.test(ua) ? 'Edge' : /Firefox\//.test(ua) ? 'Firefox' : /Chrome\//.test(ua) ? 'Chrome' : /Safari\//.test(ua) ? 'Safari' : 'Browser';
  const os = /Android/.test(ua) ? 'Android' : /iPhone|iPad/.test(ua) ? 'iOS' : /Mac OS X/.test(ua) ? 'macOS' : /Windows/.test(ua) ? 'Windows' : /Linux/.test(ua) ? 'Linux' : '';
  return `${browser}${os ? ` on ${os}` : ''}`;
}
