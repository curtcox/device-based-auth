/**
 * `dba enrollment-tokens` (^enrollment-token-requests): list, create and revoke the account's
 * enrollment tokens from this device. A new token needs the owner's approval; its secret comes back
 * sealed to a one-time key made here and is kept like an API key's: in the OS secret store or a
 * file only this user can read, never printed. `secret` pipes it on to `dba enroll --token` on a
 * machine nobody signs in on.
 */
import { UsageError } from '../errors.js';
import { secondsOption } from '../args.js';
import { audiencesFromOption, grantsFromOptions } from '../enrollment.js';
import { sealedSecrets } from './sealed-secrets.js';
import { out, usableDevice } from './profile.js';

const TOKEN_ID = /^etk_[A-Za-z0-9]{1,64}$/;
const PATH = '/api/v1/enrollment-tokens';
const clean = text => String(text ?? '').replace(/[\p{Cc}\p{Cf}]/gu, '');
const secrets = sealedSecrets({ command: 'enrollment-tokens', kind: 'enrollment_token_create', what: 'enrollment token', file: 'enrollment-token', field: 'token_id', id: TOKEN_ID, placeholder: 'TOKEN' });
const USAGE = 'Usage: dba enrollment-tokens create --aud SITE (--action A… | --grant JSON) [--name TEXT] [--lifetime SECONDS] [--max-uses N] [--days N] [--out FILE] [--wait SECONDS]';

/** A whole number from 1 to `most`, or undefined when not given. */
function countOption(value, name, most) {
  if (value === undefined) return undefined;
  const n = Number(value);
  if (!/^\d+$/.test(value) || n < 1 || n > most) throw new UsageError(`--${name} must be a whole number from 1 to ${most}`);
  return n;
}

async function create(profile, options) {
  if (!options.aud?.length) throw new UsageError(USAGE);
  const params = {
    aud: audiencesFromOption(options.aud), grants: grantsFromOptions(options),
    ...(options.name ? { name: options.name } : {}),
    ...(options.lifetime ? { lifetime_seconds: secondsOption(options.lifetime, 'lifetime') } : {}),
    ...(options['max-uses'] ? { max_uses: countOption(options['max-uses'], 'max-uses', 10000) } : {}),
    ...(options.days ? { expires_in_days: countOption(options.days, 'days', 90) } : {})
  };
  return secrets.create(profile, options, params);
}

async function revokeCommand(profile, options, id) {
  if (!TOKEN_ID.test(id ?? '')) throw new UsageError('Usage: dba enrollment-tokens revoke TOKEN');
  const revoked = await profile.client.request('DELETE', `${PATH}/${encodeURIComponent(id)}`, { device: await usableDevice(profile) });
  await profile.secrets?.remove(id).catch(() => {});
  if (options.json) out(JSON.stringify(revoked, null, 2)); else out(`Revoked ${id} (${clean(revoked.name)}). No more devices enroll with it; those it enrolled keep their credentials.`);
  return 0;
}

async function listCommand(profile, options) {
  const { items } = await profile.client.request('GET', PATH, { device: await usableDevice(profile) });
  if (options.json) { out(JSON.stringify({ items }, null, 2)); return 0; }
  if (!items.length) out('No enrollment tokens.');
  for (const t of items) out(`${t.id}  ${t.state}  ${t.uses}/${t.max_uses} used  until ${new Date(t.expires_at).toISOString().slice(0, 10)}  ${clean(t.name)}  ${t.template.aud.map(clean).join(',')}`);
  return 0;
}

const COMMANDS = { list: listCommand, create, collect: secrets.collect, secret: secrets.secret, revoke: revokeCommand };

/** `dba enrollment-tokens list|create|collect|secret|revoke`. */
export async function enrollmentTokensCommand(profile, { options, positionals }) {
  const [sub = 'list', id] = positionals;
  if (!Object.hasOwn(COMMANDS, sub)) throw new UsageError(`Unknown enrollment-tokens command "${sub}" (${Object.keys(COMMANDS).join(', ')})`);
  return COMMANDS[sub](profile, options, id);
}
