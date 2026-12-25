/**
 * One embedder's session with the frame (spec/frame.md §3–§8): the messages on its MessagePort,
 * the credential it may use, consent through a top-level popup, and signed requests. Everything
 * the browser provides (the port, the SDK slot, the panel, popups) is passed in, so the protocol
 * is tested without a browser.
 */
import { LIMITS, REQUEST_ID, frameError, messageSize, checkConnect, covers, checkRequest, filterResponseHeaders } from './policy.js';
import { appManifest } from '../app-manifest.js';
import { confirmProposalProblem } from '../../verify/src/confirm-proposal.js';
import { GATE_REQUEST, STATUS_INTERVAL_S, bodyDigest, newRecord, recordLive, sameRequest, withIdempotencyKey, missingText, viewExpiresAt } from './durable.js';

const FORGET_PATH = 'forget.html';
const REVOKED_CHECK_MS = 5000;

/**
 * Send a body to the embedder as chunks of at most `size` bytes, reading the next piece from the
 * network only after `post` has finished with the last one: the frame never holds more than one
 * chunk per stream, so a slow embedder slows the network read instead of filling memory (§5.3).
 */
export async function pump(reader, post, size = LIMITS.chunk) {
  for (;;) {
    const { done, value } = await reader.read();
    if (done) return;
    for (let offset = 0; offset < value.byteLength; offset += size) await post(value.slice(offset, offset + size));
  }
}

/** Read a whole body, failing past `limit` bytes. Returns a Uint8Array or null when too large. */
export async function readLimited(reader, limit = LIMITS.responseBody) {
  const parts = []; let length = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    length += value.byteLength;
    if (length > limit) { await reader.cancel().catch(() => {}); return null; }
    parts.push(value);
  }
  const out = new Uint8Array(length); let at = 0;
  for (const part of parts) { out.set(part, at); at += part.byteLength; }
  return out;
}

// Lets the port deliver what was posted before the next chunk is read (see pump).
const yieldTask = () => new Promise(resolve => setTimeout(resolve, 0));

export class FrameSession {
  /**
   * @param {object} options
   * @param {{ postMessage: Function, close?: Function }} options.port
   * @param {{ origin: string, development: boolean, shared: boolean }} options.embedder
   * @param {(slot: string) => object} options.slot FrameDBA for this embedder ('' main, 'next' a pending enrollment)
   * @param {object} options.panel { show(reason, view) → height, hide() }
   * @param {(url: string, name: string) => object|null} options.openPopup window.open, called from a click
   * @param {(handler: Function) => Function} options.listen window 'message' listener; returns an unlisten
   * @param {string} options.release e.g. "1.0"
   * @param {'persistent'|'session'} options.storage
   * @param {string} options.selfOrigin the frame's own origin
   * @param {string} options.label  device label (embedder origin and browser)
   */
  constructor({ port, embedder, slot, panel, openPopup, listen, release, storage, selfOrigin, selfAudience = 'devicebasedauth.org', label, base }) {
    Object.assign(this, { port, embedder, slot, panel, openPopup, listen, release, storage, selfOrigin, selfAudience, label, base: base || `${selfOrigin}/frame/v1/` });
    this.dba = slot('');
    this.state = 'none';
    this.open = new Map();
    this.busy = null;
    this.closed = false;
  }

  /** Load a stored credential for this embedder. */
  async start() {
    if (await this.dba.ready().catch(() => false)) { this.state = 'active'; this.dba.autoRenew?.(); }
  }

  post(message, transfer = []) { if (!this.closed) this.port.postMessage(message, transfer); }
  error(code, id) { this.post(frameError(code, id)); }

  statusMessage() {
    const p = this.state === 'active' || this.state === 'gate_pending' ? this.dba.payload : null;
    return { type: 'status', state: this.state, audiences: p?.aud ?? [], grants: p?.grants ?? [], expires_at: p?.exp ?? null, shared_origin: this.embedder.shared };
  }

  show(reason, view) { this.shown = reason; this.height = this.panel.show(reason, view); this.post({ type: 'show', reason, height: this.height }); }
  hide() { this.shown = null; this.panel.hide(); this.post({ type: 'hide' }); }
  /** The panel's content changed height (the embedder made the iframe wider or narrower). */
  resized(height) { if (this.shown && height !== this.height) { this.height = height; this.post({ type: 'show', reason: this.shown, height }); } }

