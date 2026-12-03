/**
 * Leaked keys (STATUS B12 GH8; todo/github_integration.md §12): GitHub's secret scanning found one
 * of this account's secrets in public, so it is revoked at once and the owner told where it was
 * found. Kinds: an API key (`dbak_`), an enrollment token (`dbae_`) and an agent key (`dbag_`).
 * Only the secret's digest is compared: a key that does not exist here, or whose digest differs,
 * is not ours (`false_positive`) and nothing changes.
 */
import { noticeText } from '../../services/push.js';

const KIND_NAMES = { api: 'API key', enrollment: 'enrollment token', agent: 'agent key' };

export class AccountLeakedKeys {
  /** → { label: 'true_positive' | 'false_positive', revoked: boolean } */
  async op_leaked_key({ kind, id, hash, url }, now) {
    let found = null;
    if (kind === 'api') {
      const key = await this.storage.get(`key:${id}`);
      if (key && key.kind !== 'oauth' && key.hash === hash) found = { live: !key.revoked_at, name: key.name, revoke: () => this.op_revoke_key({ id }, now) };
    } else if (kind === 'enrollment') {
      const token = await this.storage.get(`etok:${id}`);
      if (token && token.hash === hash) found = { live: !token.revoked_at, name: token.name, revoke: () => this.op_revoke_enrollment_token({ id }, now) };
    } else if (kind === 'agent') {
      const record = await this.storage.get(`cred:${id}`);
      if (record?.purpose === 'connector' && record.agent_key?.hash === hash) found = { live: !record.revoked_at, name: record.client_name, revoke: () => this.op_revoke({ cid: id, reason: 'leaked: found by GitHub secret scanning' }, now) };
    }
    if (!found) return { label: 'false_positive', revoked: false };
    if (!found.live) return { label: 'true_positive', revoked: false };
    await found.revoke();
    await this.tx(tx => this.audit(tx, now, 'key.leaked', { kind, id, ...(url ? { url: String(url).slice(0, 300) } : {}) }));
    const where = typeof url === 'string' && /^https:\/\/github\.com\//.test(url) ? ` It was found at ${noticeText(url, 200)}.` : '';
    await this.alert({ title: `Leaked ${KIND_NAMES[kind]} revoked`, body: `Your ${KIND_NAMES[kind]}${found.name ? ` “${noticeText(found.name)}”` : ''} was published on GitHub and has been revoked.${where} Create a new one and keep it out of source code.`, path: kind === 'enrollment' ? '#tokens' : '#keys', tag: `leak-${id}` }, now);
    return { label: 'true_positive', revoked: true };
  }
}
