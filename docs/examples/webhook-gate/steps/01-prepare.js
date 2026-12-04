// why: Put your own service's https URL and its public key here. The key made below is only a stand-in, and its private half is thrown away.
export async function run(ctx) {
  const pair = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify']);
  const { kty, crv, x, y } = await crypto.subtle.exportKey('jwk', pair.publicKey);
  ctx.state.gate = { label: 'Docs example approval service', url: 'https://approvals.example.com/dba', public_jwk: { kty, crv, x, y } };
  ctx.log(`Approval service "${ctx.state.gate.label}" at ${ctx.state.gate.url}, answers late with a ${crv} key`);
}
