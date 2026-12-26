/**
 * OpenID Connect consent page. GET /oauth/authorize redirects here with the client's query string;
 * the signed-in user allows or denies, and POST /oauth/authorize answers with the URL to return to.
 * Two kinds of client: a site signing the user in (a registered audience), or an app (MCP client,
 * client_id dbamcp_…) asking to use the account through the MCP server like an API key.
 */
import { api } from './api.js';
import { initAuth, signedInAccounts, signedInLabel, authMode } from './auth.js';
import { signedInHere } from './signed-in-here.js';
import { holdTo, renderSignIn, switchAccount } from './sign-in.js';
import { accountCard } from './account-card.js';
import { accountAsked, goBack, noteAnswer, suggestionNote } from './authorize-account.js';
import { h, $, replace, badge, notice, dl } from './html.js';
import { b64u, unb64u } from '/lib/verify/index.js';
import { labeled, checkLabel, withHelp, buttonHelp, describe } from './help.js';
import { reverifyNotice } from './dashboard-reverify.js';
import { errorNotice } from './errors.js';
import { reportable } from './report-offer.js';
import { noteAppRequest, noteSiteRequest } from './consent-report.js';
import { deviceConsent } from './authorize-device.js';
import { joinAccount } from './pair-new.js';
import { sitePicker } from './authorize-audiences.js';
import { claimPicker } from './authorize-claims.js';
import { watchReadiness, confirmationStep, confirmedText, stepsPanel } from './readiness.js';

const PARAMS = ['client_id', 'redirect_uri', 'response_type', 'scope', 'state', 'nonce', 'code_challenge', 'code_challenge_method', 'resource', 'acr_values', 'sub', 'claims', 'id_token_hint', 'prompt'];
const MCP_PREFIX = 'dbamcp_';
const SCOPE_TEXT = {
  openid: 'Your devicebasedauth.org account id',
  profile: 'A name, if you give one below',
  email: 'Your verified email address, if you allow it below',
  github: 'Your GitHub login, if you allow it below',
  device: 'Which device you signed in with (device id, credential id and device name), when you use one'
};
/** Is this among what the site asks for with OpenID Connect's `prompt`? */
const asksFor = value => (query.get('prompt') || '').split(' ').includes(value);
const root = $('#authorize-root');
const query = new URLSearchParams(location.search);
const request = Object.fromEntries(PARAMS.filter(p => query.has(p)).map(p => [p, query.get(p)]));

const seconds = n => n % 60 === 0 ? `${n / 60} minute${n === 60 ? '' : 's'}` : `${n} seconds`;
/** A refusal, with the offer to report it beside it when this server takes reports. */
const refused = error => reportable(errorNotice(error), error);
const refusedBecause = (why, error) => replace(root, reportable(notice('error', why), error));
let waiting = null;
/** Monthly limits (site → dollars) an earlier consent gave this client; null until the server has said. */
let currentLimits = null;

/**
 * The sign-in waits for its gates (task B7): show the request's number (the approver types it),
 * offer this page's own answers (an authenticator code or a security key) for entries that deny
 * on timeout, and ask again until the server returns where to go.
 */
