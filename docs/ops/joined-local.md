# Four-site local development (B11 J9)

`npm run dev:joined` starts the real DBA, Hashbin, Cronly and Subetha Workers, creates
disposable funded accounts, links them with authorization-code/PKCE OpenID Connect, and
enables the joined view. It uses no production accounts, card payments or real balances.

Keep these repositories beside this checkout, and install their dependencies first:

| Checkout | Setup |
|---|---|
| `device-based-auth` | `npm ci` |
| `hashbin.org` | `npm ci` |
| `cronly` | `npm ci` |
| `subetha` | `pnpm install --frozen-lockfile`, then `pnpm build` (pnpm 10.28.0) |

Set `HASHBIN_DIR`, `CRONLY_DIR` or `SUBETHA_DIR` to use other checkout locations. Dependencies
are never downloaded by the launcher. Node 26 or newer is required.
The Apps Script example also needs `curl`, to model Google's synchronous UrlFetchApp while the
local Workers and fake Google issuer continue running in separate processes.

| Worker | Default URL |
|---|---|
| DBA | `http://localhost:8787` |
| Hashbin | `http://localhost:8788` |
| Cronly | `http://localhost:8789` |
| Subetha | `http://localhost:8790` |

The next four ports are reserved for the Workers' inspectors. If any of these eight ports is
occupied, the launcher stops before starting anything. Select another block with
`npm run dev:joined -- --port-base 18870`. It does not stop or reuse existing servers.

DBA, Hashbin and Cronly use `Authorization: LocalDev joined-owner`. Subetha uses its existing
local bootstrap API and an admin token. The launcher prints the path to a mode-0600 context
file for the executable sample; it does not print the token. All four balances are test credit.
Each launch applies Subetha's actual D1 migrations to a fresh temporary state directory.

The launcher sets `JOINED_STUBS=false`. DBA keeps the normal production audience names and
verifies each site's discovery metadata before minting a service token. In local mode only,
`LOCAL_JOINED_ORIGINS` maps all three siblings to exact loopback origins. Partial mappings,
non-loopback hosts, URL credentials, paths, query strings and fragments are refused. Production
and staging ignore this override.
Dashboard, linking and deposit links also use these local origins, preserving each site's
account-page fragment. Opening Sites in the local stack keeps those account actions local.

Every Worker receives an explicit empty environment file, with environment-variable imports
disabled, so `.dev.vars` and `.env` secrets are not loaded. The Wrangler registry, D1, Durable
Objects, KV and R2 state are isolated from other development servers. Ctrl-C or a startup/test
failure stops this launch's process groups and removes only its temporary directory.

## Verification

Run `npm run test:joined` to start the stack, execute
[`joined-stack.mjs`](../samples/joined-stack.mjs), and stop it. CI checks out pinned sibling
revisions and runs this command. The sample verifies actual OIDC links, public discovery,
four account summaries, a scoped joined-read key, cache behavior, exactly 1¢ per real Hashbin
refresh, and disabling consent. It also verifies that fictional summaries are disabled.
Last, [`joined-circle.mjs`](../samples/joined-circle.mjs) (B19) restarts Hashbin with a
hashbin.org operator key, binds the owner's Hashbin account to a DBA circle of two other local
accounts, and checks that a plain Hashbin sign-in cannot publish around it, that the owner can
neither approve nor delete their way out, that full approval still waits out the minimum wait,
and that removing an approver is announced to both and held a full day. It runs last because the
binding stays on the owner's Hashbin account.
With a Hashbin checkout older than circle binding it prints `skip circle acceptance` instead.

`DBA_JOINED_ONLY=circle,jobs npm run test:joined` runs only the named checks (`stack`, `jobs`,
`events`, `resilience`, `vendors`, `apps-script`, `link-events`, `ai`, `agent-session`,
`session-webhooks`, `transform`, `publish-steps`, `circle`) and no docs examples.
`npm run test:joined -- --strict` (CI sets it) fails a check that the sibling checkouts cannot run
(device-to-device without SubEtha's device messages, circle acceptance without Hashbin's circle
binding) instead of skipping it.