  /** Handle one message from the port. */
  async handle(data) {
    if (this.closed) return;
    const id = typeof data?.id === 'string' && REQUEST_ID.test(data.id) ? data.id : undefined;
    if (messageSize(data) > LIMITS.message) return this.error('limit_exceeded', id);
    if (!data || typeof data !== 'object' || typeof data.type !== 'string') return this.error('unknown_type');
    switch (data.type) {
      case 'hello': return this.post({ type: 'ready', v: 1, release: this.release, embedder: this.embedder.origin, storage: this.storage });
      case 'status': return this.post(this.statusMessage());
      case 'connect': return this.connect(data);
      case 'request': return this.request(data);
      case 'abort': return this.open.get(data.id)?.abort(true);
      case 'gate_status': return this.gateStatus(data, id);
      case 'resume': return this.resume(data, id);
      case 'cancel_gate': return this.cancelGate(data, id);
      case 'disconnect': return this.disconnect();
      case 'forget': return this.forget();
      default: return this.error('unknown_type');
    }
  }

  /** The port closed or the page is going away: abort everything, tell nobody (§3, §5.4). */
  close() {
    for (const entry of this.open.values()) entry.abort(false);
    this.closed = true;
    clearTimeout(this.dba.renewTimer);
    this.cancelPending?.();
  }

  disconnect() {
    for (const entry of this.open.values()) entry.abort(true);
    this.cancelPending?.('consent_declined');
    clearTimeout(this.dba.renewTimer);
    this.dba.state = null;
    this.state = 'none';
    this.post(this.statusMessage());
  }

  // --- connect (§6, §8) ---------------------------------------------------------------------

  async connect(data) {
    let manifest;
    if (data.manifest !== undefined) {
      if (data.grants !== undefined) return this.error('invalid_manifest');
      try { manifest = appManifest(data.manifest, this.embedder.origin); } catch { return this.error('invalid_manifest'); }
    }
    const requested = manifest ? manifest.manifest.grants.map(g => ({ audience: g.aud, actions: g.actions, ...(g.resources ? { resources: g.resources } : {}), limits: { spend_usd_per_month: g.budget_usd_per_month } })) : data.grants;
    const wanted = checkConnect(requested, { selfAudience: this.selfAudience });
    if (wanted.code) return this.error(wanted.code);
    if (manifest) Object.assign(wanted, { manifest: manifest.manifest, app: manifest.app });
    if (data.confirm !== undefined) {
      if (confirmProposalProblem(data.confirm)) return this.error('invalid_confirm');
      wanted.confirm = data.confirm;
    }
    if (this.busy) return this.error('limit_exceeded');
    if (this.state === 'none' || this.state === 'revoked') { if (await this.dba.ready().catch(() => false)) this.state = 'active'; }
    if (this.state === 'active' || this.state === 'gate_pending') {
      let reuse;
      this.busy = this.reusable(wanted);
      try { reuse = await this.busy; } finally { this.busy = null; }
      if (this.closed) return;
      if (this.state === 'none') return this.error('not_connected'); // disconnected meanwhile
      if (reuse) return this.connected();
    }
    const before = this.state;
    this.state = 'pending';
    this.post(this.statusMessage());
    this.busy = this.enroll(wanted, typeof data.label === 'string' ? data.label.slice(0, 60) : '')
      .then(() => this.connected(), code => {
        // The credential held before (if any) still works; a declined wider request changes nothing.
        this.state = this.dba.credential && this.dba.expiresIn() > 0 ? 'active' : before === 'revoked' ? 'revoked' : 'none';
        this.hide(); this.error(code); this.post(this.statusMessage());
      })
      .finally(() => { this.busy = null; });
    return this.busy;
  }