function showWaiting(gateRequest, out, decide) {
  const factors = gateRequest.factors?.entries || [];
  const inline = gateRequest.entries.map((entry, index) => {
    if (entry.outcome || entry.on_timeout === 'allow') return null;
    return (factors[index]?.gates || []).filter(g => g.kind === 'totp' || g.kind === 'webauthn').map(g => inlineFactor(gateRequest, index, g));
  });
  replace(out, h('div', { class: 'panel', id: 'sign-in-gate' },
    h('h3', {}, 'Waiting for approval'),
    h('p', {}, 'Your sign-in needs approval. Request number ', h('strong', { class: 'mono', id: 'gate-number' }, gateRequest.number), ' — check that the approver sees the same number.'),
    h('ul', {}, gateRequest.entries.map(entry => h('li', {},
      entry.outcome ? badge(entry.outcome === 'allow' ? 'approved' : 'denied', entry.outcome === 'allow' ? 'approved' : 'denied') : badge('pending', 'waiting'), ' ',
      entry.on_timeout === 'allow' ? `allowed if nobody answers within ${seconds(entry.timeout_s)}` : `denied if nobody answers within ${seconds(entry.timeout_s)}`))),
    inline.flat().filter(Boolean).length ? [h('h4', {}, 'Or answer here'), inline] : null,
    gateRequest.approve_url ? h('p', { class: 'small muted' }, 'Approvers with an authenticator app or security key can also use the link sent to your browsers.') : null));
  clearTimeout(waiting);
  waiting = setTimeout(() => decide(true, true), Math.max(1, gateRequest.retry_after || 2) * 1000);
}

function inlineFactor(gateRequest, entry, gate) {
  const status = h('div', {});
  const send = async proof => {
    try { await api(`/api/v1/gate-requests/${encodeURIComponent(gateRequest.id)}/answer`, { method: 'POST', body: { entry, gate: gate.id, decision: 'allow', number: gateRequest.number, ...proof } }); replace(status, notice('success', 'Approved; signing you in…')); }
    catch (error) { replace(status, errorNotice(error)); }
  };
  if (gate.kind === 'totp') {
    const input = h('input', { name: 'code', inputmode: 'numeric', autocomplete: 'one-time-code', maxlength: 6, 'aria-label': `Code from ${gate.label || 'the authenticator app'}` });
    const form = h('form', { class: 'row' },
      labeled(`Code from “${gate.label || 'authenticator app'}”`, input, 'The 6-digit code this authenticator app shows now. Each code works once.'),
      h('div', { class: 'actions' }, withHelp(h('button', { type: 'submit' }, 'Approve with code'), 'Approves this sign-in yourself, with the code, instead of waiting for someone else to answer.')));
    form.addEventListener('submit', event => { event.preventDefault(); send({ totp: { code: input.value.trim() } }); });
    return h('div', {}, form, status);
  }
  const key = async () => {
    try {
      const text = `dba-gate-answer\n${gateRequest.id}\n${entry}\nallow\n${gateRequest.factors.salt}`;
      const challenge = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text)));
      const a = await navigator.credentials.get({ publicKey: { challenge, rpId: gateRequest.factors.rp_id, allowCredentials: [{ type: 'public-key', id: unb64u(gate.credential_id) }], userVerification: gate.user_verification === 'required' ? 'required' : 'preferred' } });
      await send({ webauthn: { credential_id: b64u(new Uint8Array(a.rawId)), clientDataJSON: b64u(new Uint8Array(a.response.clientDataJSON)), authenticatorData: b64u(new Uint8Array(a.response.authenticatorData)), signature: b64u(new Uint8Array(a.response.signature)) } });
    } catch (error) { replace(status, (error.name === 'NotAllowedError' ? notice('error', 'The security key did not answer.') : errorNotice(error))); }
  };
  return h('div', {}, withHelp(h('button', { type: 'button', onclick: key }, `Approve with “${gate.label || 'security key'}”`),
    'Asks this security key, which must be with you now, to approve this sign-in, instead of waiting for someone else to answer.'), status);
}

/** Never follow anything but a web address, whatever the server says (a javascript: URL would run on this origin). */
function follow(redirect) {
  const next = new URL(redirect);
  if (next.protocol !== 'https:' && next.protocol !== 'http:') throw Object.assign(new Error('The app\'s return address is not a web address'), { code: 'invalid_redirect_uri' });
  location.assign(next.href);
}

/**
 * A connector the owner already allowed (perhaps on another site's screen, task B17 VX6): the
 * server answers with the redirect at once, or says the screen is needed. Any failure shows it.
 */
