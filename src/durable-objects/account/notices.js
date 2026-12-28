import { assert } from '../../utils/errors.js';
import { dashboardLink } from '../../utils/dashboard-link.js';
import { MAX_SUBSCRIPTIONS, broadcast, noticeText } from '../../services/push.js';

/**
 * Security notices by Web Push (master plan §10). Mixed into AccountDO (account-do.js): `this` is
 * the account's Durable Object.
 */
export class AccountNotices {
  // ---- Security notices (Web Push, master plan §10) ------------------------------
  // Up to MAX_SUBSCRIPTIONS browsers, kept in one row so issuance reads them with one get.

  /** Send a notice to every subscribed browser after the response; drop browsers that left. */
  notify({ title, body, path, url, tag }, now) {
    this.background((async () => {
      const subs = (await this.storage.get('push:subs')) || [];
      if (!subs.length) return;
      const results = await broadcast(this.env, subs, { title, body, url: url || await this.ownLink(path), tag }, now);
      await this.dropGone(results.filter(r => r.gone).map(r => r.id));
    })());
  }

  /** A link to a dashboard page that only this account may open. */
  async ownLink(page) { return dashboardLink(this.env, page, (await this.storage.get('profile'))?.account); }

  async dropGone(ids) {
    if (!ids.length) return;
    await this.tx(async tx => {
      const subs = (await tx.get('push:subs')) || [];
      const left = subs.filter(s => !ids.includes(s.id));
      if (left.length !== subs.length) await tx.put('push:subs', left);
    });
  }

  async op_push_list() {
    return { items: ((await this.storage.get('push:subs')) || []).map(visibleSubscription) };
  }

  /** Add (or refresh, for the same endpoint) a browser, then send it a first notice to prove it works. */
  async op_push_subscribe({ id, subscription, name, device_id }, now) {
    const item = await this.tx(async tx => {
      const subs = (await tx.get('push:subs')) || [];
      const same = subs.find(s => s.endpoint === subscription.endpoint);
      const others = subs.filter(s => s !== same);
      assert(others.length < MAX_SUBSCRIPTIONS, 'too_many_subscriptions', `At most ${MAX_SUBSCRIPTIONS} browsers get security notices; turn one off first`, 409);
      const owner = device_id ?? same?.device_id;
      const entry = { id: same?.id || id, name, ...subscription, ...(owner ? { device_id: owner } : {}), created_at: same?.created_at || now };
      await tx.put('push:subs', [...others, entry]);
      if (!same) await this.audit(tx, now, 'push.subscribed', { subscription_id: entry.id, name });
      return entry;
    });
    const [first] = await broadcast(this.env, [item], { title: 'Security notices are on', body: `This browser (“${noticeText(name)}”) will be told when credentials, API keys or enrollment tokens are issued on your devicebasedauth.org account.`, url: await this.ownLink('#account'), tag: 'subscribed' }, now);
    if (first.gone) await this.dropGone([item.id]);
    return { ...visibleSubscription(item), delivered: first.ok, ...(first.ok ? {} : { delivery_status: first.status, delivery_error: first.error }) };
  }

  /** Turn notices off for one browser. Every browser, the removed one included, is told. */
  async op_push_unsubscribe({ id }, now) {
    const removed = await this.tx(async tx => {
      const subs = (await tx.get('push:subs')) || [];
      const entry = subs.find(s => s.id === id);
      assert(entry, 'not_found', 'Subscription not found', 404);
      await tx.put('push:subs', subs.filter(s => s !== entry));
      await this.audit(tx, now, 'push.unsubscribed', { subscription_id: id, name: entry.name });
      return { entry, all: subs };
    });
    this.background(broadcast(this.env, removed.all, { title: 'Security notices turned off', body: `Notices to “${noticeText(removed.entry.name)}” were turned off. If that was not you, sign in and check your account.`, url: await this.ownLink('#account'), tag: 'unsubscribed' }, now));
    return { ...visibleSubscription(removed.entry), removed: true };
  }

  /**
   * End the notices of a device being revoked, inside its transaction. Returns what
   * tellNoticesEnded sends afterwards, or null when the device got none.
   */
  async endNoticesOf(tx, device, now) {
    const all = (await tx.get('push:subs')) || [];
    const ended = all.filter(s => s.device_id === device.id);
    if (!ended.length) return null;
    await tx.put('push:subs', all.filter(s => !ended.includes(s)));
    for (const s of ended) await this.audit(tx, now, 'push.unsubscribed', { subscription_id: s.id, name: s.name, device_id: device.id });
    return { all, device };
  }

  /**
   * Tell every browser, the revoked device's own included, that its notices ended: whoever revokes
   * a device to silence its owner is announced to that owner first.
   */
  tellNoticesEnded({ all, device }, now) {
    this.background((async () => broadcast(this.env, all, { title: 'Device revoked, its notices are off', body: `“${noticeText(device.name) || 'Unnamed device'}” was revoked and gets no more security notices. If that was not you, sign in and check your account.`, url: await this.ownLink('#devices'), tag: `revoked-${device.id}` }, now))());
  }
}

/** A push subscription without its endpoint and keys (only the browser's push service host); device_id null outlives every device. */
function visibleSubscription(s) {
  let host = ''; try { host = new URL(s.endpoint).hostname; } catch { /* ignore */ }
  return { id: s.id, name: s.name, push_service: host, device_id: s.device_id ?? null, created_at: s.created_at };
}
