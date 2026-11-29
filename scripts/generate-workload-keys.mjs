// Prints a WORKLOAD_KEYS value for the workload issuer (STATUS B17 VX2, docs/ops/deployment.md §2):
// one ES256 key and one RS256 key (Entra trusts only RS256 federated issuers). Usage:
//   node scripts/generate-workload-keys.mjs wl-2026-12 > workload-keys.json   (keep it out of the repo)
// Rotation: add new entries FIRST and mark the old ones "retired": true; they stay in the JWKS
// (vendors refetch it) for at least a day, then remove them. Keep the JWKS under 8 keys (Google's
// limit for uploaded JWKS) and well under Entra's 100.
const prefix = process.argv[2] || `wl-${new Date().toISOString().slice(0, 7)}`;
const keys = [];
for (const [alg, spec] of [['ES256', { name: 'ECDSA', namedCurve: 'P-256' }], ['RS256', { name: 'RSASSA-PKCS1-v1_5', modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: 'SHA-256' }]]) {
  const pair = await crypto.subtle.generateKey(spec, true, ['sign', 'verify']);
  const { key_ops: _ops, ext: _ext, alg: _alg, ...jwk } = await crypto.subtle.exportKey('jwk', pair.privateKey);
  keys.push({ kid: `${prefix}-${alg.toLowerCase()}`, alg, jwk });
}
console.log(JSON.stringify(keys));