## Changing a sibling

The launcher uses your local checkouts, so a passing local run alone does not establish that CI's
pinned sibling commits support a scenario. CI runs the joined stack at the commits pinned in
`.github/workflows/ci.yml`, and nightly at each sibling's `main` (`joined-nightly.yml`, which also
reports how far the pins lag). When a change needs a sibling to change too:

1. Make the sibling change in a fresh clone of its GitHub `main`, never in or from your local
   checkout, which may hold unpushed work: `node scripts/sibling.mjs clone cronly` prints the
   directory. Commit there, and run its tests.
2. Run the joined check with that clone (`CRONLY_DIR=<dir> npm run test:joined -- --strict`).
3. Push the sibling first: `node scripts/sibling.mjs push <dir> --expect 1`, giving the number of
   commits you made. It refuses a clone whose origin is not the sibling's GitHub repository, a
   sibling `main` that has moved on, and any other number of new commits.
4. Then move the pin: `node scripts/sibling.mjs pin cronly <dir>` refuses a commit that is not on
   the sibling's `main`. Commit the pin together with the DBA change that needs it, so CI's
   joined-stack job never runs this repository's change against siblings that lack theirs.

`node scripts/sibling.mjs pins` shows each pin against its sibling's `main` (CI runs it too).
See [build-guards.md](build-guards.md) for why.

The check ends by running the docs examples that need linked sibling accounts (those that call a
sibling or require `account:hashbin`, `account:cronly` or `account:subetha`;
`scripts/examples-harness.mjs`) as the joined owner, and compares their transcripts. After a
deliberate change, record them with `node scripts/dev-joined.mjs --check --write-examples`,
against sibling checkouts at the commits CI pins (`HASHBIN_DIR`, `CRONLY_DIR`, `SUBETHA_DIR`
pointing at clean clones of those commits), or CI will see different responses.

The launcher then runs [`joined-jobs.mjs`](../samples/joined-jobs.mjs): a real Cronly job's
server enrollment, pinned owner approval, paid Hashbin upload and topic-scoped Subetha publish,
Root renewal with nonce handling, signed revocation delivery and queued cleanup after deletion.
It waits one minute between sibling calls to respect Cronly's normal per-job rate limit.
Cronly receives the same local origin map; only broker-authenticated sibling actions use it.
The configured issuer and canonical audience checks still apply, and proofs name the actual
loopback transport URL. Ordinary HTTP actions cannot use this map to call internal hosts.
The launcher registers Cronly's local signed revocation webhook on the disposable issuer.
Neither production nor staging honors the transport override.

The job scenario also creates a real Subetha `cronly` webhook endpoint and subscription.
Subetha's prepaid delivery queue sends the exact HMAC-signed envelope to a Cronly trigger,
which runs the still-authorized sibling publishing action. Its separate fixed-origin local
transport is explicit in the launcher and ignored outside local mode. The scenario respects
the one-minute job limit before this third run and deletes the endpoint/subscription afterward.

Last, [`joined-events.mjs`](../samples/joined-events.mjs) checks site events (B11 J7). DBA starts
before the siblings so the launcher can create a disposable operator key with `events:issue`;
Cronly gets it as `DBA_EVENTS_KEY` with a freshly generated `SITE_EVENT_KEYS` signing key. The
owner turns on events for Cronly's `run.failed` to `@me/<topic>` (resolved to the Subetha handle),
Cronly receives DBA's signed `events.consent`, a real run against `https://joined-events.invalid/`
fails, and the signed event is read back from the Subetha topic and verified against Cronly's
JWKS. Stopping events withdraws Cronly's consent and a later failure publishes nothing.