async function alreadyAllowed() {
  // The limits this client already has, so a wider request starts from them.
  try {
    const result = await api('/oauth/authorize', { method: 'POST', body: { ...request, approve: true, only_if_granted: true } });
    if (!result.redirect) { currentLimits = result.budgets ?? {}; return false; }
    replace(root, notice('info', 'You allowed this before; returning to the app…'));
    follow(result.redirect);
    return true;
  } catch { return false; }
}

/** Binds this page's round-trip nonces to it (a sign-in latency rule, done/signin_latency.md). */
const rttKey = Array.from(crypto.getRandomValues(new Uint8Array(16)), b => b.toString(16).padStart(2, '0')).join('');

/**
 * A sign-in the account's latency rule times (401 use_rtt_nonce): take the samples it still
 * wants at once, each a round trip to /api/v1/rtt, and give back the nonce /oauth/authorize
 * reads the best time from. Nothing renders between them, so each is one network round trip.
 */
async function timeRoundTrips(challenge, out) {
  replace(out, notice('info', 'Checking your connection to devicebasedauth.org…'));
  let nonce = challenge.rtt_nonce;
  for (let left = challenge.rtt?.samples_left ?? 1; left > 1; left--) {
    nonce = (await api('/api/v1/rtt', { method: 'POST', body: { key: rttKey, nonce }, auth: false })).nonce;
  }
  return { rtt_key: rttKey, rtt_nonce: nonce };
}

/** Allow or deny, then follow the redirect the server returns. */
function decider(out, extra = () => ({}), answered = () => {}) {
  const decide = async (approve, again = false) => {
    if (!again) for (const b of root.querySelectorAll('button')) b.disabled = true;
    try {
      const post = timing => api('/oauth/authorize', { method: 'POST', body: { ...request, ...(approve ? extra() : {}), approve, rtt_key: rttKey, ...timing } });
      let result;
      try { result = await post({}); }
      catch (error) {
        // Timed once: a second challenge means the samples came too late (a stale nonce).
        if (error.code !== 'use_rtt_nonce') throw error;
        result = await post(await timeRoundTrips(error.details, out));
      }
      if (result.pending) { showWaiting(result.gate_request, out, decide); return; }
      clearTimeout(waiting);
      if (approve) answered(result.denied);
      replace(out, notice('info', approve ? (result.denied ? 'Not approved; returning to the app…' : 'Returning to the app…') : 'Returning without access…'));
      follow(result.redirect);
    } catch (error) {
      replace(out, error.code === 'reverification_required'
        ? reverifyNotice({ what: 'Allowing this needs a sign-in or confirmation from the last 10 minutes.', retry: () => decide(approve) })
        : refused(error));
      for (const b of root.querySelectorAll('button')) b.disabled = false;
    }
  };
  return decide;
}

/** Exact, or both on a loopback address with the same path (any port): the server's own rule. */
function redirectMatches(registered, presented) {
  if (registered === presented) return true;
  try {
    const a = new URL(registered); const b = new URL(presented); const loop = u => u.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(u.hostname);
    return loop(a) && loop(b) && a.pathname === b.pathname && a.search === b.search && !b.hash;
  } catch { return false; }
}

/** Only web addresses become links, whatever the server says. */
const webLink = (href, text, id) => { try { const u = new URL(href); return ['https:', 'http:'].includes(u.protocol) ? h('a', { href: u.href, target: '_blank', rel: 'noopener', id }, text) : null; } catch { return null; } };

/**
 * A site the account has no account linked at yet (task B17 VX6): say so before approval, with
 * the site's own ways to create or link one, and check again on request. The client may still be
 * allowed (its calls are refused until the account is linked). Says nothing when the site can't tell.
 */
