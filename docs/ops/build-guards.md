# Build and release guards (^push-lessons)

What went wrong while landing device principals across four repositories on 2026-12-20, the
tools that could have flagged each problem, and the ones chosen. The tasks are in
[TASKS.md](../../TASKS.md) under `^push-lessons`.

## What went wrong

| # | Problem | How it showed |
|---|---------|---------------|
| 1 | Sibling changes were made in clones of the owner's local checkouts. One clone carried the owner's unpushed commit, and a rebase made it look like part of the change. | Noticed by reading `git log` before pushing (cronly `27aafb4`). |
| 2 | Pushing to those clones' `origin` was refused: it was a local checkout with `main` checked out. | `remote rejected … branch is currently checked out` |
| 3 | DBA's change landed first, so CI's joined-stack job, which pins older sibling commits, failed until the siblings were pushed and the pins bumped. | joined-stack red from `10ea512e` to `c6d49bba` |
| 4 | dev-joined skipped the device-to-device check, rather than failing, when the pinned SubEtha lacked the feature. | `device-to-device: skipped` in a run CI counted as a pass apart from the examples |
| 5 | `dba message send --body -` used an asynchronous read of file descriptor 0, which fails on a pipe. It shipped. | Found while writing the device-to-device example |
| 6 | A sample's child process (`dba peer listen`) outlived the sample, held its output pipe open, and hung the run until the harness's timeout, which killed only the sample itself. | A sample run that never finished |
| 7 | The Mac slept during long local checks; timeouts then fired on waking. | 5 false e2e failures; 60 s timeouts reporting 7–16 minutes |

## Candidates