Finally, [`joined-resilience.mjs`](../samples/joined-resilience.mjs) covers expiry, rotation and
outages. Each launch generates a disposable issuer key (passed to DBA as `ISSUER_KEYS` and kept
in the mode-0600 context file) so the sample can sign service tokens that differ from DBA's own
in one field:
- **Expiry:** every sibling accepts a current token and refuses it expired, not yet valid, or
  addressed to another sibling.
- **DBA outage and key rotation:** with DBA stopped, the siblings still verify from their cached
  JWKS and status list. DBA then restarts with a new key first and the old one retired. Every
  sibling accepts DBA's new-key summary tokens (refetching the JWKS for the unknown `kid`) and
  still accepts the retired key.
- **Sibling outage:** with Hashbin stopped, the joined view reports `upstream_error` for it
  (not `service_not_enabled`), keeps its last summary marked `stale`, caches the outage like a
  summary, and clears it once Hashbin is back.
- **Destination outage:** a Cronly `run.failed` event sent while Subetha is stopped arrives on
  Cronly's retry a minute later, still verifiable.

Then [`joined-vendors.mjs`](../samples/joined-vendors.mjs) runs the vendor-integration wave-0
proof (B17). The launcher starts the fake vendors of `scripts/sample-vendors.mjs` (GitHub Actions'
OIDC issuer and runner endpoint, Google and Entra token services, known clients' metadata documents and ChatGPT's assertion JWKS, Teams Workflows and Google Chat webhook receivers) and passes them to DBA as
`LOCAL_VENDOR_ORIGIN` and to Subetha as `LOCAL_CHAT_ORIGIN`; both are honoured in local mode only.
- **Keyless CI job:** a GitHub trust policy for one repository's main branch; `dba workload token`
  in a job with a runner's environment and no stored secret; with that credential the job
  publishes to Hashbin, schedules an hourly Cronly check, and publishes to a Subetha topic that
  delivers to a Teams Workflows URL (an Adaptive Card) and a Google Chat webhook. Another topic is
  refused (outside the policy's resources).
- **Every known fake client:** Claude, Claude Code, ChatGPT, Codex, Antigravity, Gemini CLI and
  the DBA CLI each register through CIMD or DCR and get one consent for Hashbin with Cronly and Subetha ticked (the
  other two connect without a screen), `tools/list` on each site's own `/mcp`, a Hashbin token
  refused at Cronly, one gateway consent whose `/mcp/all` calls reach each real site, and DBA's own
  `/mcp`. Each client refreshes all five resources and uses the replacement tokens. ChatGPT
  signs RS256 assertions on code redemption and refresh; a copied stable refresh token without
  its key is refused. Replaying another client's rotated refresh token ends its shared connector
  and gateway access. The fake vendor process retains the disposable private key; its signer
  accepts only the launch's harness secret and names only the local DBA token endpoint. These
  checks model the clients; actual hosted-client behavior remains in the live-check runbook.

[`joined-apps-script.mjs`](../samples/joined-apps-script.mjs) executes the actual
[Apps Script library](../../packages/apps-script/README.md) and notification example against
DBA and Subetha. Google's ID token and Apps Script host services are fake. A policy pins the
script client id and effective user; two notifications reach the real topic with one paid
exchange, an out-of-grant publish is refused, and deleting the policy ends the saved bearer token
once Subetha's normal status-list cache expires. This does not validate Google's hosted runtime
or ID-token refresh behavior; those remain in the vendor live-check runbook.

Withdrawing a compromised key is not covered: verifiers keep trusting it until their JWKS cache
expires (up to an hour; `docs/ops/issuer-key-compromise.md`).

To repeat the samples against the running stack, use the `DBA_JOINED_CONTEXT=… node
docs/samples/joined-stack.mjs` command printed by the launcher. The sample stops sharing at
the end; enable it again from Sites to continue exploring the dashboard.

Moving money between sites is done in tally (allowance moves), not here. Composite-app consent still checks each site's
recurring-spend readiness; the launcher does not bypass that gate.
