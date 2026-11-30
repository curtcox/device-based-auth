// Writes spec/vectors/web-bot-auth.json (STATUS B17 VX13/VX14) from the JavaScript reference.
// Keys are TEST-ONLY and kept from the existing file, so re-running changes nothing unless the
// cases change. Run: node scripts/generate-web-bot-auth-vectors.mjs
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { signWebBotAuth, verifyWebBotAuth, ed25519Thumbprint, WEB_BOT_AUTH_MAX_VALIDITY_S, WEB_BOT_AUTH_SKEW_S } from '../packages/verify/src/web-bot-auth.js';

const FILE = new URL('../spec/vectors/web-bot-auth.json', import.meta.url);
const old = existsSync(FILE) ? JSON.parse(readFileSync(FILE, 'utf8')) : null;
async function newKey() {
  const pair = await crypto.subtle.generateKey({ name: 'Ed25519' }, true, ['sign', 'verify']);
  const { kty, crv, x, d } = await crypto.subtle.exportKey('jwk', pair.privateKey);
  return { kty, crv, x, d };
}
const keys = old?.test_only_private_keys ?? { chatgpt: await newKey(), google: await newKey(), stranger: await newKey() };
const pub = ({ kty, crv, x }) => ({ kty, crv, x });
const directories = {
  'https://chatgpt.com': { keys: [pub(keys.chatgpt)] },
  'https://agent.bot.goog': { keys: [pub(keys.google)] },
  'https://stranger.example': { keys: [pub(keys.stranger)] }
};
const NOW = 1798500000;
const base = { created: NOW - 10, expires: NOW + 290, nonce: 'bm9uY2UtMDAx' };
const sign = (over = {}) => signWebBotAuth({ method: 'GET', url: 'https://hashbin.org/@alice/notes', agent: 'https://chatgpt.com', privateJwk: keys.chatgpt, ...base, ...over });
const req = (headers, over = {}) => ({ method: 'GET', url: 'https://hashbin.org/@alice/notes', headers, ...over });

const cases = [];
const add = (name, request, now = NOW) => cases.push({ name, request, now });
add('ChatGPT agent, @authority and signature-agent', req(await sign()));
const post = { method: 'POST', url: 'https://devicebasedauth.org:8443/api/v1/quote?op=issue&n=2', headers: { 'content-type': 'application/json' } };
add('POST with method, path, query, port and a covered header', { ...post, headers: { ...post.headers, ...await sign({ ...post, components: ['@method', '@authority', '@path', '@query', 'content-type', 'signature-agent'] }) } });
add('Google agent, Signature-Agent as a dictionary', req(await sign({ agent: 'https://agent.bot.goog', agentKey: 'g', privateJwk: keys.google, nonce: undefined })));
add('Google agent, dictionary member not covered', req({ ...await sign({ agent: 'https://agent.bot.goog', agentKey: 'g', privateJwk: keys.google, components: ['@authority'] }), 'Signature-Agent': 'g="https://agent.bot.goog"' }));
{ const h = await sign({ agent: 'https://agent.bot.goog', agentKey: 'g', privateJwk: keys.google }); add('Google agent, covered member removed', req({ ...h, 'Signature-Agent': 'h="https://agent.bot.goog"' })); }
{ const h = await sign({ agent: 'https://agent.bot.goog', agentKey: 'g', privateJwk: keys.google }); add('Google agent, a second member added', req({ ...h, 'Signature-Agent': 'g="https://agent.bot.goog", o="https://chatgpt.com"' })); }
add('no signature headers', req({ 'user-agent': 'Mozilla/5.0' }));
add('signed for another host', req(await sign(), { url: 'https://cronly.org/@alice/notes' }));
add('expired', req(await sign({ created: NOW - 600, expires: NOW - 1 })));
add('created too far in the future', req(await sign({ created: NOW + WEB_BOT_AUTH_SKEW_S + 1, expires: NOW + 300 })));
add('valid for more than a day', req(await sign({ created: NOW - 10, expires: NOW - 10 + WEB_BOT_AUTH_MAX_VALIDITY_S + 1 })));
add('an agent not on the known list', req(await sign({ agent: 'https://stranger.example', privateJwk: keys.stranger })));
add('a key not in the agent\'s directory', req(await sign({ privateJwk: keys.google })));
{ const h = await sign(); add('a signature without the web-bot-auth tag', req({ ...h, 'Signature-Input': h['Signature-Input'].replace('tag="web-bot-auth"', 'tag="other"') })); }
{ const h = await sign(); add('another algorithm', req({ ...h, 'Signature-Input': h['Signature-Input'].replace('alg="ed25519"', 'alg="rsa-pss-sha512"') })); }
add('signature-agent sent but not covered', req({ ...await sign({ components: ['@authority'] }), 'Signature-Agent': '"https://chatgpt.com"' }));
{ const h = await sign(); add('malformed Signature-Input', req({ ...h, 'Signature-Input': 'sig1=("@authority" "signature-agent";created=1' })); }
{ const h = await sign(); add('no keyid', req({ ...h, 'Signature-Input': h['Signature-Input'].replace(/;keyid="[^"]*"/, '') })); }
{ const h = await sign({ components: ['@authority', 'content-type', 'signature-agent'], headers: { 'content-type': 'text/plain' } }); delete h['content-type']; add('a covered header missing from the request', req(h)); }
{
  const h = await sign({ label: 'wba' });
  add('a second signature carries the web-bot-auth tag', req({ ...h, 'Signature-Input': `sig1=("@authority");created=${NOW};keyid="other";tag="site", ${h['Signature-Input']}`, Signature: `sig1=:AAAA:, ${h.Signature}` }));
}
{ const h = await sign(); add('tampered signature', req({ ...h, Signature: h.Signature.replace(/:(.)/, (_, c) => `:${c === 'A' ? 'B' : 'A'}`) })); }
{ const h = await sign(); add('Signature-Agent swapped after signing', req({ ...h, 'Signature-Agent': '"https://agent.bot.goog"' })); }

const verify = [];
for (const c of cases) {
  const result = await verifyWebBotAuth(c.request, { directories, now: c.now });
  verify.push({ ...c, expected: result.ok ? { ok: true, agent: result.agent, keyid: result.keyid, label: result.label, nonce: result.nonce } : { ok: false, reason: result.reason } });
}
const out = {
  description: 'Web Bot Auth (RFC 9421, the IETF web-bot-auth profile) verification vectors (STATUS B17, VX13/VX14). Keys are TEST-ONLY. Each case verifies `request` with `directories` at `now` against the known agents https://chatgpt.com and https://agent.bot.goog; https://stranger.example has a directory but is not a known agent.',
  max_validity_s: WEB_BOT_AUTH_MAX_VALIDITY_S,
  skew_s: WEB_BOT_AUTH_SKEW_S,
  keyids: { chatgpt: await ed25519Thumbprint(keys.chatgpt), google: await ed25519Thumbprint(keys.google) },
  directories,
  verify,
  test_only_private_keys: keys
};
writeFileSync(FILE, `${JSON.stringify(out, null, 2)}\n`);
console.log(verify.map(v => `${v.expected.ok ? 'ok  ' : v.expected.reason.padEnd(18)} ${v.name}`).join('\n'));
