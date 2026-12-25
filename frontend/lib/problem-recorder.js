// Generated from packages/cli/problem-recorder.js by scripts/sync-browser-lib.mjs. Do not edit.
/**
 * What devicebasedauth.org may put in a problem report, for its pages and the dba command alike.
 * SubEtha's reports client removes the secrets it can recognize; this keeps the rest from reaching
 * it: credentials, enrollment tickets, recovery and pairing codes, passkey data, a link's fragment,
 * and what people and sites named things. It records in memory only, and nothing is sent until the
 * person has seen the report and agreed (frontend/docs/problem-reports.html).
 *
 * scripts/sync-browser-lib.mjs copies this file to frontend/lib/ for the pages.
 */

/** DBA's own secrets and ids, removed even from what the person writes. */
export const OWN_SECRETS = [
  // Every prefixed secret or id (enr_, emv_, erl_, inv_, dbak_, dbae_, acct_, dev_, …). Error codes
  // are lowercase words, so one capital or digit after the prefix is what tells them apart.
  /\b[a-z]{2,8}_(?=[\w.~-]*[A-Z0-9])[\w.~-]{6,}/g,
  // Recovery codes (XXXX-XXXX-XXXX) and pairing codes (XXXX-XXXX), as shown or typed in lowercase.
  /\b[a-z0-9]{4}(?:-[a-z0-9]{4}){2,}\b/gi,
  /\b(?=[a-z-]*[A-Z0-9])[A-Za-z0-9]{4}-[A-Za-z0-9]{4}\b/g
];

/**
 * After one of these, that many path parts are ids or names, however much they look like words.
 * packages/cli/problem-recorder.test.js checks this against every route the Worker has.
 */
const IDS_AFTER = {
  'circle-notices': 3, 'circle-memberships': 2, held: 2, proxy: Infinity,
  ...Object.fromEntries(('circles changes invitations members cas home-rules change-requests location-handoffs lists addresses enrollments ' +
    'enrollment-tokens push-subscriptions credentials devices step-ups address-lists area-lists hours-lists roles areas hours gates ' +
    'gate-links gate-requests audiences audience-takeovers audience-delegates keys spaces links trust-policies identities group-invites mutes ' +
    'assertion-issuers agent-keys oauth-clients webhooks responses batches vector_stores files sessions ssf installations routes ' +
    'notifications lifecycle channels push directory clerk-link').split(' ').map(name => [name, 1]))
};
/** The API's own words that follow one of those. */
const NOT_IDS = new Set(['location-handoffs/upload', 'identities/link', 'group-invites/settings', 'group-invites/mutes', 'agent-keys/exchange', 'webhooks/clerk',
  ...['describe', 'attestation-challenge', 'tpm-activation', 'approve', 'readiness', 'deny', 'redeem'].map(word => `enrollments/${word}`)]);
const API_WORD = /^(?:v1|\.?[a-z]+(?:[-_][a-z]+)*(?:\.(?:json|pem))?)$/;

/** `/api/v1/credentials/crd_…/renew` becomes `/api/v1/credentials/*\/renew`: the route, without whose it is. */
export function routeOnly(address) {
  let ids = 0;
  let before = '';
  return new URL(address, 'http://page.invalid').pathname.split('/').map(part => {
    if (!part) return part;
    const isId = ids > 0 && !NOT_IDS.has(`${before}/${part}`);
    ids = isId ? ids - 1 : (Object.hasOwn(IDS_AFTER, part) ? IDS_AFTER[part] : 0);
    before = part;
    return !isId && API_WORD.test(part) ? part : '*';
  }).join('/');
}