  /**
   * Whether the stored credential covers `wanted` and DBA has not revoked it (§6.2). One that DBA
   * says is revoked is deleted, so the person is asked again instead of being handed a credential
   * every site refuses. Another tab may have replaced it, which also revokes the old one: look in
   * storage before deleting.
   */
  async reusable(wanted) {
    for (let look = 0; look < 2; look++) {
      const { cid, jti } = this.dba.payload ?? {};
      if (!cid || !covers(this.dba.payload, wanted)) return false;
      if (!(await this.revokedAtDba())) return true;
      if (this.closed || this.state === 'none') return false;
      const stored = await this.dba.ready().catch(() => false);
      if (stored && (this.dba.payload.cid !== cid || this.dba.payload.jti !== jti)) continue;
      await this.dba.forget().catch(() => {});
      this.state = 'revoked';
      return false;
    }
    return false;
  }

  /**
   * DBA's own answer, not a site's: a site may refuse for other reasons, or wrongly. Free. Only a
   * plain "revoked" counts; offline, slow or any other answer leaves the credential in use.
   */
  async revokedAtDba() {
    let timer;
    const late = new Promise(resolve => { timer = setTimeout(resolve, REVOKED_CHECK_MS, false); });
    const asked = this.dba.api('/api/v1/dpop-nonce', { method: 'POST', auth: true, confirm: false })
      .then(() => false, error => error?.status === 401 && error.code === 'revoked');
    try { return await Promise.race([asked, late]); } finally { clearTimeout(timer); }
  }

  connected() {
    const p = this.dba.payload;
    this.state = 'active';
    this.post({ type: 'connected', audiences: p.aud, grants: p.grants, expires_at: p.exp });
    this.post(this.statusMessage());
  }

  /**
   * A new enrollment in a separate slot, so the current credential keeps working until the person
   * approves; then the old one is revoked and the new one takes its place (§6.2). Rejects with an
   * error code.
   */
  async enroll(wanted, appLabel) {
    const next = this.slot('next');
    await next.forget().catch(() => {});
    let cancel;
    const cancelled = new Promise((_, reject) => { cancel = code => reject(code || 'consent_declined'); });
    this.cancelPending = code => cancel(code);
    let popup = null;
    const view = { origin: this.embedder.origin, label: wanted.manifest?.name || appLabel, purpose: wanted.manifest?.purpose, shared: this.embedder.shared, storage: this.storage, grants: wanted.grants, aud: wanted.aud };
    const enrolled = next.enroll({ aud: wanted.aud, grants: wanted.grants, ...(wanted.manifest ? { manifest: wanted.manifest } : {}), ...(wanted.confirm ? { confirm: wanted.confirm } : {}), device: { name: this.label, kind: 'browser' } }, {
      popup: false,
      onApprovalUrl: url => {
        const review = () => {
          // Called from the click on the panel's own button, so the browser allows the popup.
          popup = this.openPopup(url, 'devicebasedauth-approve');
          if (popup) this.show('approve', { ...view, review, cancel: () => cancel('consent_declined') });
        };
        this.show('consent', { ...view, review, cancel: () => cancel('consent_declined') });
      }
    }).catch(error => { throw error?.code === 'denied' ? 'consent_declined' : error?.code === 'expired' ? 'enrollment_expired' : error?.code === 'storage_unavailable' ? 'storage_unavailable' : 'network_error'; });
    try {
      await Promise.race([enrolled, cancelled]);
    } catch (code) {
      try { popup?.close(); } catch { /* already closed */ }
      // An approval that lands after the person cancelled is revoked, not left working unseen.
      enrolled.then(() => next.revoke(), () => next.forget()).catch(() => {});
      throw code;
    } finally { this.cancelPending = null; }
    if (this.dba.credential) await this.dba.revoke().catch(() => this.dba.forget());
    this.dba.state = next.state;
    await this.dba.save();
    next.state = null;
    await next.forget().catch(() => {});
    this.hide();
    this.dba.autoRenew?.();
  }

  // --- forget (§8) --------------------------------------------------------------------------

