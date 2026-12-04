// why: Clients that speak X.509 (mutual TLS, OS keychains) trust this CA to check the certificates DBA issues for device keys.
export async function run(ctx) {
  const response = await ctx.fetch(`${ctx.sites.dba}/.well-known/dba-ca.pem`);
  const pem = await response.text();
  const certificates = pem.match(/-----BEGIN CERTIFICATE-----/g) || [];
  ctx.log(`${response.status}: ${certificates.length} PEM certificate(s); save the file and add it to the client's trust store.`);
}
