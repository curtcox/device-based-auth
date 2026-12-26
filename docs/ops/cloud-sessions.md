# Claude Code cloud sessions

How to set up a cloud environment in which Claude can work on this repository and run its tests
(`^cloud-sessions` in [TASKS.md](../../TASKS.md)). No secrets are needed: the tests use none, and production's
stay in GitHub Actions.

## Create the environment (once, the owner)

At <https://claude.ai/code>, connect GitHub, then add a cloud environment
([Claude's documentation](https://code.claude.com/docs/en/cloud-environments.md)):

1. **Network access:** **Limited**, with **Allow package managers** checked, and in **Allowed domains**:

   ```text
   cdn.playwright.dev
   ```

   The test browsers come from there. Everything else needed is on the default list.
2. **Setup script:**

   ```text
   #!/bin/bash
   bash "$(find / -path '*/device-based-auth/scripts/cloud-setup.sh' -not -path '/proc/*' 2>/dev/null | head -1)" || true
   ```

   It runs the script from the checkout, wherever that is, so later changes to it need nothing here.
3. **Environment variables:** none. Anyone who can use the environment can read them.

Start a session with this repository alone. With several, the repository's hooks do not run, and Claude
has to start with `bash scripts/cloud-session.sh`.

## What it does

| Script | When | What |
|---|---|---|
| `scripts/cloud-setup.sh` | When the machine is made; then cached for about two days | Node 26 in `/opt/node26`, system libraries, Python packages, a software TPM, and the next one. About 80 seconds on a Mac's Docker |
| `scripts/cloud-session.sh` | At the start of each session, from `.claude/settings.json` | `npm ci` when `package-lock.json` changed, the test browsers when Playwright did, and `PATH` for later commands |
| `scripts/check-cloud-setup.mjs` | By hand, and in CI | Uses each of these and says what is missing |

CI runs all three in a bare Ubuntu 24.04 (job `cloud-setup`), without the cloud's network limits.

## When something is missing

- **`npm ci` failed.** The `todo` package (the `tasklines` command) comes from GitHub. Cloud machines refuse
  source archives of repositories outside the session, so npm falls back to `git` over HTTPS. This
  was tried behind a proxy that refuses the archives, and not yet in a cloud session. If `git` is refused too,
  add `curtcox/todo` to the session.
- **No browsers.** `cdn.playwright.dev` is not in **Allowed domains**. Only the browser tests need them.
- **Node 22 is used.** The session's hook did not run: `export PATH="/opt/node26/bin:$PATH" PLAYWRIGHT_BROWSERS_PATH=/opt/ms-playwright`.
