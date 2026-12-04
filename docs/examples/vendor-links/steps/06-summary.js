// why: What a vendor's federation rule needs: the issuer, one exact subject per link, and the audience the vendor names.
export async function run(ctx) {
  const issuer = ctx.state.issuer;
  ctx.log(`Issuer ${issuer.issuer}, signing with ${issuer.id_token_signing_alg_values_supported.join(' or ')}`);
  ctx.show('table', ctx.state.keys.keys.map(key => ({ kid: key.kid, alg: key.alg, type: key.kty })));
  const links = ctx.state.links.items;
  if (!links.length) ctx.log('No provider links yet. Each link gets its own subject (dba:acct:<account>:link:<id>); a rule that accepts any other subject is refused.');
  else ctx.show('table', links.map(link => ({ link: link.name, vendor: link.provider, status: link.status, subject: link.subject, cap: link.monthly_cap_microdollars ?? 'none' })));
}