  async forget() {
    if (this.busy) return this.error('limit_exceeded');
    const nonce = crypto.randomUUID();
    let popup = null;
    this.busy = new Promise((resolve, reject) => {
      const unlisten = this.listen(event => {
        if (event.origin !== this.selfOrigin || !popup || event.source !== popup || event.data?.source !== 'devicebasedauth-frame' || event.data.nonce !== nonce) return;
        unlisten(); this.cancelPending = null;
        if (event.data.confirmed === true) resolve(); else reject('consent_declined');
      });
      this.cancelPending = code => { unlisten(); reject(code || 'consent_declined'); };
      const review = () => {
        popup = this.openPopup(`${this.base}${FORGET_PATH}#${encodeURIComponent(JSON.stringify({ nonce, origin: this.embedder.origin }))}`, 'devicebasedauth-forget');
      };
      this.show('confirm_forget', { origin: this.embedder.origin, shared: this.embedder.shared, review, cancel: () => this.cancelPending?.('consent_declined') });
    }).then(async () => {
      for (const entry of this.open.values()) entry.abort(true);
      if (!this.dba.state) await this.dba.ready().catch(() => false);
      // Revoking needs the network; the key is deleted even when that fails.
      if (this.dba.credential) await this.dba.revoke().catch(() => this.dba.forget());
      else await this.dba.forget();
      this.state = 'revoked';
      this.hide();
      this.post(this.statusMessage());
    }, code => { this.hide(); this.error(code); })
      .finally(() => { this.busy = null; try { popup?.close(); } catch { /* closed */ } });
    return this.busy;
  }

  // --- requests (§5) ------------------------------------------------------------------------

  async request(data) {
    const id = data.id;
    if (typeof id !== 'string' || !REQUEST_ID.test(id) || this.open.has(id)) return this.error('limit_exceeded', typeof id === 'string' && REQUEST_ID.test(id) ? id : undefined);
    const streaming = data.stream === true;
    if (this.open.size >= LIMITS.openRequests || (streaming && [...this.open.values()].filter(e => e.streaming).length >= LIMITS.openStreams)) return this.error('limit_exceeded', id);
    if (this.state === 'revoked') return this.error('revoked', id);
    if (this.state !== 'active' && this.state !== 'gate_pending') return this.error('not_connected', id);
    const checked = checkRequest(data, { payload: this.dba.payload, development: this.embedder.development, selfOrigin: this.selfOrigin, selfAudience: this.selfAudience });
    if (checked.code) return this.error(checked.code, id);
    if (data.durable === true && this.gateRecords().length >= LIMITS.gateRequests) return this.error('limit_exceeded', id);
    return this.send(id, checked, { streaming, durable: data.durable === true });
  }

  /**
   * Send a checked request and pass the response on (§5.2). `durable` (1.4, §5.5): when a gate has
   * not decided, answer `pending` at once and keep a record instead of waiting; `record` is the
   * record a `resume` matched, whose Idempotency-Key the request reuses.
   */
  async send(id, checked, { streaming, durable = false, record = null }) {
    let digest = null;
    if (durable) {
      digest = await bodyDigest(checked.body);
      if (record) checked = { ...checked, headers: withIdempotencyKey(checked.headers, record.idempotency_key) };
    }
    const controller = new AbortController();
    let told = false;
    const entry = { streaming, abort: tell => { if (controller.signal.aborted) return; told = tell; controller.abort(); } };
    this.open.set(id, entry);
    const gate = this.gateWatch();
    try {
      if (!await this.confirmedFirst(id, gate)) return;
      const init = { method: checked.method, headers: checked.headers, body: checked.body, credentials: 'omit', redirect: 'error', referrerPolicy: 'no-referrer', cache: 'no-store', signal: controller.signal };
      const response = await this.dba.fetchWithGates(checked.url, init, durable ? { timeoutMs: 0 } : { onPending: gate.onPending });
      if (durable && response.status === 403) {
        const answered = await this.durableGateAnswer(id, response, { checked, digest, record });
        // Not awaited here, as before the split: the request leaves `open` while the record is saved.
        if (answered) return answered.result;
      }
      if (gate.gated && response.status === 403 && await this.gateRefusal(id, response, gate)) return;
      gate.end();
      // The gate request is spent (or the audience answered otherwise): it cannot be resumed again.
      if (record) await this.dropGate(record.gate_request);
      await this.deliver(id, response, { streaming, signal: controller.signal });
    } catch (error) {
      gate.end();
      const aborted = controller.signal.aborted || error?.name === 'AbortError';
      if (!aborted) this.sendFailed(id, error);
      else if (told) this.error('aborted', id);
    } finally {
      this.open.delete(id);
    }
  }

