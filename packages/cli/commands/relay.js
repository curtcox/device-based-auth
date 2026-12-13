import { inspectCredential } from '@devicebasedauth/verify';
import { UsageError } from '../errors.js';
import { startRelay } from '../relay.js';
import { note, usableDevice } from './profile.js';

/**
 * `dba relay [--upstream ORIGIN] [--port N] [--host ADDR]`: run this machine as a relay (B10 N5).
 * Its credential needs relay egress (set by the owner when issuing it) and a dba:relay:forward
 * grant. Runs until stopped.
 */
export async function relay(profile, { options }) {
  const device = await usableDevice(profile);
  const { payload } = inspectCredential(device.credential);
  if (!payload.device?.relay?.egress?.length) throw new UsageError('This credential is not a relay: ask the account owner to issue one with relay egress ranges and a dba:relay:forward grant');
  if (options.upstream !== undefined && !/^https?:\/\/[^/]+$/.test(options.upstream)) throw new UsageError('--upstream must be an origin like https://hashbin.org');
  const port = options.port === undefined ? 8443 : Number(options.port);
  if (!Number.isSafeInteger(port) || port < 0 || port > 65535) throw new UsageError('--port must be 0–65535');
  const { url } = await startRelay({ device, upstream: options.upstream }, { port, host: options.host ?? '127.0.0.1' });
  note(`Relay ${payload.sub} listening on ${url}${options.upstream ? `, forwarding to ${options.upstream}` : ' (tunnel hop endpoint only)'}; egress ${payload.device.relay.egress.join(', ')}.`);
  await new Promise(() => {});
}
