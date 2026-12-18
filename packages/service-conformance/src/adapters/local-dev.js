// The setup adapter for a service in local mode (spec/service-conformance.md §3): an owner's
// session is `Authorization: LocalDev <name>`, and money comes from POST /api/v1/dev/deposit
// (which needs a local tally, or the fake one in scripts/fake-tally-server.mjs). Another
// implementation can offer the same two hooks in its test mode, or pass its own adapter.

/** @returns {{ name: string, owner: Function, fund: Function }} */
export function localDevAdapter() {
  return {
    name: 'local-dev',
    /** A signed-in owner of a new account named `name`. */
    async owner(ctx, name) { return { authorization: `LocalDev ${name}` }; },
    /** Add `microdollars` of DBA allowance to the owner's account. */
    async fund(ctx, owner, microdollars) {
      const response = await ctx.call('POST', '/api/v1/dev/deposit', { auth: owner.authorization, body: { amount_microdollars: microdollars } });
      if (response.status !== 200) throw new Error(`local-dev adapter: POST /api/v1/dev/deposit answered ${response.status} ${JSON.stringify(response.body)}`);
    }
  };
}
