# Architecture hygiene: one declaration per behaviour, and checks that keep it so

Task: `^arch-hygiene` in [TASKS.md](../TASKS.md). Written 2026-12-20 from a review of the code
(session question: "is the architecture DRY and declarative, and robust against patching single
problems with special cases?").

## Where it stands

A1 is done (2026-12-20): every area exports a handler map beside its routes (name → `(route, request, env, auth)`), `HANDLERS` in `src/index.js` merges them, and `src/index.test.js` checks that every route resolves and every handler is used. `handleProviderPlatform` still branches on handler and method inside one area; A2 can fold it into route attributes. The d37 price check now runs in the pipeline for every route. A4 is done (2026-12-20): `src/utils/time.js` holds the units (ms, and `_SECONDS` for JWT/HTTP fields), `src/utils/limits.js` the request limits, dev-credit cap and daily cron hour; a parser-based codemod replaced ~240 duration literals and 11 local copies, and `src/utils/time.test.js` refuses them coming back until B3's lint replaces it. Not converted: bare second multiples (`300`, `900`, `* 1000` conversions), which B3 should judge. B1 is done (2026-12-20): results and the chosen set are in [docs/ops/build-guards.md](../docs/ops/build-guards.md#architecture-hygiene-arch-hygiene-b1). In short: ESLint `no-restricted-syntax` (B2), a local duration-literal rule and jscpd (B3), `no-restricted-imports` (B4), the built-in complexity and size rules with one ratchet file (B5), and a test of `rpc` operation names (A5); sonarjs, `no-magic-numbers`, dependency-cruiser and `tsc --checkJs` were tried and rejected there. B2 and B4 are done (2026-12-20): the rules are in `.eslintrc.cjs`, `npm run lint` runs `scripts/lint.mjs`, and B2's 52 existing cases sit in `scripts/lint-baseline.json` for A2/A3 to remove (lower it with `npm run lint -- --update-baseline`); B4 started at zero. B5 adds its rules to `CHECKS` in `scripts/lint-ratchet.mjs` and records them with `--write-baseline`. A2 is done (2026-12-20): the pipeline, `requireDashboardUnlocked`, dry-run quotes, revoke, domain proof, Graph lifecycle and the provider-platform dispatcher read route attributes (listed above `API_ROUTES`); the cost/balance headers come from one `moneyHeaders`; the `joined`/`app-budget-check` read exemption was dead (both routes are billable) and went. Only the OpenAPI generator (A3) still compares handler names: 34 cases in `scripts/lint-baseline.json`. Handlers that branch on their own path inside one area (`circles`, `namedLists`) are left; they are not name checks. A3 is done (2026-12-20): summaries are maps keyed by handler name (looked up, never compared), with per-route variation inside an entry; query parameters (`query`) and `bodyOptional` are route attributes; the service-circle routes got their own handlers (which also removed `circles()`'s path checks for them); `frontend/openapi.json` is byte-identical, and the dead `checkout` body went. The B2 baseline is now zero. A5 is done (2026-12-20): `src/durable-objects/account/operations.js` declares all 237 operations by owning group (52 groups, five with none); `account-do.js` refuses to load when a group's `op_*` methods differ from it, and `src/account-operations.test.js` fails for any `rpc(env.ACCOUNTS, …)` name not declared or spelled differently (all calls are literals or a conditional of literals). Callers keep string names rather than imported constants: the test catches a typo without touching 358 call sites. Imports of account internals from outside were already removed with B4. A6 is done (2026-12-20): AGENTS.md Conventions states the rules (route attributes, declared AccountDO operations, module boundaries, constants, splitting at a concept), each naming the check that enforces it; B3 and B5 add theirs when they land. B5 is done (2026-12-20): the five built-in rules at the B1 limits apply outside tests, `test-utils/` and `src/vendor/`; the ratchet weighs each message by how far its function is over (`excess` in `scripts/lint-ratchet.mjs`), so an over-limit function that grows fails, not only a new one. Baseline at adoption: complexity 1448, statements 709, lines 610, depth 5, params 12 (excess units, across src, packages, scripts and frontend/js). B3 is done (2026-12-20): a local plugin (`scripts/eslint-plugin-dba`, installed as `file:`) has `duration-literal` (literals and products of literals that make whole minutes, hours, days or weeks in ms, or hours and days written as seconds, plus copies of the unit names) and `money-literal` (a non-zero number given to a field or variable named for money), both on `src/` outside tests, vendor and the time/policy modules; both start at zero, and `src/utils/time.test.js` lost its text guard. Bare second multiples (`300`, `900`) are not flagged: they are seconds for HTTP and JWT fields, and flagging every 60-divisible number was noise. jscpd 5.4.4 (pinned) runs inside `npm run lint` over tracked JS in src, packages, scripts and frontend/js, skipping tests, fakes, vendored and generated files; 1412 duplicated lines in 67 files at adoption (each clone counts on both sides), ratcheted per file as `duplication`. Packages and frontend are not held to the time rule: they cannot import `src/utils/time.js`. B6 is done (2026-12-20): `deploy.yml` runs the same gate as CI's verify job before `wrangler deploy` (file sizes, lint with jscpd and the ratchet, price ceiling, tests; it had lacked file sizes and the price ceiling), `scripts/workflow-gates.test.js` fails when the two differ, and `npm run lint` writes a table of each ratcheted check against its baseline to the step summary of both workflows. `^unused-exports` is done (2026-12-20): `scripts/unused-exports.mjs` (no dependency; knip was not added) resolves every relative import, re-export, namespace and literal dynamic import in the repository and lists `src/` exports nothing imports; 216 at the start. All lost their `export`; six were dead and went (`isAccessToken`, `EVENT_BATCH` with its comment describing a split nothing does, `isFirstPartySite`, three imports). Doing so exposed `hasControlChar` and proxy-path cleaning pasted into the GitHub, Google and Microsoft adapters, now `src/providers/platform/proxy-path.js` (duplication 1412 → 1360). `scripts/unused-exports.test.js` keeps it at zero. The plan is complete. Part A fixes what the review found; part B finds and adds tools that would have
caught it, so it cannot come back. Do B1 (the survey) before adding any tool in B2–B6, together with `^push-lessons-tools` (a survey of the same kind for the sibling-push problems): record both in the same `docs/ops` page and share one lint and CI setup. Task titles in TASKS.md are short (it is near its size limit); the detail is here. and land
each fix in A with its check from B where one exists, so the check starts at zero violations
instead of a baseline.

## What the review found

Already sound, and the model to follow: the `API_ROUTES` table and its undeclared-route test;
rates in `src/utils/cost-policy.js` and prices in `src/utils/pricing.js`, with
`src/cost-counts.test.js` measuring what handlers really do; one evaluator (`packages/verify`)
held to `spec/vectors/`; generated files checked for drift; the file-size ratchet.

Where behaviour is procedural, repeated, or keyed on names:

1. **Routes are declared twice.** `API_ROUTES` maps a route to a handler *string*, and a ~100-case
   `switch` in `handle()` (`src/index.js`) maps the string to a function. Some areas have their own
   dispatchers (`VENDOR_HANDLERS`, `audienceRoute`, `GATE_ROUTES`…): two styles.
2. **Per-route behaviour keyed on handler names and paths in the pipeline** (`fetch()` in
   `src/index.js`): `recovery: route.handler === 'renew'`; `['joined', 'app-budget-check']` exempt
   from read metering; `route.handler === 'circles'` picks a read budget; `path === '/mcp'` for
   CORS and `WWW-Authenticate`; `requireDashboardUnlocked(auth, route.handler)` against
   `OPEN_OUTSIDE_NETWORK` / `UNLOCKED_WHILE_GATED` in `src/auth/scopes.js`; `route.handler ===
   'provider-watch-lifecycle'` in `src/providers/platform/watches.js`.
3. **OpenAPI by handler name.** `src/services/openapi.js` keeps `BROKER_HANDLERS`, ~15
   `route.handler === …` branches, path-specific request bodies and per-handler query parameters;
   `openapi-broker-summaries.js` is a chain of the same.
4. **Logic and constants inline in the dispatcher**: `dev-deposit`, `quote`, the `public-config`
   object; request limits `300`/`120`; the $100 dev-credit cap; the 02:00 UTC daily hour; the
   cost/balance headers built twice (dry run and normal answer).
5. **Time units scattered**: ~80 inline millisecond literals in `src/`, and 10 files each defining
   their own `DAY`/`HOUR`/`MINUTE`.
6. **AccountDO has no declared operation list.** 51 groups are copied onto one prototype and share
   state through `this`; 462 `rpc(env.X, id, 'op-name')` call sites name operations by string.
   Several `src/api/*` and `src/services/*` modules import `src/durable-objects/account/*`
   directly instead of going through `rpc`.
7. **Splitting by size, not by concept.** The file-size limit is met by splitting (e.g.
   `cost-policy-*.js`, seven `openapi-*summaries*.js`); nothing says where the seams belong.

## Part A: fixes

- **A1 Route entries carry their handler.** Each entry (or each area's route list) names its
  handler function; `handle()`'s switch goes. Inline handlers (`dev-deposit`, `quote`,
  `public-config`, `health`, `jwks`, `dpop-nonce`…) move to `src/api/` modules. Keep the
  undeclared-route test; add one that every route resolves to a function.
- **A2 Per-route behaviour is a route attribute.** Replace every handler-name or path check in the
  pipeline with fields on the route: e.g. `auth: { recovery: true }`, `meteredRead: false`,
  `readBudget`, `dashboard: 'open-outside-network' | 'unlocked-while-gated'`, `cors: 'always'`,
  `wwwAuthenticate: 'oauth-resource'`. `requireDashboardUnlocked` reads the route, not a set of
  names. One function builds the cost/balance headers.
- **A3 OpenAPI from route metadata.** Summary, query parameters and request body live on the route
  (or in a schema map keyed by the route object, not by handler string); `openapi.js` has no
  `route.handler` comparisons. `frontend/openapi.json` must not change except where it was wrong.
- **A4 Limits and time units in one place.** A `src/utils/time.js` (or similar) with `SECOND`,
  `MINUTE`, `HOUR`, `DAY`; a policy module (beside `cost-policy.js`) for request limits, the
  dev-credit cap and cron hours. Replace inline literals and the local `DAY`/`HOUR` copies.
- **A5 AccountDO's operations are declared.** One list of operation names (with the group that
  owns each), checked at load; `rpc` callers use names from it so a typo fails a test, not a
  request. `src/api` and `src/services` reach account code only through `rpc` (or a declared
  shared module such as `account/shared.js`); move what they import today.
- **A6 Write the rule down.** AGENTS.md Conventions: "Per-route behaviour is a route attribute;
  never branch on a handler name or path outside the route table. Constants live in the policy
  and time modules. Split a file at a concept, not at a size." Name the checks from part B.

## Part B: tools in build and release

Each check runs in `npm run lint` or `npm test` (so the pre-push hook and `ci.yml` run it) and in
the deploy workflow before release. A check that starts with existing violations uses a ratchet
like `scripts/file-size-baseline.json`: counts may only fall, and AGENTS.md's rule against
raising baselines applies.

- **B1 Survey.** Evaluate candidate tools against the seven findings above: which would have
  flagged each, at what false-positive rate, and their cost in CI time and dependencies. Candidates
  to try: ESLint `no-restricted-syntax` selectors and a small local plugin; `no-magic-numbers`
  scoped to `src/`; `complexity` / `max-statements` / `eslint-plugin-sonarjs` (cognitive
  complexity, duplicate strings, identical branches); `jscpd` (copy-paste); `dependency-cruiser`
  or `eslint-plugin-boundaries` (module barriers); `knip` (unused exports and files); a
  type check with `tsc --checkJs` over the JSDoc. Done: results in `docs/ops/build-guards.md`.
- **B2 Name-keyed branching.** A lint rule (custom or `no-restricted-syntax`) refusing comparisons
  of `route.handler` / `.handler` and of request paths outside the route modules; ratcheted until
  A1–A3 finish, then zero.
- **B3 Magic numbers and duplicated constants.** Refuse inline time and money literals outside the
  policy/time modules; a duplication check (`jscpd` or similar) with a threshold.
- **B4 Module boundaries.** Declared layer rules: `src/api` → `src/services`, `src/utils`,
  `src/auth`, and `rpc` only into Durable Objects; no imports of `src/durable-objects/account/*`
  from outside it; `packages/*` never import `src/`.
- **B5 Complexity ratchet.** Per-function complexity and length limits with a shrinking baseline,
  so a growing `switch` or pipeline function fails instead of passing.
- **B6 Release gate and report.** The deploy workflow runs the same checks before
  `wrangler deploy`; a short report of ratchet counts in the CI summary so a rise is visible.
