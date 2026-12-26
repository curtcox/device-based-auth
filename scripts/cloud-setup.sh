#!/bin/bash
# Prepares a Claude Code cloud machine (Ubuntu 24.04, as root) for this repository: what ci.yml
# installs, less what only one job needs. The machine is cached when this takes less than about five
# minutes. How to use it, and what the environment has to allow: docs/ops/cloud-sessions.md. CI runs
# it in a bare Ubuntu 24.04 (job cloud-setup).
#
# It always succeeds: a session does not start when its setup fails, and one without a browser is
# still useful. What is missing is said here and by scripts/check-cloud-setup.mjs.
cd "$(dirname "${BASH_SOURCE[0]}")/.." || exit 0
NODE_DIR=/opt/node26
export DEBIAN_FRONTEND=noninteractive
missing() { echo "cloud-setup: MISSING $1" >&2; }

# libatomic1: Node 26 does not start without it. The software TPM is for one of the docs samples.
apt-get update -qq || true
apt-get install -y -qq --no-install-recommends libatomic1 swtpm swtpm-tools tpm2-tools >/dev/null || missing "system packages (archive.ubuntu.com)"

# The images have Node 22 and 24; package.json asks for 26.
install_node() {
  local arch file base=https://nodejs.org/dist/latest-v26.x work
  case "$(uname -m)" in x86_64) arch=x64 ;; aarch64|arm64) arch=arm64 ;; *) return 1 ;; esac
  work=$(mktemp -d)
  curl -fsSL --retry 3 "$base/SHASUMS256.txt" -o "$work/sums" || return 1
  file=$(awk '{print $2}' "$work/sums" | grep -E "^node-v26[0-9.]*-linux-$arch\.tar\.gz$") || return 1
  curl -fsSL --retry 3 "$base/$file" -o "$work/$file" || return 1
  (cd "$work" && grep " $file\$" sums | sha256sum --check --status) || return 1
  mkdir -p "$NODE_DIR" && tar -xzf "$work/$file" -C "$NODE_DIR" --strip-components=1 && rm -rf "$work"
}
{ "$NODE_DIR/bin/node" --version || { install_node && "$NODE_DIR/bin/node" --version; }; } 2>/dev/null || missing "Node 26 (nodejs.org)"

python3 -m pip install --quiet --break-system-packages --ignore-installed cryptography==44.0.0 requests==2.32.3 || missing "Python packages (pypi.org)"

bash scripts/cloud-session.sh
PATH="$NODE_DIR/bin:$PATH" npx --no-install playwright install-deps chromium webkit >/dev/null || missing "the browsers' libraries (archive.ubuntu.com)"
exit 0