function siteLinkNotice(client, resource) {
  const box = h('div', { id: 'site-link' });
  const check = async () => {
    const r = await api(`/api/v1/oauth/site-link?resource=${encodeURIComponent(resource)}`).catch(() => null);
    if (!r || r.linked !== false) { replace(box, r?.linked === true && box.childElementCount ? notice('success', `Your ${r.site} account is linked.`) : null); return; }
    const create = r.signin_url && webLink(r.signin_url, `create a ${r.site} account`, 'site-signup');
    const link = webLink(r.link_url, 'link the account you have', 'site-link-existing');
    replace(box, notice('warn',
      h('strong', {}, `You don’t have a ${r.site} account linked to devicebasedauth.org yet.`),
      ` ${client.client_name} can connect, but it can’t do anything on ${r.site} until you `,
      create ? [create, ' (sign in there with devicebasedauth.org) or '] : null, link ?? 'link one there', '. ',
      withHelp(h('button', { type: 'button', class: 'link', id: 'site-link-again', onclick: check }, 'Check again'), `Asks ${r.site} again, after you have created or linked an account there.`)));
  };
  check();
  return box;
}

/**
 * The most a client may spend in a month at one site, chosen here and kept in that site's grant.
 * Blank is allowed, and said plainly. `read()` gives dollars, null for no limit, or undefined (the
 * server keeps what it has) when the page could not learn whether there is a limit to remove.
 */
function limitField(site) {
  const input = h('input', { type: 'number', name: `limit-${site}`, min: '0', max: '1000000', step: '0.01', inputmode: 'decimal', placeholder: 'No limit', value: currentLimits?.[site] === undefined ? '' : String(currentLimits[site]) });
  const note = h('span', {});
  const say = () => replace(note, input.value === '' && !input.validity.badInput ? !currentLimits ? `Blank keeps any limit this app already has at ${site}; with none, only your balance there stops it.` : `No limit set: only your balance at ${site} and that site’s own limits stop it.` : `${site} refuses anything beyond this until the next calendar month (UTC).`);
  input.addEventListener('input', say); say();
  const read = () => {
    if (!input.checkValidity()) { input.focus(); throw new Error(`The monthly limit for ${site} must be dollars and cents, or blank for no limit.`); }
    return input.value === '' ? currentLimits ? null : undefined : Number(input.value);
  };
  return { site, read, el: labeled(`Monthly limit at ${site} ($)`, input, ['The most this app may spend at ', site, ' in a month, in dollars and cents. ', note]) };
}

/** The registered client this request names, or null after saying why it cannot go on. */
async function loadClient() {
  const query = `client_id=${encodeURIComponent(request.client_id)}${request.resource ? `&resource=${encodeURIComponent(request.resource)}` : ''}`;
  const client = await api(`/oauth/client?${query}`, { auth: false }).catch(error => ({ error }));
  if (client.error) { refusedBecause('This app registration is not valid. Ask the app to connect again.', client.error); return null; }
  const asked = (request.scope || '').split(' ').filter(Boolean);
  noteAppRequest(client, asked, isOidcSignIn(client, asked) ? [] : askedScopes(client, client.connector).unknown);
  if (!client.redirect_uris.some(r => redirectMatches(r, request.redirect_uri))) { refusedBecause(`The return address ${request.redirect_uri} is not one this app registered. For your safety you will not be sent there.`); return null; }
  return client;
}

/**
 * Confidential OIDC sign-in (e.g. Firebase Identity Platform, task B17 GO11): no MCP resource,
 * only OIDC scopes (openid / profile / device).
 */
const isOidcSignIn = (client, rawScopes) => client.oidc_capable && !request.resource && !client.connector && rawScopes.includes('openid') && rawScopes.every(s => SCOPE_TEXT[s]);

/**
 * What the app asks for: a connector for one of the sites (hashbin, cronly, subetha) asks for that
 * site's own actions, written with or without its namespace; any other app for DBA's API scopes.
 */
