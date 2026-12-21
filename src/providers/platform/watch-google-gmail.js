/**
 * Gmail mailbox watches on workspace links for VX4(a) event routes (task B16 GO4 GO2, B17 VX4;
 * todo/google_integration.md §7.3, §8.1): `mailbox:<email>` in one of a workspace link's domains,
 * watched with a delegated token (`delegated-token`, never handed out) for the scope the link holds
 * (`gmail.metadata`, else `gmail.readonly`). This is the only route to Gmail watching (D33): the
 * operator client never holds a Gmail read scope.
 *
 * - Gmail publishes to a topic in the link's own project (`target.gmail_topic`), whose push
 *   subscription calls `POST /api/v1/google/push/<link id>` with a token Google signs for the
 *   link's service account (`pubsub-push.js`). Routes live in the link's own ProviderDO
 *   (`google:link:<link id>`), whose `install` row names that account.
 * - A push says only that the mailbox changed (`{ emailAddress, historyId }`): the route is marked
 *   for catch-up and the alarm lists INBOX messages added since its history id (`history.list`),
 *   reading each one's From, Subject and Date (`format=metadata`, no body). A history id Gmail no
 *   longer keeps (404) starts again from now with one `resync` event.
 * - Gmail keeps a watch seven days and drops notifications beyond one per second per user, so the
 *   watch is renewed daily (its stated expiry is cut to 36 hours) and every renewal catches up.
 */
import { assert } from '../../utils/errors.js';
import { googleCall } from './watch-google.js';
import { DAY, HOUR } from '../../utils/time.js';

