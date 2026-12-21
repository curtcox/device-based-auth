// What the sample checks (scripts/run-samples.mjs) and the docs examples (scripts/examples-harness.mjs)
// share: the local API as one of its owners, and sample services that run as Python processes.
import { spawn } from 'node:child_process';

/** Call the local server at `origin` as an owner: api(method, path, body, as) → the JSON, or throws with its code. */
export const localApi = (origin, owner) => async (method, path, body, as = owner) => {
  const response = await fetch(`${origin}${path}`, { method, headers: { Authorization: `LocalDev ${as}`, 'Content-Type': 'application/json' }, body: body && JSON.stringify(body) });
  const json = await response.json();
  if (!response.ok) throw new Error(`${method} ${path}: ${json.error} (${json.code})`);
  return json;
};

/**
 * Run a sample service written in Python, which prints its URL and key as one JSON line, and check
 * it with `check(service, output)` (→ { code, output }), where output() is what it has printed.
 */
export async function withPythonService({ file, root, origin }, check) {
  const child = spawn('python3', [file], { cwd: root, env: { ...process.env, DBA_ORIGIN: origin }, stdio: ['ignore', 'pipe', 'pipe'] });
  let output = '';
  const started = await new Promise(resolve => {
    const timer = setTimeout(() => resolve(null), 20_000);
    child.stdout.on('data', data => {
      const first = !output.includes('\n'); output += data;
      if (!first || !output.includes('\n')) return;
      clearTimeout(timer);
      try { resolve(JSON.parse(output.split('\n')[0])); } catch { resolve(null); }
    });
    child.stderr.on('data', data => { output += data; });
    child.on('exit', () => { clearTimeout(timer); resolve(null); });
  });
  if (!started) { child.kill(); return { code: 1, output: `the service did not start:\n${output}` }; }
  const result = await check({ url: started.url, publicJwk: started.public_jwk, close: () => child.kill() }, () => output);
  return { ...result, output: `${output.split('\n')[0]}\n${result.output}` };
}
