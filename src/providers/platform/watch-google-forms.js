/**
 * Google Forms response watches for VX4(a) event routes (task B16 GO4, B17 VX4;
 * todo/google_integration.md §8.1): the first Pub/Sub source. A Forms watch publishes to a topic in
 * the operator's Google Cloud project (GOOGLE_PUBSUB_TOPIC, D35), whose push subscription calls
 * `POST /api/v1/google/push` with a Google-signed token (`pubsub-push.js`). Behind the flag
 * `google_pubsub_sources`.
 *
 * - The watch id is chosen by DBA and names the installation (`g<Google sub>-<random>`), so a push
 *   finds its ProviderDO without an index; the push's signed token, not the id, is what proves it
 *   came from Google.
 * - A watch lives seven days; the alarm renews it (`watches/<id>:renew`) at two-thirds of that.
 * - A push carries no response: the route is marked for catch-up and the alarm lists responses
 *   submitted since its cursor (`timestamp >=`, deduplicated by response and submission time, so
 *   two responses in the same instant are never skipped).
 */
import { assert } from '../../utils/errors.js';
import { googleCall } from './watch-google.js';
import { DAY } from '../../utils/time.js';

const FORMS = 'https://forms.googleapis.com/v1/forms';
export const FORM_RE = /^form:([A-Za-z0-9_-]{1,200})$/;
/** A Forms watch id DBA chose: the owner's Google sub, then random letters and digits. */
export const FORM_WATCH_RE = /^g([0-9]{1,40})-[a-z0-9]{12}$/;
const MAX_CHANGES = 25;
const MAX_PAGES = 3;

const cut = (v, len = 200) => typeof v === 'string' ? v.slice(0, len) : undefined;
const watchesPath = form => `${FORMS}/${encodeURIComponent(form)}/watches`;

/** The operator topic Forms publishes to; 503 until the operator Google project exists (D35). */
export function pubsubTopic(env) {
  const topic = String(env.GOOGLE_PUBSUB_TOPIC || '');
  assert(/^projects\/[a-z][a-z0-9-]{4,28}[a-z0-9]\/topics\/[A-Za-z][A-Za-z0-9._~%+-]{2,254}$/.test(topic) && env.GOOGLE_PUBSUB_PUSH_ACCOUNT, 'provider_not_configured', 'Pub/Sub sources need the operator topic (GOOGLE_PUBSUB_TOPIC) and push account (GOOGLE_PUBSUB_PUSH_ACCOUNT)', 503);
  return topic;
}

function randomTail() {
  const abc = 'abcdefghijklmnopqrstuvwxyz0123456789';
  return [...crypto.getRandomValues(new Uint8Array(12))].map(b => abc[b % 36]).join('');
}

const expiry = (w, now) => Date.parse(w?.expireTime) || now + 7 * DAY;

/** One submitted response → an event; only its id, times, respondent and answer count, never answers. */
function responseEvent(watch, r) {
  const submitted = cut(r.lastSubmittedTime, 40);
  return {
    delivery_id: `goog-form-${watch.source.id}-${cut(r.responseId, 100)}-${submitted || ''}`.slice(0, 300), vendor_event: 'response',
    data: {
      provider: 'google', event: 'response', resource: cut(watch.source.resource), form_id: cut(watch.source.id),
      item: {
        id: cut(r.responseId), ...(submitted ? { submitted_at: submitted } : {}), ...(r.createTime ? { created_at: cut(r.createTime, 40) } : {}),
        ...(r.respondentEmail ? { respondent: cut(r.respondentEmail, 120) } : {}),
        answers: r.answers && typeof r.answers === 'object' ? Object.keys(r.answers).length : 0
      }
    }
  };
}

export default {
  parseSource(resource) {
    const id = FORM_RE.exec(resource)[1];
    return { resource, kind: 'form', id, action: 'google:forms:read', resources: [resource], lifetime_ms: 7 * DAY };
  },

  /** From now: a new route reports responses submitted after it was made. */
  initialCursor(now = Date.now()) { return { since: new Date(now).toISOString() }; },

  async create(env, token, { source, installId, now }) {
    const topicName = pubsubTopic(env);
    assert(/^[0-9]{1,40}$/.test(String(installId)), 'invalid_route', 'Forms routes need a Google account with a numeric id', 400);
    const watchId = `g${installId}-${randomTail()}`;
    const w = await googleCall(env, token, `${watchesPath(source.id)}?watchId=${watchId}`, { watch: { target: { topic: { topicName } }, eventType: 'RESPONSES' } });
    return { id: watchId, pubsub: true, expires_at: expiry(w, now), rotated: false };
  },

  async renew(env, token, watch, { now }) {
    const w = await googleCall(env, token, `${watchesPath(watch.source.id)}/${watch.id}:renew`, {});
    return { id: watch.id, pubsub: true, expires_at: expiry(w, now), rotated: false };
  },

  async remove(env, token, watch) {
    try { await googleCall(env, token, `${watchesPath(watch.source.id)}/${watch.id}`, undefined, 'DELETE'); }
    catch (err) { if (err.code !== 'google_watch_gone') throw err; }
  },

  /**
   * Responses submitted at or after the cursor: at most 25 over three pages (`more` keeps the page
   * token). The cursor moves to the latest submission time once a listing is complete.
   */
  async changes(env, token, watch) {
    const c = watch.cursor?.since ? watch.cursor : this.initialCursor();
    const items = [];
    let latest = c.latest && c.latest > c.since ? c.latest : c.since;
    let page = c.page_token || null;
    for (let n = 0; n < MAX_PAGES; n++) {
      const filter = encodeURIComponent(`timestamp >= ${c.since}`);
      const data = await googleCall(env, token, `${FORMS}/${encodeURIComponent(watch.source.id)}/responses?pageSize=50&filter=${filter}${page ? `&pageToken=${encodeURIComponent(page)}` : ''}`);
      for (const r of Array.isArray(data.responses) ? data.responses : []) {
        if (typeof r?.responseId !== 'string') continue;
        items.push(responseEvent(watch, r));
        if (typeof r.lastSubmittedTime === 'string' && r.lastSubmittedTime > latest) latest = r.lastSubmittedTime.slice(0, 40);
      }
      page = typeof data.nextPageToken === 'string' ? data.nextPageToken.slice(0, 2048) : null;
      if (!page) return { items, cursor: { since: latest } };
      if (items.length >= MAX_CHANGES) break;
    }
    return { items, cursor: { since: c.since, page_token: page, latest }, more: true };
  }
};