const GMAIL = 'https://gmail.googleapis.com/gmail/v1/users';
const RENEW_WINDOW_MS = 36 * HOUR;
const MAX_CHANGES = 25;
const MAX_PAGES = 3;
const METADATA = 'https://www.googleapis.com/auth/gmail.metadata';
const READONLY = 'https://www.googleapis.com/auth/gmail.readonly';
/** The ProviderDO instance that holds a workspace link's routes. */
export const LINK_INSTANCE = 'link';
export const LINK_ID_RE = /^lnk_[0-9A-Z]{8,40}$/;
export const GMAIL_EVENTS = Object.freeze(['gmail.message.added']);
const MAILBOX_RE = /^mailbox:([^@\s:/?#]{1,64}@[A-Za-z0-9.-]{4,253})$/;

const cut = (v, len = 200) => typeof v === 'string' ? v.slice(0, len) : undefined;
const list = v => Array.isArray(v) ? v : [];
const userPath = source => `${GMAIL}/${encodeURIComponent(source.id)}`;

/** `mailbox:<email>` → the source, or null when it is not a mailbox. */
export function parseMailboxSource(resource) {
  const m = MAILBOX_RE.exec(resource);
  if (!m) return null;
  const email = m[1].toLowerCase();
  return { resource: `mailbox:${email}`, kind: 'mailbox', id: email, action: 'google:gmail:read', resources: [`mailbox:${email}`], lifetime_ms: 7 * DAY };
}

/** The Gmail scope a workspace link's routes use: metadata when it holds it, else readonly. */
export function gmailScope(link) {
  const held = link.target?.delegated_scopes ?? [];
  const scope = [METADATA, READONLY].find(s => held.includes(s));
  assert(scope, 'scope_not_delegated', 'This workspace link holds no Gmail scope (gmail.metadata or gmail.readonly)', 403);
  return scope;
}

/** The topic in the link's project that Gmail publishes to. */
export function linkTopic(link) {
  const { project_id: project, gmail_topic: topic } = link.target ?? {};
  assert(project && topic, 'link_topic_missing', 'This workspace link names no Gmail topic: create one with target.project_id and target.gmail_topic', 409);
  return `projects/${project}/topics/${topic}`;
}

/** A renewal a day ahead, which also catches up (`catch_up`). The id names the mailbox. */
const opened = (res, source, now) => ({
  id: `gmail-${source.id}`.slice(0, 300), pubsub: true, catch_up: true,
  expires_at: Math.min(Number(res.expiration) || now + 7 * DAY, now + RENEW_WINDOW_MS)
});

function headersOf(message) {
  const out = {};
  for (const h of list(message?.payload?.headers)) {
    const name = String(h?.name || '').toLowerCase();
    if (['from', 'subject', 'date'].includes(name) && !out[name]) out[name] = cut(h.value, 200);
  }
  return out;
}

async function messageItem(env, token, watch, m) {
  const mailbox = watch.source.id;
  const item = { id: cut(m.id, 100), ...(m.threadId ? { thread_id: cut(m.threadId, 100) } : {}) };
  try {
    const full = await googleCall(env, token, `${userPath(watch.source)}/messages/${encodeURIComponent(m.id)}?format=metadata&metadataHeaders=From&metadataHeaders=Subject&metadataHeaders=Date&fields=id,threadId,labelIds,internalDate,payload/headers`);
    Object.assign(item, headersOf(full), { label_ids: list(full.labelIds).slice(0, 10).map(l => cut(String(l), 60)) });
    if (Number(full.internalDate)) item.received_at = new Date(Number(full.internalDate)).toISOString();
  } catch (err) {
    item.item_unavailable = String(err.code || 'error').slice(0, 64);
  }
  return { delivery_id: `gmail-${mailbox}-${item.id}`.slice(0, 300), vendor_event: 'gmail.message.added', data: { provider: 'google', event: 'gmail.message.added', mailbox, item } };
}

export default {
  async create(env, token, { source, now }) {
    assert(source.topic, 'link_topic_missing', 'This route names no Gmail topic', 409);
    const res = await googleCall(env, token, `${userPath(source)}/watch`, { topicName: source.topic, labelIds: ['INBOX'], labelFilterBehavior: 'INCLUDE' });
    return opened(res, source, now);
  },

  /** Watching again extends the watch; Gmail keeps one per mailbox and topic. */
  async renew(env, token, watch, args) { return this.create(env, token, { source: watch.source, now: args.now }); },

  /** Stops every watch on the mailbox: the caller keeps it while another route still needs it. */
  async remove(env, token, watch) {
    try { await googleCall(env, token, `${userPath(watch.source)}/stop`, {}); }
    catch (err) { if (err.code !== 'google_watch_gone') throw err; }
  },

  async initialCursor(env, token, source) {
    const profile = await googleCall(env, token, `${userPath(source)}/profile`);
    assert(typeof profile.historyId === 'string', 'google_502', 'Gmail returned no history id', 502);
    return { history_id: profile.historyId.slice(0, 40) };
  },

  /** INBOX messages added since the history id: at most 25 over three pages (`more` keeps the page token). */
  async changes(env, token, watch) {
    const c = watch.cursor;
    if (!c?.history_id) return { items: [], cursor: await this.initialCursor(env, token, watch.source) };
    const added = [];
    let page = c.page_token || null;
    let latest = null;
    try {
      for (let n = 0; n < MAX_PAGES; n++) {
        const data = await googleCall(env, token, `${userPath(watch.source)}/history?startHistoryId=${encodeURIComponent(c.history_id)}&historyTypes=messageAdded&labelId=INBOX&maxResults=${MAX_CHANGES}${page ? `&pageToken=${encodeURIComponent(page)}` : ''}`);
        const messages = list(data.history).flatMap(h => list(h?.messagesAdded)).map(a => a?.message).filter(m => typeof m?.id === 'string');
        for (const message of messages) if (!added.some(m => m.id === message.id)) added.push(message);
        if (typeof data.historyId === 'string') latest = data.historyId.slice(0, 40);
        page = typeof data.nextPageToken === 'string' ? data.nextPageToken.slice(0, 2048) : null;
        if (!page || added.length >= MAX_CHANGES) break;
      }
    } catch (err) {
      if (err.code !== 'google_watch_gone') throw err;
      const cursor = await this.initialCursor(env, token, watch.source);
      return { items: [{ delivery_id: `gmail-${watch.source.id}-resync-${cursor.history_id}`.slice(0, 300), vendor_event: 'gmail.message.added', data: { provider: 'google', event: 'resync', mailbox: watch.source.id } }], cursor };
    }
    const items = [];
    for (const m of added) items.push(await messageItem(env, token, watch, m));
    if (page) return { items, cursor: { history_id: c.history_id, page_token: page }, more: true };
    return { items, cursor: { history_id: latest || c.history_id } };
  }
};
