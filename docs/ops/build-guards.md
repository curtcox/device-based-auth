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
