/**
 * Runs the site's own browser code in jsdom, for unit tests beside it (frontend/js/*.test.js): the
 * page's real HTML, a stand-in for the server, and an address that records where the page goes. The
 * code keeps state per page load, so each openPage() imports it anew. What only a browser or the real
 * server can show stays in frontend/tests/.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { vi } from 'vitest';

const ORIGIN = 'https://devicebasedauth.org';
const read = path => readFileSync(join(import.meta.dirname, '../frontend', path), 'utf8');
const KNOWN = Object.entries(JSON.parse(read('openapi.json')).paths)
  .flatMap(([path, methods]) => Object.keys(methods).map(method => new RegExp(`^${method.toUpperCase()} ${path.replace(/[.]/g, '\\.').replace(/\{\w+\}/g, '[^/]+')}$`)));

let open = null;

/** A refusal, as the server words one. */
export const refuse = (status, code, details = {}) => ({ refusal: { status, body: { error: `Refused: ${code}`, code, ...details } } });

/** Answers fetch from `answers` ("GET /path" → a value, refuse(…), or a function of the call), and keeps every call. */
function serve(answers) {
  for (const route of Object.keys(answers)) if (!KNOWN.some(known => known.test(route))) throw new Error(`The API has no ${route} (frontend/openapi.json)`);
  const calls = []; const unexpected = [];
  const fetch = async (address, { method = 'GET', headers = {}, body } = {}) => {
    const url = new URL(address, ORIGIN);
    const call = { route: `${method} ${url.pathname}`, query: url.search, headers, body: body && JSON.parse(body) };
    calls.push(call);
    if (!(call.route in answers)) unexpected.push(call.route);
    const given = answers[call.route] ?? refuse(404, 'not_answered_in_this_test');
    const answer = await (typeof given === 'function' ? given(call) : given);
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
 * @param {{ at?: string, answers?: object, devices?: object, clerk?: object }} page at: its address,
 *   whose HTML is put in the document; answers: the server’s (serve); devices: what the SDK holds for
 *   each slot, by name; clerk: Clerk's object, already loaded
 */
export function openPage({ at = '/app.html', answers = {}, devices = {}, clerk } = {}) {
  closePage();
  vi.resetModules();
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date'], now: Date.now() });
  const url = new URL(at, ORIGIN);
  const server = serve(answers);
  const dropListeners = trackListeners();
  const address = { href: url.href, origin: url.origin, pathname: url.pathname, search: url.search, hash: url.hash, reload: vi.fn(), assign: vi.fn() };
  vi.stubGlobal('location', address);
  vi.stubGlobal('fetch', server.fetch);
  if (clerk) { vi.stubGlobal('Clerk', { load: async () => {}, ...clerk }); vi.stubGlobal('__internal_ClerkUICtor', class {}); }
  vi.doMock('/sdk/dba.js', () => ({ DBA: function ({ name }) { return devices[name] ?? fakeDevice(); } }));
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

/** The SDK's object for one slot. Holds no credential unless `payload` is given; `does` replaces its methods. */
export function fakeDevice({ payload = null, actions = [], ...does } = {}) {
  const device = {
    payload, state: { credential: payload && 'held' },
    ready: async () => !!device.payload,
    allows: action => actions.includes(action),
    headers: async (method, url) => ({ Authorization: 'DPoP held', DPoP: `${method} ${url}` }),
    nonceChallenge: async () => false,
    revoke: vi.fn(async () => { device.payload = null; }), forget: vi.fn(async () => { device.payload = null; }),
    save: vi.fn(async () => {}), keep: vi.fn(async () => {}), ...does
  };
  return device;
}

/** Press what is found, as a person would: not when it is hidden or disabled. */
export function press(selector) {
  const el = document.querySelector(selector);
  if (!el) throw new Error(`Nothing to press at ${selector}`);
  if (el.disabled || el.closest('[hidden]')) throw new Error(`${selector} cannot be pressed`);
  el.click();
}

/** Type into a field, as a person would. */
export function type(selector, value) {
  const el = document.querySelector(selector);
  if (el.type === 'checkbox') el.checked = value; else el.value = value;
  el.dispatchEvent(new Event('input', { bubbles: true })); el.dispatchEvent(new Event('change', { bubbles: true }));
}
