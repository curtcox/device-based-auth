#!/bin/bash
# Run at the start of each Claude Code cloud session (.claude/settings.json), and by cloud-setup.sh:
# installs the npm packages and test browsers unless they are those of this package-lock.json already,
# as a cached machine may be older than the checkout. What it prints on stdout, Claude reads.
cd "$(dirname "${BASH_SOURCE[0]}")/.." || exit 0
export PATH="/opt/node26/bin:$PATH"
# Outside anyone's home, as the setup may run as another user than the session.
export PLAYWRIGHT_BROWSERS_PATH=/opt/ms-playwright

# npm fetches the `todo` package (tasklines) from GitHub. Cloud machines refuse source archives of
# repositories that are not part of the session, so npm falls back to git, which has no SSH key there.
export GIT_CONFIG_COUNT=2
export GIT_CONFIG_KEY_0=url.https://github.com/.insteadOf GIT_CONFIG_VALUE_0=ssh://git@github.com/
export GIT_CONFIG_KEY_1=url.https://github.com/.insteadOf GIT_CONFIG_VALUE_1=git@github.com:

STAMP=node_modules/.cloud-session.sha256
if ! sha256sum --check --status "$STAMP" 2>/dev/null; then
  if npm ci --no-audit --no-fund >&2; then sha256sum package-lock.json scripts/cloud-session.sh > "$STAMP"
  else echo "npm ci failed in this cloud session: see docs/ops/cloud-sessions.md."; fi
fi
# Downloads nothing when the ones this Playwright wants are there.
npx --no-install playwright install chromium webkit >&2 ||
  echo "The browser tests cannot run here: Playwright's browsers could not be downloaded. The environment must allow cdn.playwright.dev (docs/ops/cloud-sessions.md)."

# For the commands Claude runs later in the session.
if [ -n "$CLAUDE_ENV_FILE" ]; then
  echo 'export PATH="/opt/node26/bin:$PATH" PLAYWRIGHT_BROWSERS_PATH=/opt/ms-playwright' >> "$CLAUDE_ENV_FILE"
fi
exit 0