function askedScopes(client, site) {
  const known = site ? site.actions : client.scopes;
  const bare = s => site && s.startsWith(`${site.namespace ?? site.site.split('.')[0]}:`) ? s.slice(s.indexOf(':') + 1) : s;
  // Sign-in scopes are no permissions of an app: the server leaves them out too (actionScopes, src/auth/scopes.js).
  const signIn = s => s === 'openid' || s === 'offline_access' || (SCOPE_TEXT[s] && !known[s]);
  const asked = (request.scope || '').split(' ').filter(s => s && !signIn(s)).map(bare);
  const scopes = asked.length ? asked : site ? site.default_actions : client.default_scopes;
  return { known, scopes, unknown: scopes.filter(s => !known[s]) };
}

/** The other sites, which can be connected on this same screen, each with its read-only defaults. */
function otherSites(site) {
  const others = (site?.others || []).map(o => ({ ...o, box: h('input', { type: 'checkbox', name: 'also', value: o.site }), limit: limitField(o.site) }));
  for (const o of others) { const show = () => { o.limit.el.hidden = !o.box.checked; }; o.box.addEventListener('change', show); show(); }
  return others;
}

/** The sites asked for (through the gateway: every site it names actions of), each of which gets a limit. */
function namedSites(site, scopes) {
  if (!site) return [];
  return site.gateway ? site.sites.filter(s => scopes.some(a => a.startsWith(`${s.namespace}:`))).map(s => s.site) : [site.site];
}

/** Where the app will act, in words. */
function connectTarget(site) {
  if (site?.gateway) return `your ${site.site} accounts through devicebasedauth.org’s gateway (one connector for all of them)`;
  return site ? `your ${site.site} account through its MCP server` : 'your devicebasedauth.org account through the MCP server, the way an API key would';
}

/** What connecting costs and how to undo it: shown, and part of Allow's help. */
function costNote(client, site) {
  return site
    ? h('p', { class: 'small muted', id: 'connector-note' }, `Connecting is paid from your devicebasedauth.org balance as an issuance, and each hourly refresh as a token. ${client.client_name} gets one connection for all the sites you allow; it appears under Credentials, where one Revoke ends it everywhere within minutes.`)
    : h('p', { class: 'small muted' }, 'Reads it makes are paid from your balance like an API key’s, with no monthly limit. It appears under API keys in the dashboard, where you can revoke it at any time; it stops working at once.');
}

/** Who the app is (as it claims, or as devicebasedauth.org knows it), and what to watch for. */
function appIntro(client, site) {
  const target = connectTarget(site);
  return [
    client.known
      ? h('p', { id: 'known-client' }, h('strong', {}, `${client.client_name} by ${client.known.vendor}`), ` — ${client.known.consent} It wants to use ${target}.`)
      : h('p', {}, 'An app that calls itself ', h('strong', {}, client.client_name), ` wants to use ${target}. The name is the app’s own claim; check the return address below.`),
    site && !site.gateway && !site.third_party && client.resource ? siteLinkNotice(client, client.resource) : null,
    site?.third_party ? h('p', { class: 'small', id: 'third-party-site' }, `${site.site} is run by its owner, not by devicebasedauth.org. devicebasedauth.org checked only that its owner controls ${site.site}; what it does with these permissions is up to it.`) : null,
    client.loopback_only ? notice('warn', 'This app can only receive the answer on this computer (a local address). Allow it only if you just started it yourself, here.') : null
  ];
}

/** The optional read-only connections to the other sites. */
function othersSection(client, others) {
  if (!others.length) return null;
  const otherHelp = o => `Also lets ${client.client_name} use your ${o.site} account, with only the read actions named, so it can connect there later without asking you. Leave it unticked to keep ${o.site} out of it.`;
  return [
    h('h3', {}, 'Also connect, read-only (optional)'),
    h('ul', { id: 'connector-others', class: 'plain' }, others.map(o => h('li', {}, checkLabel(o.box, [' ', h('strong', {}, o.site), ` — ${Object.values(o.default_actions).join('; ')}`], otherHelp(o)), o.limit.el))),
    h('p', { class: 'small muted' }, `When ${client.client_name} later asks for a site you ticked, it connects without asking you again.`)
  ];
}

