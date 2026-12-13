// The address-webhook samples' checks (task B10 N6/N9), for scripts/run-samples.mjs: the Node and
// Python address services, each registered as an address gate and asked through /authorize.
import { spawn } from 'node:child_process';
import { enrollDevice, signedRequest } from '../docs/samples/device.mjs';

/** { node, python } sample runners, given the harness's ORIGIN, ROOT, api and approve. */
export function addressSamples({ ORIGIN, ROOT, api, approve }) {
  async function node() {
  const { startAddressService } = await import('../docs/samples/address-webhook.mjs');
  const service = await startAddressService({ origin: ORIGIN, allow: check => check.addr.startsWith('203.0.113.') });
  return checkAddressService({ ...service, asked: () => service.seen.length }, 'Sample address service');
}

/** The same address service in Python: it prints its URL and key, then {"asked": addr} per check. */
  async function python() {
  const child = spawn('python3', ['docs/samples/address_webhook.py'], { cwd: ROOT, env: { ...process.env, DBA_ORIGIN: ORIGIN }, stdio: ['ignore', 'pipe', 'pipe'] });
  let output = '';
  const started = await new Promise(resolve => {
    const timer = setTimeout(() => resolve(null), 20_000);
    child.stdout.on('data', data => { const first = !output.includes('\n'); output += data; if (first && output.includes('\n')) { clearTimeout(timer); try { resolve(JSON.parse(output.split('\n')[0])); } catch { resolve(null); } } });
    child.stderr.on('data', data => { output += data; });
    child.on('exit', () => { clearTimeout(timer); resolve(null); });
  });
  if (!started) { child.kill(); return { code: 1, output: `the service did not start:\n${output}` }; }
  const asked = () => output.split('\n').filter(line => line.startsWith('{"asked"')).length;
  const result = await checkAddressService({ url: started.url, publicJwk: started.public_jwk, asked, close: () => child.kill() }, 'Sample Python address service');
  return { ...result, output: `${output.split('\n')[0]}\n${result.output}` };
}

/**
 * Register an address service as a webhook gate (purpose address), enroll a device whose grant
 * allows one range inline and asks the service for others, and check hashbin.org's online
 * decisions: the inline range without asking, allowed then cached, refused, and refused once the
 * service is gone.
 */
  async function checkAddressService(service, label) {
  const lines = []; let ok = true;
  const check = (label, pass, detail) => { ok &&= pass; lines.push(`${pass ? 'ok  ' : 'FAIL'} ${label}: ${detail}`); };
  try {
    const gate = await api('POST', '/api/v1/gates', { kind: 'webhook', purpose: 'address', label, url: service.url, public_jwk: service.publicJwk });
    const device = await enrollDevice({ origin: ORIGIN, aud: ['hashbin.org'], grants: [{ actions: ['hashbin:content:write'], net: { client: { addresses: { cidrs: ['198.51.100.0/24'], webhook: gate.id } } } }], name: 'address sample', onApprovalUrl: url => approve(new URL(url).hash.slice(1)) });
    await api('POST', '/api/v1/dev/deposit', { amount_microdollars: 1_000_000 }, 'operator');
    const key = await api('POST', '/api/v1/keys', { name: 'address sample verifier', scopes: ['authorize'] }, 'operator');
    const ask = async ip => {
      const request = await signedRequest(device, 'POST', 'https://hashbin.org/api/content');
      const response = await fetch(`${ORIGIN}/api/v1/authorize`, { method: 'POST', headers: { Authorization: `ApiKey ${key.secret}`, 'Content-Type': 'application/json' }, body: JSON.stringify({ credential: device.credential, proof: request.headers.get('DPoP'), request: { method: 'POST', url: request.url }, audience: 'hashbin.org', action: 'hashbin:content:write', context: { network: { ip } } }) });
      return response.json();
    };
    const inline = await ask('198.51.100.7');
    check('allows the inline range without asking', inline.allow === true && service.asked() === 0, JSON.stringify({ allow: inline.allow, asked: service.asked() }));
    const allowed = await ask('203.0.113.9'); const again = await ask('203.0.113.9');
    check('allows what the service allows, then from the cache', allowed.allow === true && again.allow === true && service.asked() === 1, JSON.stringify({ allow: [allowed.allow, again.allow], asked: service.asked() }));
    const refused = await ask('192.0.2.1');
    check('refuses what the service refuses', refused.allow === false, refused.code);
    service.close();
    await new Promise(resolve => setTimeout(resolve, 200));
    const gone = await ask('203.0.113.10');
    check('refuses when the service cannot be reached', gone.allow === false, gone.code);
  } finally { service.close(); }
  return { code: ok ? 0 : 1, output: `${lines.join('\n')}\n` };
}

  return { node, python };
}
