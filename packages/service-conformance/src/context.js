// What every case gets: the target's origin, a fetch that reaches it, the setup adapter and a few
// helpers for JSON calls and failures. Nothing here knows how the reference implementation is built.

/** A conformance failure: the target did something the spec does not allow. */
export class ConformanceError extends Error {
  constructor(message, details) { super(message); this.name = 'ConformanceError'; this.details = details; }
}

/** Fail with `message` unless `condition` holds. */
export function check(condition, message, details) {
  if (!condition) throw new ConformanceError(message, details);
}

/** A short description of a response for failure messages. */
export const describe = response => `${response.status} ${typeof response.body === 'object' && response.body ? JSON.stringify(response.body).slice(0, 300) : String(response.body).slice(0, 300)}`;

/** Check the error shape every API error uses (`spec/conventions.md`: JSON `{ error, code, ... }`). */
export function checkError(response, status, code, what) {
  check(response.status === status, `${what}: expected HTTP ${status}${code ? ` ${code}` : ''}, got ${describe(response)}`);
  check(/json/.test(response.headers.get('Content-Type') || ''), `${what}: the error is not JSON (Content-Type ${response.headers.get('Content-Type')})`);
  check(response.body && typeof response.body.error === 'string' && typeof response.body.code === 'string', `${what}: the error has no string error and code: ${describe(response)}`);
  if (code) check(response.body.code === code, `${what}: expected code ${code}, got ${describe(response)}`);
}

/**
 * The context a case runs with.
 * @param {object} options
 * @param {string} options.origin the target, e.g. http://localhost:8787
 * @param {(request: Request) => Promise<Response>} options.fetch how to reach it (and any URL it names)
 * @param {object} options.adapter owner sessions and funding (see adapters/local-dev.js)
 * @param {object} options.reference the reference OpenAPI document
 * @param {object} [options.frameReleases] the reference frame releases (frontend/frame/integrity.json)
 * @param {(ms: number) => Promise<void>} [options.pause] wait for the target's background work
 *   (status-list publishing); a test of an in-process target can run its timers instead
 * @param {string} options.run a short id that makes this run's account names unique
 */
export function createContext({ origin, fetch, adapter, reference, frameReleases = {}, pause = ms => new Promise(resolve => setTimeout(resolve, ms)), run }) {
  const target = new URL(origin).origin;
  const url = path => /^https?:/.test(path) ? path : `${target}${path}`;
  const ctx = {
    origin: target, adapter, reference, frameReleases, pause, run, url,
    /** fetch, with relative paths on the target. */
    fetch: (path, init = {}) => fetch(new Request(url(path), init)),
    /**
     * A call that reads the body: { status, headers, body } with body parsed when it is JSON.
     * `auth` is an Authorization value; objects as `body` are sent as JSON.
     */
    async call(method, path, { auth, body, headers = {} } = {}) {
      const init = { method, headers: { ...headers } };
      if (auth) init.headers.Authorization = auth;
      if (body !== undefined) {
        init.body = typeof body === 'string' ? body : JSON.stringify(body);
        init.headers['Content-Type'] ||= 'application/json';
      }
      // A service may limit requests per address (the reference: 240 a minute in production). The
      // access sweeps send hundreds, so wait as a polite client would rather than fail on 429.
      let response;
      for (let attempt = 0; ; attempt++) {
        response = await ctx.fetch(path, init);
        if (response.status !== 429 || attempt >= 30) break;
        await response.body?.cancel();
        const after = Number(response.headers.get('Retry-After'));
        await new Promise(resolve => setTimeout(resolve, (Number.isFinite(after) && after > 0 ? Math.min(after, 60) : 5) * 1000));
      }
      const text = await response.text();
      let parsed = text;
      if (/json/.test(response.headers.get('Content-Type') || '')) { try { parsed = JSON.parse(text); } catch { /* left as text */ } }
      return { status: response.status, headers: response.headers, body: parsed };
    },
    /** A new owner (a signed-in account holder) from the adapter, with a name unique to this run. */
    async owner(label) {
      const name = `sc${run}${label}`.replace(/[^A-Za-z0-9_-]/g, '').slice(0, 64);
      return { name, ...(await adapter.owner(ctx, name)) };
    },
    /** Put `microdollars` of DBA allowance on an owner's account through the adapter. */
    fund: (owner, microdollars) => adapter.fund(ctx, owner, microdollars)
  };
  return ctx;
}