/** An MCP client asks to act for the account with some of its API scopes. */
async function appConsent() {
  const client = await loadClient();
  if (!client) return;
  const rawScopes = (request.scope || '').split(' ').filter(Boolean);
  if (isOidcSignIn(client, rawScopes)) return signInConsent({ name: client.client_name }, await api('/api/v1/whoami'), rawScopes);
  const site = client.connector;
  const { known, scopes, unknown } = askedScopes(client, site);
  if (site && !unknown.length && await alreadyAllowed()) return;
  const others = otherSites(site);
  const limits = namedSites(site, scopes).map(limitField);
  const sites = await sitePicker(client, scopes);
  const out = h('div', {});
  const cost = costNote(client, site);
  const decide = decider(out, () => {
    const ticked = others.filter(o => o.box.checked);
    const chosen = [...limits, ...ticked.map(o => o.limit)];
    return { ...sites.read(), ...(others.length ? { also: ticked.map(o => o.site) } : {}), ...(chosen.length ? { budgets: Object.fromEntries(chosen.map(l => [l.site, l.read()])) } : {}) };
  });
  const ready = h('div', { id: 'readiness-box', 'aria-live': 'polite' });
  replace(root, ready,
    h('div', { class: 'panel' },
      h('h2', { id: 'client-name' }, client.client_name),
      accountCard('The app will act for this account and spend from it.', () => switchAccount()),
      appIntro(client, site),
      h('h3', {}, 'It will be able to'),
      h('ul', { id: 'app-scopes' }, scopes.map(s => h('li', {}, h('code', {}, s), ` — ${known[s] || 'unknown permission (the request will be refused)'}`))),
      unknown.length ? reportable(notice('error', 'This request names permissions that do not exist and will be refused.')) : null,
      sites.el,
      h('p', { class: 'small', id: 'data-destination' }, `What it reads there goes to ${client.client_name}.`),
      limits.length ? [h('h3', {}, 'It may spend'), h('div', { id: 'connector-limits', class: 'stack' }, limits.map(l => l.el))] : null,
      othersSection(client, others),
      cost,
      h('p', { class: 'small muted' }, 'You will return to ', h('span', { class: 'mono', id: 'return-origin' }, new URL(request.redirect_uri).origin), '.'),
      h('p', { id: 'approve-waiting' }, `The button to allow ${client.client_name} appears here when the step at the top of this page is done. You can cancel at any time.`),
      appButtons(client, site, decide, cost)),
    out);
  confirmFirst(ready, 'An app you allow can act on your account, so this needs proof from the last 10 minutes that it is you.');
}

/** An app, or a site with prompt=login, needs a recent confirmation: ask for it before the decision (^approve-readiness). */
function confirmFirst(box, why) {
  const allow = $('#allow'); const waitingText = $('#approve-waiting');
  watchReadiness(box, {
    load: async () => { const confirmation = await api('/api/v1/session/confirmation'); return { ready: confirmation.status === 'confirmed', confirmation }; },
    draw: ({ ready, confirmation }, refresh) => {
      if (!ready) return stepsPanel('Before you can allow this', [['Confirm it is you', h('p', {}, why), confirmationStep(confirmation, { refresh, link: true })]]);
      const until = confirmedText(confirmation);
      return until ? notice('success', h('span', { id: 'readiness-done' }, `Ready to decide. ${until}`)) : null;
    },
    onReady: now => { allow.hidden = !now; waitingText.hidden = now; }
  }).refresh();
}

/** The allow and cancel buttons, each with what pressing it does. */
function choice(allow, allowHelp, cancel, cancelHelp) {
  return [h('div', { class: 'actions' }, allow, cancel), buttonHelp([[allow, allowHelp], [cancel, cancelHelp]])];
}

