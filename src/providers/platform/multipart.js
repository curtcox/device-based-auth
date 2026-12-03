/**
 * The metadata part of a `multipart/related` upload (Drive's `uploadType=multipart`), read by the
 * proxy so a new file's `parents` can be checked against a `folder:` grant (B17 VX12 publish back).
 *
 * Parsing is strict so the proxy and the vendor cannot read different metadata: no preamble, CRLF
 * line ends, exactly two parts, the first with only a JSON `Content-Type`, the second not JSON, and
 * nothing after the closing delimiter. Anything else is not a multipart body here, and the routes
 * that need one refuse it.
 */

/** A parsed multipart upload: only built by `multipartBody`, so a JSON body can never pose as one. */
export class MultipartBody {
  constructor(metadata) { this.metadata = metadata; }
}

const BOUNDARY = /^multipart\/related\s*;\s*boundary=("?)([A-Za-z0-9'()+_,\-./:=?]{1,70})\1\s*$/i;
const JSON_PART = /^content-type:\s*application\/json(?:;\s*charset=utf-8)?$/i;

/** `MultipartBody` for a strictly formed two-part `multipart/related` body, else null. */
export function multipartBody(contentType, bytes) {
  const boundary = BOUNDARY.exec(String(contentType || '').trim())?.[2];
  if (!boundary) return null;
  // windows-1252 maps each byte to one character, so string offsets are byte offsets.
  const text = new TextDecoder('windows-1252').decode(bytes);
  const open = `--${boundary}\r\n`;
  const next = `\r\n--${boundary}`;
  if (!text.startsWith(open)) return null;
  const firstHead = text.indexOf('\r\n\r\n', open.length);
  if (firstHead < 0) return null;
  const headers = text.slice(open.length, firstHead).split('\r\n');
  if (headers.length !== 1 || !JSON_PART.test(headers[0].trim())) return null;
  const firstEnd = text.indexOf(next, firstHead + 4);
  if (firstEnd < 0 || text.slice(firstEnd + next.length, firstEnd + next.length + 2) !== '\r\n') return null;
  const secondHead = text.indexOf('\r\n\r\n', firstEnd + next.length + 2);
  if (secondHead < 0) return null;
  const secondHeaders = text.slice(firstEnd + next.length + 2, secondHead).split('\r\n');
  if (secondHeaders.some(h => /^content-type:\s*application\/json/i.test(h.trim()))) return null;
  const close = text.indexOf(next, secondHead + 4);
  if (close < 0 || !/^--(?:\r\n)?$/.test(text.slice(close + next.length))) return null;
  let metadata;
  try { metadata = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes.subarray(firstHead + 4, firstEnd))); } catch { return null; }
  return metadata && typeof metadata === 'object' && !Array.isArray(metadata) ? new MultipartBody(metadata) : null;
}
