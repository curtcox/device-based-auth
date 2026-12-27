/**
 * Runs the site's own browser code in jsdom, for unit tests beside it (frontend/js/*.test.js): the
 * page's real HTML, a stand-in for the server, and an address that records where the page goes. The
 * code keeps state per page load, so each openPage() imports it anew. What only a browser or the real
 * server can show stays in frontend/tests/.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { vi } from 'vitest';
import { DBA } from '../packages/browser-sdk/dba.js';

const ORIGIN = 'https://devicebasedauth.org';
const read = path => readFileSync(join(import.meta.dirname, '../frontend', path), 'utf8');
const KNOWN = Object.entries(JSON.parse(read('openapi.json')).paths)
  .flatMap(([path, methods]) => Object.keys(methods).map(method => new RegExp(`^${method.toUpperCase()} ${path.replace(/[.]/g, '\\.').replace(/\{\w+\}/g, '[^/]+')}$`)));

let open = null;

/** A refusal, as the server words one. */
export const refuse = (status, code, details = {}) => ({ refusal: { status, body: { error: `Refused: ${code}`, code, ...details } } });

/** Rejects once the call is given up, as fetch does. */
const aborted = signal => new Promise((_answer, reject) => signal?.addEventListener('abort', () => reject(signal.reason)));

/** Answers fetch from `answers` ("GET /path" → a value, refuse(…), or a function of the call), else from `worker`, and keeps every call. */
function serve(answers, worker) {
  for (const route of Object.keys(answers)) if (!KNOWN.some(known => known.test(route))) throw new Error(`The API has no ${route} (frontend/openapi.json)`);
  const calls = []; const unexpected = [];
  const fetch = async (address, { method = 'GET', headers = {}, body, signal } = {}) => {
    const url = new URL(address, ORIGIN);
    const call = { route: `${method} ${url.pathname}`, query: url.search, headers, body: body && JSON.parse(body) };
    calls.push(call);
    if (!(call.route in answers) && worker) return worker(method, `${url.pathname}${url.search}`, { headers, body });
    if (!(call.route in answers)) unexpected.push(call.route);
    const given = answers[call.route] ?? refuse(404, 'not_answered_in_this_test');
    const answer = await Promise.race([typeof given === 'function' ? given(call) : given, aborted(signal)]);
    return answer instanceof Response ? answer : Response.json(answer.refusal?.body ?? answer, { status: answer.refusal?.status ?? 200 });
  };
  return { answers, calls, unexpected, fetch, sent: route => calls.filter(call => call.route === route) };
}

/** Listeners the page puts on window and document, which outlive it here: the next test is another page. */
function trackListeners() {
  const added = [];
  for (const target of [window, document]) {
    const add = target.addEventListener;
    vi.spyOn(target, 'addEventListener').mockImplementation((...listener) => { added.push([target, listener]); return add.apply(target, listener); });
  }
  return () => { for (const [target, listener] of added) target.removeEventListener(...listener); };
}

/**
 * Open a page of the site. Timers are the test's (vi.advanceTimersByTimeAsync; vi.waitFor moves them on).
 * @param {{ at?: string, answers?: object, devices?: object, clerk?: object, navigator?: object, worker?: (method: string, path: string, sent: object) => Promise<Response> }} page at: its address,
 *   whose HTML is put in the document; answers: the server’s (serve); devices: what the SDK holds for
 *   each slot, by name; clerk: Clerk's object, already loaded; navigator: what the browser offers
 *   beside its name (credentials, mediaDevices); worker: a real one, for what `answers` leaves out
 */
