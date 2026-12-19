// Post-deploy checks against the live site. No sign-in, no spending.
import { FIRST_PARTY } from '../src/services/first-party.js';

const origin = process.env.DBA_ORIGIN || 'https://devicebasedauth.org';
const failures = [];
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
// Right after `wrangler deploy` the edge can still serve the previous version for a while, so the
// checks that see a new deploy's bytes (its commit, new frame files, a catalog the registry seeds on
// its first request under the new code) retry before failing.
const check = async (name, fn, { tries = 1 } = {}) => {
  for (let attempt = 1; ; attempt++) {
    try { await fn(); console.log(`ok   ${name}`); return; } catch (error) {
      if (attempt < tries) { await sleep(10_000); continue; }
      failures.push(name); console.error(`FAIL ${name}: ${error.message}`); return;
    }
  }
};
const json = async path => { const r = await fetch(`${origin}${path}`); if (!r.ok) throw new Error(`${path} → ${r.status}`); return r.json(); };
await check('health and deployed commit', async () => { const h = await json('/health'); if (process.env.EXPECTED_GIT_SHA && h.git_sha !== process.env.EXPECTED_GIT_SHA) throw new Error(`git_sha ${h.git_sha}`); }, { tries: 12 });
await check('JWKS publishes only public keys', async () => { const j = await json('/.well-known/jwks.json'); if (!j.keys?.length || j.keys.some(k => k.d)) throw new Error('bad JWKS'); });
await check('OpenID configuration', async () => { const c = await json('/.well-known/openid-configuration'); if (c.issuer !== origin) throw new Error(c.issuer); });
for (const expected of FIRST_PARTY) await check(`audience ${expected.name}`, async () => {
  const audience = await json(`/api/v1/audiences/${expected.name}`);
  if (!audience.first_party || audience.namespace !== expected.namespace) throw new Error('wrong first-party namespace');
  if (audience.summary_url !== expected.summary_url) throw new Error('wrong summary_url');
  for (const entry of expected.catalog.filter(e => e.service)) if (!audience.catalog?.some(e => e.action === entry.action && e.service === true)) throw new Error(`service flag missing for ${entry.action}`);
  const actions = new Set(audience.catalog?.map(entry => entry.action));
  for (const entry of expected.catalog) if (!actions.has(entry.action)) throw new Error(`missing action ${entry.action}`);
  for (const uri of expected.redirect_uris) if (!audience.redirect_uris?.includes(uri)) throw new Error(`missing redirect ${uri}`);
}, { tries: 12 });
// The setup file each sibling publishes must match the catalog here, or the owner's next update would undo one of them.
for (const expected of FIRST_PARTY.filter(site => site.namespace !== 'dba')) await check(`setup file ${expected.name}`, async () => {
  const r = await fetch(`https://${expected.name}/.well-known/dba-audience.json`, { redirect: 'manual' });
  if (!r.ok) throw new Error(String(r.status));
  const file = await r.json();
  const entries = list => list.map(e => `${e.action} ${e.description}`).sort().join('\n');
  if (file.format !== 'dba-audience/1' || file.hostname !== expected.name || !file.accounts?.length) throw new Error('not a usable setup file');
  if (file.audience.namespace !== expected.namespace || file.audience.description !== expected.description) throw new Error('namespace or description differs');
  if (entries(file.audience.catalog) !== entries(expected.catalog)) throw new Error('catalog differs');
  if ([...file.audience.redirect_uris].sort().join() !== [...expected.redirect_uris].sort().join()) throw new Error('redirect URIs differ');
});
await check('quote', async () => { const q = await json('/api/v1/quote?op=issue'); if (!Number.isSafeInteger(q.quote_microdollars)) throw new Error('no quote'); });
await check('status list', async () => { const r = await fetch(`${origin}/status/v1/lists/0`); if (!r.ok || !(await r.text()).startsWith('ey')) throw new Error(String(r.status)); });
await check('local auth refused', async () => { const r = await fetch(`${origin}/api/v1/account`, { headers: { Authorization: 'LocalDev x' } }); if (r.status !== 401) throw new Error(String(r.status)); });
await check('home page', async () => { const r = await fetch(origin); if (!r.ok) throw new Error(String(r.status)); });
await check('only the frame document may be framed (spec/frame.md §2)', async () => {
  const home = await fetch(origin);
  if (!home.headers.get('content-security-policy')?.includes("frame-ancestors 'none'") || home.headers.get('x-frame-options') !== 'DENY') throw new Error('home page is frameable');
  const frame = await fetch(`${origin}/frame/v1/`);
  const csp = frame.headers.get('content-security-policy') || '';
  if (!frame.ok || !csp.includes('frame-ancestors *') || frame.headers.get('x-frame-options')) throw new Error('frame document headers');
  for (const audience of ['https://cronly.org', 'https://subetha.us']) if (!csp.includes(audience)) throw new Error(`connect-src lacks ${audience}`);
});
await check('frame files match frame/integrity.json', async () => {
  const integrity = await json('/frame/integrity.json');
  for (const [release, files] of Object.entries(integrity)) for (const [name, hash] of Object.entries(files)) {
    const bytes = await (await fetch(`${origin}/frame/${release}/${name}`)).arrayBuffer();
    const digest = `sha384-${Buffer.from(await crypto.subtle.digest('SHA-384', bytes)).toString('base64')}`;
    if (digest !== hash) throw new Error(`${release}/${name}`);
  }
}, { tries: 6 });
if (failures.length) process.exit(1);