/** An app's allow and cancel; the note on what connecting costs and how to revoke it is part of Allow's help. */
function appButtons(client, site, decide, cost) {
  const allow = h('button', { type: 'button', id: 'allow', hidden: true, onclick: () => decide(true) }, `Allow ${client.client_name}`);
  const buttons = choice(allow, site
    ? `Gives ${client.client_name} the actions listed above${site.gateway ? '' : ` at ${site.site}`}${site.others?.length ? ' and at any site you ticked' : ''}, and sends you back to it. It keeps them for up to a year, refreshing its access in the background, unless you revoke it sooner.`
    : `Gives ${client.client_name} the permissions listed above, the way an API key would, and sends you back to it. It keeps them until you revoke it.`,
  h('button', { type: 'button', class: 'secondary', id: 'deny', onclick: () => decide(false) }, 'Cancel'),
  `Sends you back to ${client.client_name} without giving it access; it is told you refused. Cancel if you did not just ask this app to connect.`);
  describe(allow, cost);
  return buttons;
}

/** "Not this account?": put this browser on the account of a device the person already has, then ask again. */
function notThisAccount() {
  const button = h('button', { type: 'button', class: 'secondary', id: 'other-account', onclick: chooseAccount }, 'Not this account? Use your other device');
  return h('div', { class: 'actions' }, withHelp(button, 'If another phone or computer is signed in to the account you want, point one at the other\'s screen to put this browser on that account. You come back here.'));
}

/** The code for another device, before the consent page; also what a site gets with prompt=select_account. */
function chooseAccount() {
  const ask = () => consent().catch(error => replace(root, refused(error)));
  const box = h('div', { class: 'stack' });
  replace(root, h('div', { class: 'panel', id: 'choose-account' }, h('h2', {}, 'Use the account on your other device'), box,
    signedInAccounts().length > 1 ? signedInHere() : null,
    h('div', { class: 'actions' }, withHelp(h('button', { type: 'button', class: 'secondary', id: 'keep-account', onclick: ask }, 'Keep the account this browser has'), `Goes on as ${signedInLabel()}.`))));
  joinAccount(box, { onSignedIn: ask });
}

async function signInConsent(client, me, scopes) {
  const shared = [['Account id', h('span', { class: 'mono', id: 'shared-account' }, me.account)]];
  if (me.kind === 'device') shared.push(['Device', [h('span', { class: 'mono', id: 'shared-device' }, me.device_id), h('span', { class: 'muted small' }, ` (credential ${me.cid})`)]]);
  const claims = await claimPicker(client.name, scopes);
  const out = h('div', {});
  const decide = decider(out, claims.read, denied => noteAnswer(client.name, me.account, denied));
  const confirms = asksFor('login');
  const ready = h('div', { id: 'readiness-box', 'aria-live': 'polite' });
  replace(root, ready,
    h('div', { class: 'panel' },
      h('h2', { id: 'client-name' }, client.name, client.first_party ? [' ', badge('active', 'first party')] : null),
      client.description ? h('p', { id: 'client-description' }, client.description) : null,
      accountCard(`${client.name} will know you as this account.`, () => [switchAccount(), notThisAccount()]),
      request.sub ? null : suggestionNote(client, me.account, query.get('login_hint')),
      h('p', {}, `${client.name} wants to sign you in with your devicebasedauth.org account.`),
      h('h3', {}, 'It will receive'),
      dl(shared),
      h('ul', { class: 'small' }, scopes.map(s => h('li', {}, h('code', {}, s), ` — ${SCOPE_TEXT[s] || 'unknown scope (the request will be refused)'}`))),
      claims.el,
      authMode() === 'device' ? h('p', { class: 'small muted' }, 'Because you are using a device credential, the site learns which device you used.') : null,
      h('p', { class: 'small muted' }, 'You will return to ', h('span', { class: 'mono' }, new URL(request.redirect_uri).origin), '.'),
      confirms ? h('p', { id: 'approve-waiting' }, `The button to sign in to ${client.name} appears here when the step at the top of this page is done. You can cancel at any time.`) : null,
      choice(h('button', { type: 'button', id: 'allow', hidden: confirms, onclick: () => decide(true) }, `Sign in to ${client.name}`),
        `Sends you back to ${client.name} signed in, giving it your account id and only the optional details you chose above. What it receives cannot be taken back from here. The site pays for the sign-in, not you. If your account requires an approval for signing in, you are asked for it first.`,
        h('button', { type: 'button', class: 'secondary', id: 'deny', onclick: () => decide(false) }, 'Cancel'),
        `Sends you back to ${client.name} without signing in or sharing anything; it is told you declined. Cancel if you did not just try to sign in there.`)),
    out);
  if (confirms) confirmFirst(ready, `${client.name} asks for proof from the last 10 minutes that it is you. It is told when you confirmed.`);
}