export function openPage({ at = '/app.html', answers = {}, devices = {}, clerk, navigator = {}, worker } = {}) {
  closePage();
  vi.resetModules();
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date'], now: Date.now() });
  const url = new URL(at, ORIGIN);
  const server = serve(answers, worker);
  const dropListeners = trackListeners();
  const address = { href: url.href, origin: url.origin, pathname: url.pathname, search: url.search, hash: url.hash, reload: vi.fn(), assign: vi.fn() };
  vi.stubGlobal('location', address);
  vi.spyOn(history, 'replaceState').mockImplementation((state, title, to) => { const { href, pathname, search, hash } = new URL(to, address.href); Object.assign(address, { href, pathname, search, hash }); });
  vi.stubGlobal('fetch', server.fetch);
  vi.stubGlobal('matchMedia', () => ({ matches: false }));
  vi.stubGlobal('navigator', { userAgent: 'Mozilla/5.0 (Macintosh) Chrome/140', maxTouchPoints: 0, ...navigator });
  if (navigator.credentials) vi.stubGlobal('PublicKeyCredential', class {});
  if (clerk) { vi.stubGlobal('Clerk', { load: async () => {}, ...clerk }); vi.stubGlobal('__internal_ClerkUICtor', class {}); }
  const slots = { ...devices };
  // A slot is kept once something is asked of it, as a page may load it again.
  const DBA = Object.assign(function ({ name }) { return (slots[name] ??= fakeDevice()); }, { slots: async () => Object.keys(slots) });
  vi.doMock('/sdk/dba.js', () => ({ DBA }));
  document.documentElement.innerHTML = read(url.pathname.slice(1)).replace(/^[\s\S]*?<html[^>]*>|<\/html>\s*$/g, '');
  open = { server, dropListeners };
  return { server, address, text: () => document.querySelector('#main').textContent.replace(/\s+/g, ' ') };
}

/** Ends the page. Fails when it called something the test gave no answer for. */
export function closePage() {
  if (!open) return;
  const { server, dropListeners } = open;
  open = null;
  dropListeners(); vi.clearAllTimers(); vi.useRealTimers(); vi.restoreAllMocks(); vi.unstubAllGlobals(); vi.doUnmock('/sdk/dba.js');
  localStorage.clear(); sessionStorage.clear();
  if (server.unexpected.length) throw new Error(`The page called what this test does not answer: ${[...new Set(server.unexpected)].join(', ')}`);
}

/**
 * The SDK's object for one slot. Holds no credential unless `payload` is given (of account acct_here
 * unless it says another); `does` replaces or adds members the SDK has.
 */
export function fakeDevice({ payload = null, actions = [], ...does } = {}) {
  for (const name of Object.keys(does)) if (!(name in DBA.prototype)) throw new Error(`The SDK has no ${name} (packages/browser-sdk/dba.js)`);
  const holding = (credential, says) => ({ credential, payload: { acct: 'acct_here', ...says }, actions });
  const device = {
    // As in the SDK, everything a slot holds is in its state, so copying that moves the device.
    pending: null, state: payload && holding('held', payload),
    get payload() { return device.state?.payload ?? null; },
    set payload(says) { device.state = says && holding('held', says); },
    get credential() { return device.state?.credential ?? null; },
    expiresIn: () => (device.payload ? 3600 : 0),
    ready: async () => !!device.payload,
    allows: action => !!device.state?.actions?.includes(action),
    headers: async (method, url) => ({ Authorization: 'DPoP held', DPoP: `${method} ${url}` }),
    nonceChallenge: async () => false,
    revoke: vi.fn(async () => { device.state = null; }), forget: vi.fn(async () => { device.state = null; }),
    save: vi.fn(async () => {}), keep: vi.fn(async credential => { device.state = holding(credential, { acct: 'acct_new' }); })
  };
  return Object.defineProperties(device, Object.getOwnPropertyDescriptors(does));
}

/** The element a selector finds, or null. */
export const shown = selector => document.querySelector(selector);

/** The button or link with exactly this text. */
export function named(text) {
  const found = [...document.querySelectorAll('button, a')].filter(el => el.textContent.trim() === text);
  if (found.length !== 1) throw new Error(`${found.length} buttons or links say “${text}”`);
  return found[0];
}

/** Press a button (a selector, or what named() found) as a person would: not when it is hidden or disabled. */
export function press(target) {
  const el = typeof target === 'string' ? document.querySelector(target) : target;
  if (!el) throw new Error(`Nothing to press at ${target}`);
  if (el.disabled || el.closest('[hidden]')) throw new Error(`${el.id || el.textContent} cannot be pressed`);
  el.click();
}

/** Type into a field, as a person would. */
export function type(selector, value) {
  const el = document.querySelector(selector);
  if (el.type === 'checkbox') el.checked = value; else el.value = value;
  el.dispatchEvent(new Event('input', { bubbles: true })); el.dispatchEvent(new Event('change', { bubbles: true }));
}

/** Wait until `check` no longer throws: up to 4 s, for a machine busy with other tests. */
export const until = check => vi.waitFor(check, { timeout: 4000 });

/** Wait until a selector finds an element. */
export const appears = selector => until(() => { if (!shown(selector)) throw new Error(`Nothing on the page matches ${selector}`); });
