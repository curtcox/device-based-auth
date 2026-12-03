#!/usr/bin/env bash
# Dev container set-up for `npm run dev:joined` (STATUS B12 GH9): the sibling checkouts beside this
# one (or HASHBIN_DIR, CRONLY_DIR, SUBETHA_DIR), and every repository's dependencies, as
# docs/ops/joined-local.md lists them. Safe to run again.
set -euo pipefail
root="$(cd "$(dirname "$0")/.." && pwd)"
parent="$(dirname "$root")"

sibling() { # name, env override, repository
  local dir="${2:-$parent/$1}"
  if [[ ! -d "$dir/.git" ]]; then git clone --quiet "https://github.com/$3.git" "$dir"; fi
  echo "$dir"
}
hashbin="$(sibling hashbin.org "${HASHBIN_DIR:-}" curtcox/hashbin.org)"
cronly="$(sibling cronly "${CRONLY_DIR:-}" curtcox/cronly)"
subetha="$(sibling subetha "${SUBETHA_DIR:-}" curtcox/subetha)"

(cd "$root" && npm ci)
(cd "$hashbin" && npm ci)
(cd "$cronly" && npm ci)
corepack enable > /dev/null 2>&1 || npm install --global corepack
(cd "$subetha" && corepack pnpm install --frozen-lockfile && corepack pnpm build)
echo "Ready: npm run dev:joined (DBA :8787, Hashbin :8788, Cronly :8789, Subetha :8790)"