async function consent() {
  // MCP apps: a registered dbamcp_ client, or a Client ID Metadata Document URL (audiences are bare domain names).
  if (request.client_id.startsWith(MCP_PREFIX) || request.client_id.startsWith('https://')) return appConsent();
  const [client, me] = await Promise.all([
    api(`/api/v1/audiences/${encodeURIComponent(request.client_id)}`, { auth: false }).catch(error => ({ error })),
    api('/api/v1/whoami')
  ]);
  if (client.error) { refusedBecause(`Unknown site “${request.client_id}”. It has to register as an audience before it can use Sign in with devicebasedauth.org.`, client.error); return; }
  const scopes = (request.scope || 'openid').split(' ').filter(Boolean);
  noteSiteRequest(client, scopes);
  if (!client.redirect_uris?.includes(request.redirect_uri)) { refusedBecause(`The return address ${request.redirect_uri} is not registered for ${client.name}. For your safety you will not be sent there.`); return; }
  await signInConsent(client, me, scopes);
}

/** Did the site ask to let the person pick another account (OpenID Connect's prompt=select_account)? */
const choosesAccount = () => asksFor('select_account');

/** The site asking, once its return address is known to be its own; null for an app, or one consent() refuses. */
async function askingSite() {
  if (request.client_id.startsWith(MCP_PREFIX) || request.client_id.startsWith('https://')) return null;
  const client = await api(`/api/v1/audiences/${encodeURIComponent(request.client_id)}`, { auth: false }).catch(() => null);
  return client?.redirect_uris?.includes(request.redirect_uri) ? client : null;
}

async function boot() {
  if (!request.client_id || !request.redirect_uri) { replace(root, notice('error', 'This page is opened by a site that signs you in with devicebasedauth.org; the link is missing its client_id or redirect_uri.')); return; }
  try { new URL(request.redirect_uri); } catch { replace(root, notice('error', 'The redirect_uri is not a URL.')); return; }
  const site = await askingSite();
  // A site that signs devices in needs no account here: the browser itself asks.
  if (site?.sign_in_subject === 'device') return deviceConsent(site, { request, root, follow });
  await initAuth({ site: site?.name });
  const { mode, other } = await holdTo(request.sub ?? null);
  if (mode) return choosesAccount() && !request.sub ? chooseAccount() : consent();
  const leave = request.sub && site ? goBack(site, request, follow) : null;
  replace(root, h('p', {}, request.client_id.startsWith(MCP_PREFIX) ? 'An app wants to use your devicebasedauth.org account.' : `${request.client_id} wants you to sign in with devicebasedauth.org.`), accountAsked(request, query.get('login_hint')), leave);
  await renderSignIn($('#authorize-sign-in'), { title: other ? `${request.client_id} asks for one account` : 'Sign in first', other, only: 'can sign in there from here', site: site?.name, hint: query.get('login_hint'), onSignedIn: () => { replace($('#authorize-sign-in')); consent().catch(error => replace(root, refused(error))); } });
}

boot().catch(error => replace(root, refused(error)));
