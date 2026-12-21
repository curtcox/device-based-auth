/**
 * `dba keys` (^api-keys-api): list, create and revoke the account's API keys from this device.
 * A new key needs the owner's approval. Its secret comes back sealed to a one-time key made here,
 * goes straight to the OS secret store or a file only this user can read, and is never printed.
 */
import { UsageError } from '../errors.js';
import { sealedSecrets } from './sealed-secrets.js';
import { out, usableDevice, accountAuth } from './profile.js';

const KEY_ID = /^key_[A-Za-z0-9]{1,64}$/;
const clean = text => String(text ?? '').replace(/[\p{Cc}\p{Cf}]/gu, '');
const secrets = sealedSecrets({ command: 'keys', kind: 'key_create', what: 'API key', file: 'api-key', field: 'key_id', id: KEY_ID, placeholder: 'KEY' });

async function create(profile, options) {
  const scopes = String(options.scopes ?? '').split(',').map(s => s.trim()).filter(Boolean);
  if (!options.name || !scopes.length) throw new UsageError('Usage: dba keys create --name TEXT --scopes a,b [--out FILE] [--wait SECONDS]');
  return secrets.create(profile, options, { name: options.name, scopes });
}

async function revokeCommand(profile, options, id) {
  if (!KEY_ID.test(id ?? '')) throw new UsageError('Usage: dba keys revoke KEY');
  const revoked = await profile.client.request('DELETE', `/api/v1/keys/${encodeURIComponent(id)}`, { device: await usableDevice(profile) });
  await profile.secrets?.remove(id).catch(() => {});
  if (options.json) out(JSON.stringify(revoked, null, 2)); else out(`Revoked ${id} (${clean(revoked.name)}). Requests made with it are refused from now on.`);
  return 0;
}

async function listCommand(profile, options) {
  const { items } = await profile.client.request('GET', '/api/v1/keys', await accountAuth(profile, 'keys:read'));
  if (options.json) { out(JSON.stringify({ items }, null, 2)); return 0; }
  if (!items.length) out('No API keys.');
  const state = k => k.revoked_at ? 'revoked' : k.kind === 'oauth' ? 'app' : 'active';
  for (const k of items) out(`${k.id}  ${state(k)}  ${new Date(k.created_at).toISOString().slice(0, 10)}  ${clean(k.name)}  ${k.scopes.join(',')}`);
  return 0;
}

const COMMANDS = { list: listCommand, create, collect: secrets.collect, secret: secrets.secret, revoke: revokeCommand };

/** `dba keys list|create|collect|secret|revoke`. */
export async function keysCommand(profile, { options, positionals }) {
  const [sub = 'list', id] = positionals;
  if (!Object.hasOwn(COMMANDS, sub)) throw new UsageError(`Unknown keys command "${sub}" (${Object.keys(COMMANDS).join(', ')})`);
  return COMMANDS[sub](profile, options, id);
}
