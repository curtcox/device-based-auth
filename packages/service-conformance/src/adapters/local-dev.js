// The setup adapter for a service in local mode (spec/service-conformance.md §3): an owner's
// session is `Authorization: LocalDev <name>`, and money comes from POST /api/v1/dev/deposit
// (which needs a local tally, or the fake one in scripts/fake-tally-server.mjs). Another
// implementation can offer the same two hooks in its test mode, or pass its own adapter.

/**
 * @param {{ operator?: string }} [options] the account that registered the first-party audiences
 *   (the reference's OPERATOR_ACCOUNT; `operator` in wrangler.local.toml and the tests)
 * @returns {{ name: string, owner: Function, fund: Function, siteName: Function, audienceOperator: Function }}
 */
export function localDevAdapter({ operator = 'operator' } = {}) {
  return {
    name: 'local-dev',
    /** A signed-in owner of a new account named `name`. */
    async owner(ctx, name) { return { authorization: `LocalDev ${name}` }; },
    /** The registered operator of a first-party audience such as hashbin.org (service circles). */
    async audienceOperator(_ctx, _audience) { return { name: operator, authorization: `LocalDev ${operator}` }; },
    /** A domain any account may register as a site without proving it, for the rest.principals cases. */
    async siteName(_ctx, label) { return `${label}.localhost`; },
    /** Add `microdollars` of DBA allowance to the owner's account. */
    async fund(ctx, owner, microdollars) {
      const response = await ctx.call('POST', '/api/v1/dev/deposit', { auth: owner.authorization, body: { amount_microdollars: microdollars } });
      if (response.status !== 200) throw new Error(`local-dev adapter: POST /api/v1/dev/deposit answered ${response.status} ${JSON.stringify(response.body)}`);
    }
  };
}
