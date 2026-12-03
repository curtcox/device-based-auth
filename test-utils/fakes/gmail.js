/**
 * In-process fake of the Gmail API calls a mailbox watch makes (STATUS B16 GO4): users.watch,
 * users.stop, users.getProfile, users.history.list (INBOX messageAdded) and messages.get
 * (`format=metadata`). It answers only delegated tokens from the STS fake
 * (`google-delegated-token-N-<user>`) for the mailbox they act as.
 */
const HOST = 'gmail.googleapis.com';
const DAY = 86_400_000;

export function createFakeGmail({ now = () => Date.now() } = {}) {
  const boxes = new Map();
  const requests = [];
  const box = email => {
    if (!boxes.has(email)) boxes.set(email, { history: 1000, entries: [], messages: new Map(), watch: null, stops: 0, floor: 0 });
    return boxes.get(email);
  };
  const json = (data, status = 200) => new Response(JSON.stringify(data), { status, headers: { 'Content-Type': 'application/json' } });
  const notFound = () => json({ error: { code: 404, message: 'Requested entity was not found.', status: 'NOT_FOUND' } }, 404);

  /** A new INBOX message (or with `labels`, elsewhere); returns its id. */
  function addMessage(email, { id, from = 'Bob <bob@example.com>', subject = 'Hello', labels = ['INBOX', 'UNREAD'] } = {}) {
    const b = box(email);
    b.history += 1;
    const mid = id || `m${b.history}`;
    b.messages.set(mid, { id: mid, threadId: `t-${mid}`, labelIds: labels, internalDate: String(now()), headers: [{ name: 'From', value: from }, { name: 'Subject', value: subject }, { name: 'Date', value: new Date(now()).toUTCString() }, { name: 'To', value: email }] });
    b.entries.push({ id: String(b.history), labels, message: { id: mid, threadId: `t-${mid}` } });
    return mid;
  }

  /** The Pub/Sub push body Gmail's notification turns into. */
  function push(email, messageId) {
    const data = btoa(JSON.stringify({ emailAddress: email, historyId: box(email).history }));
    return { message: { data, messageId, publishTime: new Date(now()).toISOString() }, subscription: 'projects/my-project/subscriptions/dba-gmail-dba' };
  }

  async function fetcher(url, init = {}) {
    const u = new URL(String(url));
    if (u.hostname !== HOST) return null;
    const method = init.method || 'GET';
    const auth = (init.headers?.Authorization || init.headers?.authorization || '').replace(/^Bearer /, '');
    requests.push({ method, path: u.pathname, search: u.search, body: init.body, auth });
    const m = /^\/gmail\/v1\/users\/([^/]+)\/(.+)$/.exec(u.pathname);
    if (!m) return notFound();
    const email = decodeURIComponent(m[1]);
    const acting = /^google-delegated-token-\d+-(.+)$/.exec(auth)?.[1];
    if (acting !== email) return json({ error: { code: 401, message: 'Invalid Credentials', status: 'UNAUTHENTICATED' } }, 401);
    const b = box(email);
    const rest = m[2];
    if (rest === 'watch' && method === 'POST') {
      b.watch = { ...JSON.parse(init.body || '{}'), at: now() };
      return json({ historyId: String(b.history), expiration: String(now() + 7 * DAY) });
    }
    if (rest === 'stop' && method === 'POST') { b.watch = null; b.stops += 1; return new Response(null, { status: 204 }); }
    if (rest === 'profile') return json({ emailAddress: email, messagesTotal: b.messages.size, historyId: String(b.history) });
    if (rest === 'history') {
      const start = Number(u.searchParams.get('startHistoryId'));
      if (start < b.floor) return notFound();
      const label = u.searchParams.get('labelId');
      const max = Number(u.searchParams.get('maxResults') || 100);
      const offset = Number(u.searchParams.get('pageToken') || 0);
      const all = b.entries.filter(e => Number(e.id) > start && (!label || e.labels.includes(label)));
      const page = all.slice(offset, offset + max);
      return json({
        ...(page.length ? { history: page.map(e => ({ id: e.id, messages: [e.message], messagesAdded: [{ message: { ...e.message, labelIds: e.labels } }] })) } : {}),
        historyId: String(b.history), ...(offset + max < all.length ? { nextPageToken: String(offset + max) } : {})
      });
    }
    const msg = /^messages\/([^/]+)$/.exec(rest);
    if (msg) {
      const found = b.messages.get(decodeURIComponent(msg[1]));
      if (!found) return notFound();
      const wanted = u.searchParams.getAll('metadataHeaders').map(h => h.toLowerCase());
      return json({ id: found.id, threadId: found.threadId, labelIds: found.labelIds, internalDate: found.internalDate, payload: { headers: found.headers.filter(h => wanted.includes(h.name.toLowerCase())) } });
    }
    return notFound();
  }

  return {
    fetcher, requests, boxes, box, addMessage, push,
    /** Gmail no longer keeps history before now (history.list answers 404 for older ids). */
    forgetHistory(email) { box(email).floor = box(email).history; }
  };
}
