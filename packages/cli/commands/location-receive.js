/**
 * `dba location receive` (^location-sample-handoff): take a phone's location samples without moving
 * a file. It opens a slot on devicebasedauth.org (location_handoff) and shows a link, and a QR code
 * of it, to the phone page with a fresh public key in its fragment. The page seals its samples to
 * that key and sends them once; this fetches, opens and appends them to the samples file. The
 * private key never leaves this process, so the service only ever holds ciphertext.
 */
import { appendFile } from 'node:fs/promises';
import { sealingKey, openSealed, parseSamples, SAMPLE_NAME } from '@devicebasedauth/verify';
import { UsageError } from '../errors.js';
import { secondsOption } from '../args.js';
import { qrText } from './local-qr.js';
import { out, note, ensureDir, readTextFile, usableDevice } from './profile.js';

const PATH = '/api/v1/location-handoffs';
const DEFAULT_WAIT_SECONDS = 900;
const POLL_MS = 3000;
const clean = text => String(text ?? '').replace(/[\p{Cc}\p{Cf}]/gu, '');
const names = list => Array.isArray(list) && list.every(n => typeof n === 'string' && SAMPLE_NAME.test(n));
/** A sample as the report reads it; anything else the phone sent is dropped. */
const usable = s => s && typeof s === 'object' && !Array.isArray(s) && Number.isFinite(s.at) && names(s.inside) && (s.tags === undefined || names(s.tags));

/** The new samples in `text`, leaving out any the file already holds; and the count from each device. */
export function newSamples(text, existing) {
  const seen = new Set(parseSamples(existing).map(s => JSON.stringify(s)));
  const added = parseSamples(text).filter(s => usable(s) && !seen.has(JSON.stringify(s)) && seen.add(JSON.stringify(s)));
  const byDevice = {};
  for (const s of added) { const device = typeof s.device === 'string' ? clean(s.device).slice(0, 64) : 'no device'; byDevice[device] = (byDevice[device] ?? 0) + 1; }
  return { added, byDevice };
}

/** Poll the slot until the phone has sent, or the wait is over: the answer, or null. */
async function waitForSamples(profile, device, id, { until, pause, now }) {
  for (;;) {
    const answer = await profile.client.request('GET', `${PATH}/${encodeURIComponent(id)}`, { device });
    if (answer.status === 'received') return answer;
    if (now() >= until) return null;
    await pause(Math.min(POLL_MS, Math.max(0, until - now())));
  }
}

/** `dba location receive [--wait SECONDS] [--file F]`. */
export async function receiveSamples(profile, options, file, { pause = ms => new Promise(r => setTimeout(r, ms)), now = Date.now } = {}) {
  const wait = secondsOption(options.wait, 'wait') ?? DEFAULT_WAIT_SECONDS;
  const device = await usableDevice(profile);
  const seal = await sealingKey();
  const opened = await profile.client.request('POST', PATH, { device });
  const link = `${opened.link}~${seal.publicJwk.x}~${seal.publicJwk.y}`;
  note(`Open this on the phone that holds the samples, and press "Send to the CLI" there (${opened.cost_microdollars} µ$ charged):\n\n${qrText(link)}\n`);
  out(link);
  note(`Waiting up to ${wait} seconds. Only this run can open what the phone sends: stopping it leaves the link useless.`);
  const answer = await waitForSamples(profile, device, opened.id, { until: Math.min(now() + wait * 1000, opened.expires_at), pause, now });
  if (!answer) throw new UsageError('Nothing arrived from the phone in time. Run dba location receive again for a new link.');
  let text;
  try { text = await openSealed(seal.privateJwk, answer.sealed); } catch { throw new UsageError('What arrived was not sealed to this run\'s key, so it was dropped. Run dba location receive again.'); }
  const { added, byDevice } = newSamples(text, await readTextFile(file));
  if (options.file === undefined) await ensureDir(profile.paths.dir);
  if (added.length) await appendFile(file, added.map(s => `${JSON.stringify(s)}\n`).join(''), { mode: 0o600 });
  const from = Object.entries(byDevice).map(([d, n]) => `${n} from ${d}`).join(', ');
  out(added.length ? `Added ${added.length} sample${added.length === 1 ? '' : 's'} (${from}) to ${file}.` : `No new samples: ${file} already holds every one the phone sent.`);
  return 0;
}
