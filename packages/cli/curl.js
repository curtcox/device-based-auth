/**
 * `dba curl`: the method and URL a curl command line will use (the DPoP proof must name them),
 * the header file that keeps the credential off the command line, and dba's own --dba-wait.
 */
import { UsageError } from './errors.js';
import { secondsOption } from './args.js';
import { DEFAULT_APPROVAL_WAIT_SECONDS } from './approval-wait.js';

// curl options whose value is the next argument, so it is never mistaken for the URL.
const CURL_VALUE_OPTIONS = new Set(['-X', '--request', '-H', '--header', '-d', '--data', '--data-raw', '--data-binary', '--data-ascii', '--data-urlencode', '--json',
  '-F', '--form', '--form-string', '-o', '--output', '-u', '--user', '-A', '--user-agent', '-e', '--referer', '-b', '--cookie', '-c', '--cookie-jar', '-T', '--upload-file',
  '-w', '--write-out', '-x', '--proxy', '-m', '--max-time', '--connect-timeout', '-r', '--range', '-E', '--cert', '--key', '--cacert', '--resolve', '--retry', '-K', '--config', '--url']);
const CURL_SHORT_WITH_VALUE = new Set(['X', 'H', 'd', 'F', 'o', 'u', 'A', 'e', 'b', 'c', 'T', 'w', 'x', 'm', 'r', 'E', 'K']);

/** One curl option: its name and its value when written as --name=value, -Xvalue or -X value. */
function curlOption(args, i) {
  const arg = args[i];
  const equals = arg.startsWith('--') ? arg.indexOf('=') : -1;
  if (equals > 0) return { name: arg.slice(0, equals), value: arg.slice(equals + 1) };
  if (/^-[A-Za-z]./.test(arg) && CURL_SHORT_WITH_VALUE.has(arg[1])) return { name: arg.slice(0, 2), value: arg.slice(2) };
  return CURL_VALUE_OPTIONS.has(arg) ? { name: arg, value: args[i + 1], next: true } : { name: arg };
}

/** What the options that decide the method and URL say. */
const CURL_MEANINGS = { '-X': 'method', '--request': 'method', '--url': 'url', '-d': 'data', '--json': 'data', '-F': 'data', '-T': 'upload', '--upload-file': 'upload', '-G': 'get', '--get': 'get', '-I': 'head', '--head': 'head' };
const curlMeaning = name => Object.hasOwn(CURL_MEANINGS, name) ? CURL_MEANINGS[name] : /^--(data|form)/.test(name) ? 'data' : null;

function impliedMethod({ head, upload, data, get }) {
  if (head) return 'HEAD';
  if (upload) return 'PUT';
  return data && !get ? 'POST' : 'GET';
}

/**
 * Work out the method and URL a curl command line will use, which the DPoP proof must name.
 * Method: -X/--request; else HEAD for -I, PUT for -T, POST for -d/--data*, --json or -F, unless
 * -G sends the data as a query; else GET. URL: --url, or the first http(s):// argument.
 */
export function curlRequest(args) {
  const said = {}; let method; let url;
  for (let i = 0; i < args.length; i++) {
    const { name, value, next } = curlOption(args, i);
    if (next) i++;
    const meaning = curlMeaning(name);
    if (meaning === 'method') method = value;
    else if (meaning === 'url') url ??= value;
    else if (meaning) said[meaning] = true;
    else if (value === undefined && /^https?:\/\//i.test(name)) url ??= name;
  }
  if (!url) throw new UsageError('dba curl needs an http(s):// URL');
  return { method: (method || impliedMethod(said)).toUpperCase(), url };
}

/**
 * curl arguments that read the credential headers from a file (`-H @file`, curl 7.55+) in front of
 * the caller's own. Never on the command line: any local user can read another's arguments (ps,
 * /proc), and DPoP does not sign the body, so a proof seen there could be raced to the same URL
 * with another body before curl sends it.
 */
export function curlArgs(args, headerFile) {
  return ['-H', `@${headerFile}`, ...args];
}

/** The contents of that header file: one "Name: value" line per header. */
export function curlHeaderFile(headers) {
  return Object.entries(headers).map(([name, value]) => `${name}: ${value}\n`).join('');
}


// curl options that would send the response somewhere `dba curl --dba-wait` cannot read it, or
// (--fail) make curl drop the body that says gate_pending. Short letters among them too.
const WAIT_CONFLICTS = new Set(['-o', '--output', '-O', '--remote-name', '--remote-name-all', '-J', '--remote-header-name', '-D', '--dump-header', '-w', '--write-out', '-i', '--include', '-f', '--fail', '--fail-with-body', '--output-dir']);
const WAIT_CONFLICT_LETTERS = new Set(['o', 'O', 'J', 'D', 'w', 'i', 'f']);

/** `--dba-relay=URL` (net.server.route): the inline relay to send through, taken out of curl's arguments. */
export function curlRelayOption(args) {
  let relay = null; const rest = [];
  for (const arg of args) {
    if (arg.startsWith('--dba-relay=')) relay = arg.slice('--dba-relay='.length);
    else if (arg === '--dba-relay') throw new UsageError('Give the relay as --dba-relay=URL');
    else rest.push(arg);
  }
  return { args: rest, relay };
}

/** curl's arguments with the request URL (positional or --url) replaced. */
export function replaceCurlUrl(args, url, next) {
  return args.map((arg, i) => arg === url && (i === 0 || args[i - 1] !== '-H') ? next : arg === `--url=${url}` ? `--url=${next}` : arg);
}

/**
 * Take dba's own `--dba-wait[=SECONDS]` out of `dba curl`'s arguments (a name curl will never
 * use). Returns { args, waitSeconds } with waitSeconds null when it was not given (default 15 minutes).
 * While waiting, dba reads the response itself, so options that redirect it are refused.
 */
export function curlWaitOption(args) {
  let waitSeconds = null;
  const rest = [];
  for (const arg of args) {
    if (arg === '--dba-wait') waitSeconds = DEFAULT_APPROVAL_WAIT_SECONDS;
    else if (arg.startsWith('--dba-wait=')) waitSeconds = secondsOption(arg.slice('--dba-wait='.length), 'dba-wait');
    else rest.push(arg);
  }
  if (waitSeconds === null) return { args: rest, waitSeconds };
  for (let i = 0; i < rest.length; i++) {
    const arg = rest[i];
    const name = arg.startsWith('--') && arg.includes('=') ? arg.slice(0, arg.indexOf('=')) : arg;
    let clash = WAIT_CONFLICTS.has(name) ? name : null;
    if (!clash && /^-[A-Za-z]{2,}/.test(arg)) {
      // A cluster such as -sSf: letters up to the first one that takes a value.
      for (const letter of arg.slice(1)) {
        if (WAIT_CONFLICT_LETTERS.has(letter)) { clash = `-${letter}`; break; }
        if (CURL_SHORT_WITH_VALUE.has(letter)) break;
      }
    }
    if (clash) throw new UsageError(`dba curl --dba-wait reads the response itself and prints the body; drop ${clash}`);
    if (CURL_VALUE_OPTIONS.has(arg)) i++;
  }
  return { args: rest, waitSeconds };
}
