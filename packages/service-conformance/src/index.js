// The service conformance suite (spec/service-conformance.md): black-box checks that a
// devicebasedauth.org service, this one or another implementation, does what the specs say.
// Run it in-process (src/service-conformance.test.js) or against a URL (cli.js).
import { createContext, ConformanceError } from './context.js';
import { cases as discovery } from './rest/discovery.js';
import { cases as access } from './rest/access.js';
import { cases as devices } from './rest/devices.js';
import { cases as money } from './rest/money.js';
import { cases as frameHeaders } from './frame/headers.js';
import { cases as frameProtocol } from './frame/protocol.js';

export { ConformanceError, createContext } from './context.js';
export { localDevAdapter } from './adapters/local-dev.js';

/** Every case, in the order they run. Ids are stable: `<slice>.<area>.<name>`. */
export const CASES = [...discovery, ...access, ...devices, ...money, ...frameHeaders, ...frameProtocol];

/**
 * Run the suite.
 * @param {object} options
 * @param {string} options.origin the service under test
 * @param {(request: Request) => Promise<Response>} [options.fetch] how to reach it (default: global fetch)
 * @param {object} options.adapter owner sessions and funding (spec/service-conformance.md §3)
 * @param {object} options.reference the reference OpenAPI document (frontend/openapi.json)
 * @param {object} [options.frameReleases] the reference frame releases (frontend/frame/integrity.json)
 * @param {(ms: number) => Promise<void>} [options.pause] how to wait for background work (default: sleep)
 * @param {object} [options.browser] a Playwright Browser, for the cases that need one (else skipped)
 * @param {(id: string) => boolean} [options.select] which cases to run
 * @param {(result: object) => void} [options.onResult] called after each case
 * @returns {Promise<{ id: string, title: string, spec: string, ok: boolean, skipped?: string, message?: string, ms: number }[]>}
 */
export async function runConformance({ origin, fetch = request => globalThis.fetch(request), adapter, reference, frameReleases, pause, browser, select = () => true, onResult = () => {} }) {
  const run = Math.random().toString(36).slice(2, 10);
  const ctx = createContext({ origin, fetch, adapter, reference, frameReleases, pause, run });
  ctx.browser = browser;
  const results = [];
  for (const entry of CASES) {
    if (!select(entry.id)) continue;
    const started = Date.now();
    let result;
    if (entry.needs === 'browser' && !browser) {
      result = { id: entry.id, title: entry.title, spec: entry.spec, ok: true, skipped: 'needs a browser', ms: 0 };
      results.push(result); onResult(result);
      continue;
    }
    try {
      await entry.run(ctx);
      result = { id: entry.id, title: entry.title, spec: entry.spec, ok: true };
    } catch (error) {
      // Anything but a ConformanceError is a broken run (or a target that broke the client), and
      // is reported with its stack so it can be told apart.
      result = { id: entry.id, title: entry.title, spec: entry.spec, ok: false, message: error instanceof ConformanceError ? error.message : `${error.code ? `${error.code}: ` : ''}${error.stack || error.message}` };
    }
    result.ms = Date.now() - started;
    results.push(result); onResult(result);
  }
  return results;
}
