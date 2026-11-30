import { assert, readJson } from '../utils/errors.js';
import { rpc } from '../utils/rpc.js';
import { price } from '../utils/pricing.js';
import { randomId } from '../utils/ids.js';
import { activeSigner, issuerName } from '../services/issuer.js';
import { signProvenance } from '../../packages/verify/src/issuer.js';
import { validateProvenancePayload } from '../../packages/verify/src/provenance.js';

/** Scope that lets a credential ask for provenance statements. */
export const PROVENANCE_SCOPE = 'provenance:sign';
const SITE = /^(?=.{1,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/;

/**
 * POST /api/v1/provenance (STATUS B17 VX12, spec/provenance.md): a signed statement that the
 * caller's account published content with this hash on `site`, from `source`. DBA checks the
 * format, not the source: every statement made here is `asserted_by: "publisher"`. The `proxy`
 * and `workload` forms come from DBA's own fetches and workload exchanges when those paths sign
 * statements. Nothing is stored; the site keeps the statement.
 */
export async function provenanceStatement(request, env, auth) {
  const body = await readJson(request);
  assert(typeof body.site === 'string' && SITE.test(body.site), 'invalid_site', 'site must be the domain the content is published on, e.g. hashbin.org');
  assert(body.source?.asserted_by === undefined || body.source.asserted_by === 'publisher', 'invalid_provenance', 'Statements made from this route are asserted by the publisher; leave asserted_by out');
  const payload = { iss: issuerName(env), aud: body.site, sub: auth.account, jti: randomId('prv'), iat: Math.floor(Date.now() / 1000), content: body.content, source: { ...body.source, asserted_by: 'publisher' } };
  const problems = validateProvenancePayload(payload);
  assert(!problems.length, 'invalid_provenance', problems.join('; '), 400, { problems });
  const charged = await rpc(env.ACCOUNTS, auth.account, 'charge', { kind: 'provenance_sign', amount: price('provenance_sign'), aggregate: true });
  const statement = await signProvenance(payload, await activeSigner(env));
  return { statement, payload, cost_microdollars: charged.charged, balance_microdollars: charged.balance_microdollars };
}
