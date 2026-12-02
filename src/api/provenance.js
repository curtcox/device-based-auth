import { assert, readJson } from '../utils/errors.js';
import { rpc } from '../utils/rpc.js';
import { price } from '../utils/pricing.js';
import { randomId } from '../utils/ids.js';
import { canAccess } from '../auth/scopes.js';
import { activeSigner, issuerName } from '../services/issuer.js';
import { signProvenance } from '../../packages/verify/src/issuer.js';
import { validateProvenancePayload } from '../../packages/verify/src/provenance.js';

/** Scope that lets a credential ask for publisher-asserted provenance statements. */
export const PROVENANCE_SCOPE = 'provenance:sign';
export const SITE = /^(?=.{1,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/;

/**
 * The source a GitHub Actions workload credential proves (spec/credential.md §6c `wl.github`, which
 * DBA verified from GitHub's OIDC token at the exchange): a `github.actions` source asserted by
 * `workload`. Ids and the commit are GitHub's immutable values; `repository` is for display.
 */
function workloadSource(github) {
  const source = { kind: 'github.actions', asserted_by: 'workload' };
  for (const k of ['repository', 'repository_id', 'sha', 'ref', 'workflow_ref', 'run_id']) source[k] = typeof github[k] === 'string' ? github[k] : String(github[k] ?? '');
  return source;
}

/**
 * POST /api/v1/provenance (STATUS B17 VX12, spec/provenance.md §4): a signed statement that the
 * caller's account published content with this hash on `site`. Two callers:
 * - a credential holding provenance:sign gives `source`; DBA checks its format only, so the
 *   statement is `asserted_by: "publisher"`;
 * - a GitHub Actions workload credential (with its DPoP proof) gives no source: DBA takes it from
 *   the credential's verified `wl.github` claim (`asserted_by: "workload"`), for one of the
 *   credential's own audiences.
 * Nothing is stored; the site keeps the statement.
 */
export async function provenanceStatement(request, env, auth) {
  const body = await readJson(request);
  assert(typeof body.site === 'string' && SITE.test(body.site), 'invalid_site', 'site must be the domain the content is published on, e.g. hashbin.org');
  const wl = auth.device?.payload?.wl;
  let source;
  if (wl) {
    assert(wl.github && typeof wl.github === 'object', 'invalid_provenance', 'Only GitHub Actions workload credentials prove a source', 400);
    assert(body.source === undefined, 'invalid_provenance', 'A workload credential proves its own source; leave source out', 400);
    assert(Array.isArray(auth.device.payload.aud) && auth.device.payload.aud.includes(body.site), 'wrong_audience', `This workload credential is not for ${body.site}`, 403);
    source = workloadSource(wl.github);
  } else {
    assert(canAccess(auth, PROVENANCE_SCOPE), 'insufficient_scope', `Credential does not allow this operation (scope ${PROVENANCE_SCOPE})`, 403);
    assert(body.source?.asserted_by === undefined || body.source.asserted_by === 'publisher', 'invalid_provenance', 'Statements made from this route are asserted by the publisher; leave asserted_by out');
    source = { ...body.source, asserted_by: 'publisher' };
  }
  const payload = { iss: issuerName(env), aud: body.site, sub: auth.account, jti: randomId('prv'), iat: Math.floor(Date.now() / 1000), content: body.content, source };
  const problems = validateProvenancePayload(payload);
  assert(!problems.length, 'invalid_provenance', problems.join('; '), 400, { problems });
  const charged = await rpc(env.ACCOUNTS, auth.account, 'charge', { kind: 'provenance_sign', amount: price('provenance_sign'), aggregate: true });
  const statement = await signProvenance(payload, await activeSigner(env));
  return { statement, payload, cost_microdollars: charged.charged, balance_microdollars: charged.balance_microdollars };
}