  /** Report a request that never got a response. */
  sendFailed(id, error) { this.error(error?.code === 'no_credential' ? 'not_connected' : 'network_error', id); }

  /** While a gate decides, the frame shows it and reports gate_pending; end() undoes that once. */
  gateWatch() {
    const gate = {
      gated: false,
      onPending: () => {
        if (gate.gated) return;
        gate.gated = true; this.state = 'gate_pending';
        this.post(this.statusMessage());
        this.show('gate', { origin: this.embedder.origin });
      },
      end: () => { if (!gate.gated) return; gate.gated = false; if (this.state === 'gate_pending') this.state = 'active'; this.hide(); this.post(this.statusMessage()); }
    };
    return gate;
  }

  /** A credential that needs periodic confirmation gets one first; false after posting why it could not. */
  async confirmedFirst(id, gate) {
    if (!this.dba.payload?.confirm || this.dba.confirmation) return true;
    try { await this.dba.confirm({ onPending: gate.onPending }); return true; }
    catch (error) { gate.end(); this.error(error?.code === 'gate_denied' ? 'gate_denied' : error?.code === 'confirmation_timeout' ? 'gate_timeout' : 'network_error', id); return false; }
  }

  /**
   * A durable request's 403: a gate still deciding answers `pending` and keeps a record; a refused
   * one is gate_denied. { result } when the request is answered here, else null.
   */
  async durableGateAnswer(id, response, { checked, digest, record }) {
    const body = await response.clone().json().catch(() => null);
    if (body?.code === 'gate_pending' && typeof body.gate_request?.id === 'string' && GATE_REQUEST.test(body.gate_request.id)) {
      await response.body?.cancel().catch(() => {});
      return { result: this.pending(id, body.gate_request, checked, digest, record) };
    }
    if (record) await this.dropGate(record.gate_request);
    if (body?.code === 'gate_denied' || body?.code === 'step_up_denied') { await response.body?.cancel().catch(() => {}); return { result: this.error('gate_denied', id) }; }
    return null;
  }

  /** A waited-on gate's 403: still pending is gate_timeout, refused is gate_denied. True when the request is answered here. */
  async gateRefusal(id, response, gate) {
    const code = (await response.clone().json().catch(() => null))?.code;
    const answer = code === 'gate_pending' ? 'gate_timeout' : code === 'gate_denied' || code === 'step_up_denied' ? 'gate_denied' : null;
    if (!answer) return false;
    gate.end(); await response.body?.cancel().catch(() => {});
    this.error(answer, id);
    return true;
  }

  /** Pass the response on: head then chunks as they come when streaming, else head and one chunk within the size limit. */
  async deliver(id, response, { streaming, signal }) {
    const head = { type: 'head', id, status: response.status, headers: filterResponseHeaders(response.headers) };
    const reader = response.body?.getReader();
    if (streaming) {
      this.post(head);
      if (reader) await pump(reader, async bytes => { if (signal.aborted) throw new DOMException('aborted', 'AbortError'); this.post({ type: 'chunk', id, bytes }, [bytes.buffer]); await yieldTask(); });
    } else {
      const declared = Number(response.headers.get('content-length'));
      if (declared > LIMITS.responseBody) { await reader?.cancel().catch(() => {}); return this.error('response_too_large', id); }
      const bytes = reader ? await readLimited(reader) : new Uint8Array(0);
      if (!bytes) return this.error('response_too_large', id);
      this.post(head);
      this.post({ type: 'chunk', id, bytes }, [bytes.buffer]);
    }
    if (signal.aborted) throw new DOMException('aborted', 'AbortError');
    this.post({ type: 'end', id });
  }

  // --- durable gate requests (1.4, §5.5) ----------------------------------------------------

  /** This credential's live records; others (another credential, or past use) are dropped. */
  gateRecords() {
    const now = Math.floor(Date.now() / 1000); const cid = this.dba.payload?.cid;
    const all = this.dba.state?.gates || [];
    const live = all.filter(r => r.cid === cid && recordLive(r, now));
    if (this.dba.state && live.length !== all.length) this.dba.state.gates = live;
    return live;
  }

