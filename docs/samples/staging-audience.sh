#!/usr/bin/env bash
# Stage an audience from the command line (/docs/staging.html): a credential that may change only
# the staging audience, then `dba audiences plan|apply|status` against a desired-state file kept
# in the site's repository. Locally a *.localhost audience needs no domain proof.
#
#   DBA_ORIGIN=http://localhost:8787 bash docs/samples/staging-audience.sh
set -euo pipefail

cd "$(dirname "$0")/../.."
dba() { node packages/cli/dba.js "$@"; }   # or: npm install -g @devicebasedauth/cli

export DBA_ORIGIN="${DBA_ORIGIN:-https://devicebasedauth.org}"
# Keep the sample's keys away from your real ~/.config/dba. Leave this out in real use.
export DBA_HOME="${DBA_HOME:-$(mktemp -d)}"
export DBA_KEY_STORE=file
NAME="${DBA_STAGING_AUDIENCE:-staging.localhost}"

# 1. The staging credential: this audience only, and at most $1 a month of audience changes.
#    The owner approves it once; it never gets account-wide key management.
dba --profile staging enroll --aud devicebasedauth.org --name "Staging CI" --wait 300 \
  --grant "{\"actions\":[\"dba:audiences:read\",\"dba:audiences:write\"],\"resources\":[\"$NAME\"],\"limits\":{\"spend_usd_per_month\":1}}"

# 2. The audience as it should be, kept in the repository.
cat > "$DBA_HOME/audience.json" <<JSON
{ "name": "$NAME", "namespace": "acme-staging", "description": "Acme (staging)",
  "catalog": [{ "action": "acme-staging:report:submit", "description": "Submit a report" }] }
JSON

# 3. What apply would do (exit 3: steps are left), then do it, then check.
dba --profile staging audiences plan "$DBA_HOME/audience.json" || test $? -eq 3
dba --profile staging audiences apply "$DBA_HOME/audience.json"
dba --profile staging audiences status "$DBA_HOME/audience.json"

# 4. Production is out of this credential's reach.
sed "s/\"$NAME\"/\"production.localhost\"/; s/acme-staging/acme/g" "$DBA_HOME/audience.json" > "$DBA_HOME/production.json"
if dba --profile staging audiences apply "$DBA_HOME/production.json" 2>/dev/null; then exit 1; fi
echo "refused production.localhost"