/** Only these are the program's own faults, whose messages speak of code. Others may repeat what was typed. */
const FAULTS = new Set(['TypeError', 'ReferenceError', 'RangeError']);
const QUOTED = /(["'`“‘]).*?["'`”’]/gs;
const CODE = /^(?:[a-z][a-z0-9_]{0,63}|E[A-Z]{2,15})$/;
const FRAME = /^\s*(?:at )?(?:async )?(?:([\w$.<> ]{1,80}?)(?: \(|@))?((?:(?:https?|file):\/)?\/[^\s()]+?):(\d+):(\d+)\)?$/;

/** Function names and places in DBA's files; the message a stack repeats is neither. */
function framesOnly(stack, message) {
  if (typeof stack !== 'string') return '';
  const at = message ? stack.indexOf(message) : -1;
  const lines = (at < 0 ? stack : stack.slice(at + message.length)).split('\n');
  return lines.flatMap(line => {
    const [, name, file, row, column] = FRAME.exec(line) ?? [];
    return file ? [`at ${name || 'anonymous'} (${new URL(file, 'http://page.invalid').pathname.split('/').at(-1)}:${row}:${column})`] : [];
  }).join('\n');
}

/** What the program itself got wrong, as opposed to an answer it was given. */
const isFault = error => FAULTS.has(error?.name);

/** An answer a person or the server gave, which the program explains: not something that broke. */
const ANSWER = /denied|expired|cancel|closed|blocked|timeout|required|insufficient|limited|too_many|already|pending|mismatch|recovery_code|recovery_gate/;

/**
 * Whether a report is worth offering: for the program's own faults and the server's, and for any
 * refusal that is not an answer while someone is signing in, signing up, approving, consenting,
 * recovering or pairing (`inCeremony`), since they may have no other way to tell anyone.
 */
export const broke = (error, inCeremony) => isFault(error) || error?.status >= 500 || (inCeremony && typeof error?.code === 'string' && !ANSWER.test(error.code));

/** An error as a report may hold it: its kind, its code and where it happened. */
export function errorOnly(error) {
  const { name, message, stack, code, status } = error !== null && typeof error === 'object' ? error : {};
  const kind = typeof name === 'string' && /^[A-Z][A-Za-z]{0,39}$/.test(name) ? name : 'Error';
  const text = typeof message === 'string' ? message : '';
  const known = [Number.isInteger(status) && status > 0 ? `HTTP ${status}` : '', CODE.test(code) ? code : ''].filter(Boolean).join(' ');
  return {
    name: kind,
    message: known || (FAULTS.has(kind) ? text.replace(QUOTED, '[left out]') : '') || '[message left out]',
    stack: framesOnly(stack, text)
  };
}

/** Where reports go, as /api/public/config says it, or null. The server has checked it (src/services/problem-reports.js). */
const destination = settings => (settings?.topic && settings.key ? { topic: settings.topic, key: settings.key } : { topic: null, key: null });

/**
 * One program's recorder. `secrets` gives values that are secret now, whatever their shape.
 * @param {{ Reporter: Function, app: string, version?: string, page?: () => string, secrets?: () => Iterable<string | null | undefined>, fetch?: typeof fetch, storage?: object }} options
 */
export function createRecorder({ Reporter, app, version = 'unknown', page, secrets = () => [], ...client }) {
  const reporter = new Reporter({ app, version, page, remove: [...OWN_SECRETS, secrets], ...client });
  const noted = new WeakSet();
  return {
    reporter,
    /** Where reports go, from this server's own configuration; without one they stay off. */
    configure(settings, release) {
      reporter.configure({ ...destination(settings), ...(/^[\w.-]{1,64}$/.test(release ?? '') ? { version: release } : {}) });
      return reporter.enabled;
    },
    /** What was done: a fixed name, and facts that are nobody's words. */
    step: (what, detail) => reporter.step(what, detail),
    /** Keeps an error once, however many places see it; says whether it was new. */
    error(error) {
      if (error !== null && typeof error === 'object') {
        if (noted.has(error)) return false;
        noted.add(error);
      }
      reporter.error(errorOnly(error));
      return true;
    },
    request({ method, url, status, code, requestId }) {
      reporter.request({ method, url: routeOnly(url), status, code: CODE.test(code) ? code : null, requestId });
    }
  };
}

/**
 * A fetch that keeps how this server's requests ended: never their headers, bodies or queries.
 * `onEnd` is told each one, so a caller can offer a report.
 */
export function recordingFetch({ recorder, origin, fetch, onEnd = () => {} }) {
  return async (input, init) => {
    const url = new URL(typeof input === 'string' || input instanceof URL ? String(input) : input.url, origin);
    if (url.origin !== origin) return fetch(input, init);
    const asked = { method: init?.method ?? input.method ?? 'GET', url: url.pathname };
    let response;
    try { response = await fetch(input, init); } catch (error) {
      // The caller stopped it: nothing went wrong.
      if (error?.name !== 'AbortError') { recorder.request({ ...asked, code: 'network_error' }); onEnd({ ...asked, status: 0 }); }
      throw error;
    }
    const body = response.ok ? null : await response.clone().json().catch(() => null);
    const ended = { ...asked, status: response.status, code: body?.code ?? null, requestId: response.headers.get('cf-ray') ?? undefined };
    recorder.request(ended);
    onEnd(ended);
    return response;
  };
}