| Problem | Candidates | Chosen |
|---------|-----------|--------|
| 1, 2 | Clone siblings from GitHub only, with a script; a push guard that lists the commits not on GitHub `main` and refuses more than the pusher says it made; branch protection with pull requests (rejected: the owner works on `main` without review, AGENTS.md); signed commits (rejected: does not tell one of the owner's commits from another) | `scripts/sibling.mjs` `clone` and `push --expect N` (^sibling-clean-clone, ^push-guard) |
| 3 | A documented order (siblings first, then pins); a CI check that every pin is on its sibling's GitHub `main`; a scheduled run against sibling `main`; Renovate's git-refs updates for the pins (rejected: it would move pins without the joined check passing first) | The order in [joined-local.md](joined-local.md), `sibling.mjs pin`, which refuses a commit not on GitHub `main`, and a nightly joined run against sibling `main` that also reports lagging pins (^pin-ordering, ^pins-nightly) |
| 4 | A strict mode, as `DBA_SAMPLES_STRICT` does for samples | `--strict` (or `DBA_JOINED_STRICT=1`), set in CI (^joined-strict) |
| 5 | An ESLint `no-restricted-syntax` rule; a real-process test for every option that reads `-` | Both (^stdin-lint) |
| 6 | Run each sample in its own process group and kill the group; report processes left in the group; `why-is-node-running` (rejected: in-process handles only); a per-test-file check for child processes left behind | Process groups in the sample runner, and a Vitest setup file that fails a test file which leaves child processes (^samples-reap, ^leftover-procs) |
| 7 | `caffeinate -i` (macOS) or `systemd-inhibit` (Linux) around long checks; detect a suspend by comparing the wall clock with the monotonic clock, which stops during sleep | `scripts/awake.mjs` wraps the long npm scripts and reports any sleep it saw (^checks-awake) |

Also considered: actionlint for the workflow files (it checked the reusable joined workflow when it
was written; not in CI yet), and a pre-push hook that runs the whole unit suite (rejected: CI runs
it, and the hook would make every small push wait half a minute).

## Using them

- Change a sibling: `node scripts/sibling.mjs clone cronly` (prints the directory), commit there,
  then `node scripts/sibling.mjs push DIR --expect 1`, then `node scripts/sibling.mjs pin cronly DIR`
  to move its CI pin. See [joined-local.md](joined-local.md#changing-a-sibling).
- `npm run test:joined -- --strict` fails when a check would be skipped.
- `npm run test:e2e`, `test:samples`, `test:examples`, `test:conformance` and `test:joined` keep
  the machine awake and say so when it slept anyway.

## Architecture hygiene (^arch-hygiene, B1)

Survey for [done/architecture_hygiene.md](../../done/architecture_hygiene.md), measured on `src/`
(302 files, tests excluded) on 2026-12-20, after A1 and A4 landed. Findings are numbered as in
that plan: 1 routes declared twice, 2 per-route behaviour keyed on names, 3 OpenAPI by handler
name, 4 logic and constants in the dispatcher, 5 scattered time units, 6 AccountDO operations
named by string, 7 splitting by size, not concept. Times are wall clock on the owner's Mac.

| Tool | Findings it flags | Hits today | False positives | Cost | Verdict |
|------|------------------|-----------|-----------------|------|---------|
| ESLint `no-restricted-syntax`: `.handler` in `===`/`!==`, `switch (….handler)`, `includes`/`has(….handler)` | 1, 2, 3 | 46 + 1 + 3 (`src/api/dry-run.js`, `openapi*.js`, `credentials.js`, `audiences.js`, `index.js`, `platform/watches.js`, `provider-platform.js`) | None outside the lookup in `HANDLERS`, which the rule exempts | No dependency; no measurable time | **Chosen** (B2) |
| Same, for literal request paths (`path === '/mcp'`) | 2 | 10 | 8 compare vendor or OIDC URLs, not requests | — | Rejected; A2 removes the two real ones in `src/index.js` |
| ESLint `no-magic-numbers` | 4, 5 | 2,981 in 251 files | Most: HTTP statuses (`403` ×196, `409` ×186…), sizes, `1000` conversions | — | Rejected |
| A local ESLint rule: a product of number literals equal to a time unit (the A4 codemod's test) | 5 | 0 (A4) | None in the codemod's review; byte, character and money limits of the same value are told apart by an allow list | ~60 lines, no dependency | **Chosen** (B3); replaces `src/utils/time.test.js` |
| `complexity` 20, `max-statements` 40, `max-lines-per-function` 80, `max-depth` 4, `max-params` 6 (built in) | 1, 2, 4 | 70, 30, 13, 5, 8 functions; `fetch()` in `src/index.js` scores 57 | Long declarative tables are not flagged (they are not functions) | No dependency | **Chosen** (B5), with a ratchet |
| `eslint-plugin-sonarjs` 1.0.4: cognitive complexity 25, duplicate strings, identical functions or branches, nested templates | 2, 4 | 68 / 71 / 0 / 54 | Cognitive complexity repeats `complexity` (same functions); duplicate strings are route paths and handler names; nested templates are style | 1 package | Rejected: no signal the built-ins miss |
| `jscpd` 4.3 (min 70 tokens) | 4, 7 | 41 clones, 346 lines (0.98%); the broker family (`broker*.js`) holds the largest, then address/named lists, joined/joined-events, mcp-events/tasks | Few: each clone read was real | 116 packages; 4 s | **Chosen** (B3), pinned exactly, clone count ratcheted |
| `dependency-cruiser` 16 with layer rules | 6, 7 | `account/*` imported from outside: 6 (`api/authorize`, `api/change-requests`, `api/device-links`, `api/recovery`, `durable-objects/service-circles`, `services/rosters`); `services → api`: 1 (`secret-scanning → enrollment-tokens`); 26 cycles | None | 51 packages; 2.4 s | Rejected: `no-restricted-imports` covers the layer boundaries (now including `auth`, `durable-objects` and `providers` → `api`, `^no-api-reverse-imports`) and `scripts/import-cycles.mjs` keeps cycles at zero (`^no-import-cycles`), both with no new dependency |
| ESLint `no-restricted-imports` with per-directory overrides | 6 | The same 7 | Patterns match the import text, not the resolved file: `**/src/*` also matches a package's own `./src/`; write relative patterns (`../../src/*`) | No dependency | **Chosen** (B4) |
| A test that reads every `rpc(env.ACCOUNTS, id, 'op')` literal and checks it against AccountDO's `op_*` methods | 6 | 0 typos; 237 operations, 358 literal calls, 34 calls whose name is computed | None | No dependency; < 1 s | **Chosen** (A5's check); the computed 34 must be named in the operation list |
| `tsc --checkJs` 5.9 over the JSDoc | 6 | 1,238 errors (1,054 TS2339, properties of objects inferred as `{}`) | Nearly all | 23 MB; 3.3 s | Rejected: it would not check operation names without a typed list; revisit after A5 |
| `knip` 5 | (none of the seven) | 218 exports in `src/` used nowhere else, in 116 files; 16 "unused files" were entry points missing from the trial config | Some exports exist for tests | 30 packages; 4.4 s | Not for B2–B6; a task of its own (`^unused-exports`), done without it: `scripts/unused-exports.mjs` and its test. The same way: `scripts/copied-helpers.mjs` (helpers too short for jscpd), `scripts/markdown-links.test.js`, and the test in `src/providers/registry.test.js` that something reads every vendor flag |

Finding 7 has no tool: the rule goes in AGENTS.md (A6), and jscpd and the complexity ratchet catch
its usual symptom (a split that copies code or leaves one function doing everything).

How they run (B6): every chosen check runs in `npm run lint` (ESLint rules, and jscpd through a
small wrapper), so `ci.yml` and the deploy workflow run the same thing. ESLint has no baseline of its own, so
`scripts/lint.mjs` holds the checks listed in `scripts/lint-ratchet.mjs` to one ratchet file,
`scripts/lint-baseline.json` (like `scripts/file-size-baseline.json`), per check and file; counts
may only fall, and the CI summary prints them. In place: B2 (52 cases at the start, all in the
baseline) and B4 (started at zero: the 7 imports were moved, the limits to `src/utils/limits.js`,
the enrollment-token prefix to `src/utils/ids.js`, the circle snapshot reader to
`src/durable-objects/circle-policy-snapshot.js`). `scripts/eslint-rules.test.js` tests each rule.
The `no-restricted-syntax` list in `eslint.config.js` is shared with the `readFile(0)` rule above.
B6: CI deploys a push only after every job that tests the service, and `deploy.yml` run by hand runs CI's
gate steps before `wrangler deploy` (`scripts/workflow-gates.test.js` checks both), and the step summary shows each check's total against its baseline.
