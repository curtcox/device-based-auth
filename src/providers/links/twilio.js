/**
 * Twilio links (task B19 C5, todo/p2pmfa_circle.md "C5 design"): Twilio has no workload identity
 * federation, so the link holds the owner's own auth token or API key secret, sealed by the
 * account's object. devicebasedauth.org makes the calls itself (POST /api/v1/links/:id/call): an
 * SMS, or a call that speaks a fixed message. Twilio bills its usage to the owner's account.
 */
import { assert } from '../../utils/errors.js';
import { vendorJson } from './http.js';

const E164 = /^\+[1-9][0-9]{6,14}$/;
const API = 'https://api.twilio.com/2010-04-01';
const escapeXml = s => s.replace(/[<>&'"]/g, c => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;', "'": '&apos;', '"': '&quot;' })[c]);
const plain = (value, max, what) => {
  const text = String(value ?? '').replace(/[\p{Cc}\p{Cf}]/gu, ' ').trim();
  assert(text && text.length <= max, 'invalid_input', `${what} is required, at most ${max} characters`);
  return text;
};
const auth = (link, token) => `Basic ${btoa(`${link.target.api_key_sid ?? link.target.account_sid}:${token.access_token}`)}`;
const form = fields => new URLSearchParams(fields).toString();

export default {
  provider: 'twilio', alg: null, kinds: ['messaging'], flag: 'twilio_links', secret: true,
  operations: { sms: { kind: 'messaging', internal: true }, call: { kind: 'messaging', internal: true } },
  probePolicy: { weekly: false },

  cleanTarget(body) {
    const t = body.target ?? {};
    assert(/^AC[0-9a-f]{32}$/.test(String(t.account_sid ?? '')), 'invalid_link', 'target.account_sid must be a Twilio account SID (AC followed by 32 hex digits)');
    assert(E164.test(String(t.from ?? '')), 'invalid_link', 'target.from must be your Twilio number in E.164 form, such as +15551234567');
    assert(t.api_key_sid === undefined || /^SK[0-9a-f]{32}$/.test(String(t.api_key_sid)), 'invalid_link', 'target.api_key_sid, if given, must be a Twilio API key SID (SK…)');
    return { account_sid: t.account_sid, from: t.from, ...(t.api_key_sid ? { api_key_sid: t.api_key_sid } : {}) };
  },

  /** The secret: the auth token, or the API key's secret when api_key_sid is set. */
  cleanSecret(secret) {
    assert(typeof secret === 'string' && /^[A-Za-z0-9]{32,64}$/.test(secret), 'invalid_link', 'secret must be your Twilio auth token or API key secret (32–64 letters and digits)');
    return secret;
  },

  audience() { return null; },

  async verifyCall(token, link, { fetcher }) {
    // Not the account itself: a Standard API key, which the setup recommends, may not read /Accounts/{sid}.
    await vendorJson(fetcher, `${API}/Accounts/${link.target.account_sid}/IncomingPhoneNumbers.json?PageSize=1`, { headers: { Authorization: auth(link, token) } });
  },

  /** Check an operation's input before anything is charged. */
  cleanInput(operation, input = {}) {
    assert(E164.test(String(input.to ?? '')), 'invalid_input', 'to must be a phone number in E.164 form, such as +15551234567');
    return operation === 'sms' ? { to: input.to, body: plain(input.body, 320, 'body') } : { to: input.to, say: plain(input.say, 500, 'say') };
  },

  async call(token, link, operation, input, { fetcher }) {
    const path = operation === 'sms' ? 'Messages' : 'Calls';
    const fields = operation === 'sms' ? { To: input.to, From: link.target.from, Body: input.body }
      : { To: input.to, From: link.target.from, Twiml: `<Response><Say>${escapeXml(input.say)}</Say></Response>` };
    const answer = await vendorJson(fetcher, `${API}/Accounts/${link.target.account_sid}/${path}.json`, { method: 'POST', headers: { Authorization: auth(link, token), 'Content-Type': 'application/x-www-form-urlencoded' }, body: form(fields) });
    return { json: { sid: typeof answer.sid === 'string' ? answer.sid.slice(0, 64) : null, status: typeof answer.status === 'string' ? answer.status.slice(0, 32) : null } };
  },

  setupSnippets(link) {
    return { dashboard: [`In the Twilio Console, copy account SID ${link.target?.account_sid ?? 'AC…'} and its auth token, or better, create a Standard API key and give its SID as target.api_key_sid and its secret as the link's secret.`,
      `Messages and calls go from ${link.target?.from ?? 'your Twilio number'}; Twilio bills them to your Twilio account.`] };
  }
};
