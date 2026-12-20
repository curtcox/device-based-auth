/**
 * QR codes as a channel (spec/local-channels.md §2): codes are drawn on the terminal (stderr), and
 * the other device's are typed into stdin, one per line, by a scanner: a handheld one that acts as a
 * keyboard, or `zbarcam --raw` with a camera.
 */
import { createInterface } from 'node:readline';
import { createQrReader, qrEncode, qrFrames } from '@devicebasedauth/verify';
import { UsageError } from '../errors.js';
import { note } from './profile.js';

/** Characters per code: 77 columns wide, so that it fits an 80-column terminal. */
const TERMINAL_FRAME = 300;

/** A code as text, two rows of modules to a line, black on white whatever the terminal's colors. */
export function qrText(text) {
  const { size, modules } = qrEncode(text); const dark = (x, y) => modules[y]?.[x] === true;
  const lines = [];
  for (let y = -4; y < size + 4; y += 2) {
    let line = '';
    for (let x = -4; x < size + 4; x++) line += dark(x, y) ? (dark(x, y + 1) ? '█' : '▀') : dark(x, y + 1) ? '▄' : ' ';
    lines.push(`\x1b[30;107m${line}\x1b[0m`);
  }
  return lines.join('\n');
}

export async function printQr(value, show) {
  const frames = await qrFrames(value, { size: TERMINAL_FRAME });
  if (show) return show(frames);
  for (const [i, frame] of frames.entries()) note(`${frames.length > 1 ? `Code ${i + 1} of ${frames.length}\n` : ''}${qrText(frame)}`);
}

/** The channel; `lines` is an async iterable of scanned texts (stdin by default), `show` takes the codes' texts instead of the terminal. */
export function qrChannel({ lines, show } = {}) {
  const input = lines ? null : createInterface({ input: process.stdin, crlfDelay: Infinity });
  const scanned = (lines ?? input)[Symbol.asyncIterator](); const reader = createQrReader();
  return {
    replies: false,
    send: value => printQr(value, show),
    async receive() {
      for (;;) {
        const { value, done } = await scanned.next();
        if (done) throw new UsageError('The scanner stopped before every code was read');
        if (!String(value).trim()) continue;
        let progress; try { progress = await reader.add(value); } catch (error) { note(error.message); continue; }
        if (!progress) note('That is not one of the other device\'s codes');
        else if ('value' in progress) return progress.value ?? {};
        else note(`Scanned ${progress.have} of ${progress.of}`);
      }
    },
    async close() { input?.close(); }
  };
}
