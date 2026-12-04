// why: The app's new key signs the request, so the credential the owner approves is bound to that key; its private half never leaves the app.
export async function run(ctx) {
  const manifest = {
    dba_app: 1, name: 'Doorbell example', origins: ['https://doorbell.example'], purpose: 'Store each ring and notify its owner.',
    grants: [
      { aud: 'hashbin.org', actions: ['hashbin:content:write'], budget_usd_per_month: 1 },
      { aud: 'subetha.us', actions: ['subetha:publish'], resources: ['@me/doorbell_*'], budget_usd_per_month: 1 }
    ],
    budget_usd_per_month: 1
  };
  const pair = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, false, ['sign', 'verify']);
  const { kty, crv, x, y } = await crypto.subtle.exportKey('jwk', pair.publicKey);
  const base64url = bytes => btoa(String.fromCharCode(...bytes)).replaceAll('+', '-').replaceAll('/', '_').replaceAll('=', '');
  const part = value => base64url(new TextEncoder().encode(JSON.stringify(value)));
  const header = { alg: 'ES256', typ: 'dba-enroll+jwt', jwk: { kty, crv, x, y } };
  const payload = { iat: Math.floor(Date.now() / 1000), manifest, requested_by: manifest.origins[0], device: { name: 'Doorbell example', kind: 'server' } };
  const input = `${part(header)}.${part(payload)}`;
  const signature = new Uint8Array(await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, pair.privateKey, new TextEncoder().encode(input)));
  const response = await ctx.fetch(`${ctx.sites.dba}/api/v1/enrollments`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ request: `${input}.${base64url(signature)}` })
  });
  ctx.state.started = await response.json();
  ctx.log(`Enrollment started; the owner approves at ${new URL(ctx.state.started.approval_url).pathname} within ${ctx.state.started.expires_in / 60} minutes`);
}