  async saveGates(records) { if (!this.dba.state) return; this.dba.state.gates = records; await this.dba.save().catch(() => {}); }
  async dropGate(gateRequest) { await this.saveGates(this.gateRecords().filter(r => r.gate_request !== gateRequest)); }

  /** The record for a message's gate_request, or null after posting the error. */
  gateRecord(data, id) {
    if (this.state !== 'active' && this.state !== 'gate_pending') { this.error(this.state === 'revoked' ? 'revoked' : 'not_connected', id); return null; }
    const found = typeof data.gate_request === 'string' && GATE_REQUEST.test(data.gate_request) ? this.gateRecords().find(r => r.gate_request === data.gate_request) : null;
    if (!found) this.error('gate_not_found', id);
    return found ?? null;
  }

  async pending(id, gate, checked, digest, record) {
    const now = Math.floor(Date.now() / 1000);
    const next = newRecord({ gate, cid: this.dba.payload.cid, checked, digest, nowS: now });
    if (record?.idempotency_key) next.idempotency_key = record.idempotency_key;
    await this.saveGates([...this.gateRecords().filter(r => r.gate_request !== next.gate_request && r.gate_request !== record?.gate_request), next]);
    this.post({ type: 'pending', id, gate_request: next.gate_request, not_before: next.not_before, expires_at: next.expires_at, missing: null });
  }

  /** gate_status: DBA's view of the request, read with the credential that asked (§5.5). */
  async gateStatus(data, id) {
    const record = this.gateRecord(data, id);
    if (!record) return;
    const now = Math.floor(Date.now() / 1000);
    if (!(record.checked_at + STATUS_INTERVAL_S > now)) {
      let view;
      try { view = await this.dba.api(`/api/v1/gate-requests/${record.gate_request}`, { auth: true }); }
      catch (error) {
        if (error?.status !== 404) return this.error('network_error', id);
        view = { status: 'expired' };
      }
      record.last = { status: ['pending', 'allowed', 'denied'].includes(view.status) ? view.status : 'expired', expires_at: viewExpiresAt(view) ?? record.expires_at, missing: missingText(view) };
      record.checked_at = now;
      if (record.last.status === 'denied' || record.last.status === 'expired') await this.dropGate(record.gate_request);
      else await this.saveGates(this.gateRecords().map(r => r.gate_request === record.gate_request ? record : r));
    }
    this.post({ type: 'gate_status', ...(id === undefined ? {} : { id }), gate_request: record.gate_request, ...record.last });
  }

  /** resume: send the request the gate was asked about, unchanged, once it may pass (§5.5). */
  async resume(data, id) {
    if (typeof id !== 'string' || this.open.has(id)) return this.error('limit_exceeded', id);
    if (this.open.size >= LIMITS.openRequests) return this.error('limit_exceeded', id);
    const record = this.gateRecord(data, id);
    if (!record) return;
    const request = data.request;
    if (!request || typeof request !== 'object') return this.error('gate_mismatch', id);
    const checked = checkRequest(request, { payload: this.dba.payload, development: this.embedder.development, selfOrigin: this.selfOrigin, selfAudience: this.selfAudience });
    if (checked.code) return this.error(checked.code, id);
    if (!sameRequest(record, checked, await bodyDigest(checked.body))) return this.error('gate_mismatch', id);
    return this.send(id, checked, { streaming: request.stream === true, durable: true, record });
  }

  /** cancel_gate: withdraw the request at DBA while it waits, and forget it here (§5.5). */
  async cancelGate(data, id) {
    const record = this.gateRecord(data, id);
    if (!record) return;
    let withdrawn = true;
    try { await this.dba.api(`/api/v1/gate-requests/${record.gate_request}/cancel`, { method: 'POST', auth: true }); }
    catch (error) {
      if (error?.status !== 404 && error?.status !== 409) return this.error('network_error', id);
      withdrawn = false;
    }
    await this.dropGate(record.gate_request);
    this.post({ type: 'gate_cancelled', ...(id === undefined ? {} : { id }), gate_request: record.gate_request, withdrawn });
  }
}
