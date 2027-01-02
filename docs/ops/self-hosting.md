# Running your own devicebasedauth.org

Anyone may run their own instance (PRINCIPLES.md §3.3.3, §3.3.4). This guide is for someone who
is not the owner of devicebasedauth.org; the owner's runbook is [deployment.md](deployment.md),
which has the details of each step below.

## Try it locally first

The local mode needs no third-party accounts:

```bash
npm install
```

```bash
node scripts/fake-tally-server.mjs
```

```bash
npm run dev:local
```

It serves the whole site at http://localhost:8787 with in-memory storage, a local issuer key and
`Authorization: LocalDev <name>` sign-in. `POST /api/v1/dev/deposit` adds credit through the
local ledger. `npm run dev:joined` adds local copies of the sibling sites (see
[joined-local.md](joined-local.md)).

## What an instance needs

| Need | Why | Where to set it |
|------|-----|-----------------|
| A Cloudflare account on Workers Paid | Workers, Durable Objects, the rate limiter and the cron | `wrangler.toml` (`name`, routes) |
| An R2 bucket and a public origin for it | Status lists and address lists, fetched by verifiers | `[[r2_buckets]]`, `STATUS_ORIGIN` |
| Your own origin | Issuer name, dashboard, approval pages | `ISSUER`, `APP_ORIGIN`, `APP_AUDIENCE` |
| An issuer key | Signs every credential | `ISSUER_KEYS` (`node scripts/generate-issuer-key.mjs <kid>`) |
| A token signing key | API keys, tickets, links, the Worker's calls to its own Durable Objects | `TOKEN_SIGNING_KEY` (32+ random characters) |
| A ledger | Money: balances and allowances live in a tally instance, not here | `TALLY_ORIGIN` and its service key `TALLY_KEY` ([tally](https://github.com/curtcox/tally)) |
| An operator account | Owns the first-party audiences and pays for their decisions: an `acct_…` account (sign up by paying with a device) | `OPERATOR_ACCOUNT` |

Optional: Clerk as a second way to sign in (`CLERK_*`, all three or none), Amazon SES for security email (`EMAIL_*`, `SES_*`), a VAPID key for Web Push, gate
sealing keys for TOTP gates, workload keys for vendor links, and the vendor flags
(`PROVIDER_FLAGS`). Each is described in [deployment.md](deployment.md); the feature it serves is
off without it.

## Your prices are yours

Prices depend on what your platform charges you, so copy the method, not the numbers
(PRINCIPLES.md §4.1.5, §4.1.6):

1. Put your provider's rates in `RATES` in `src/utils/cost-policy.js`.
2. Run the tests: `src/utils/pricing.test.js` fails for any price below its floor, and
   `npm run check:price-ceiling` lists those above the 50% margin ceiling.
3. Set `PRICES` in `src/utils/pricing.js` within each operation's band and run
   `node scripts/generate-prices.mjs`.
4. Set `PRICES_OPERATOR` (your name or domain) and `PRICES_PLATFORM` (for example
   `cloudflare-workers`), so `GET /api/v1/prices` says whose list it is.

## Sibling sites

hashbin.org, cronly.org, subetha.us and the ledger are known to DBA by their audience names. If
you run your own copies, point DBA at them without changing those names:

```toml
SIBLING_ORIGINS = '{"hashbin.org":"https://hashbin.example.net","tally.devicebasedauth.org":"https://ledger.example.net"}'
```

Each value must be an exact `https` origin. Siblings you do not name are reached at their usual
origins.

Which of them this instance treats as first-party is `FIRST_PARTY_SITES`: a comma-separated list
of the built-in sibling sites (`hashbin.org`, `cronly.org`, `subetha.us`). Unset means all three;
an empty value or `none` means none, for an instance that runs alone.

```toml
FIRST_PARTY_SITES = 'hashbin.org'
```

Only the sites it names are seeded as first-party audiences (owned by `OPERATOR_ACCOUNT`), listed
in `/.well-known/dba-sites.json`, offered for joined balances, and offered as MCP connectors and
through the gateway. devicebasedauth.org itself and the ledger (`tally.devicebasedauth.org`) always
are. Naming a site later seeds it on the next request; a site taken out stays registered, but is no
longer offered. An unknown name is an error: requests that need the list fail with a message naming the built-in
sites, so a misspelling never quietly drops a site. The
sites' action catalogs stay in `src/services/first-party.js`.

## Deploying

```bash
npx wrangler deploy
```

Then put the secrets with `npx wrangler secret put <NAME>`, or copy the GitHub workflow in
`.github/workflows/deploy.yml`, which checks them first (`scripts/check-deployment-secrets.mjs`)
and verifies the deployment afterwards (`scripts/verify-production.mjs`).

Apps and verifiers find your instance through configuration: `new DBA({ origin })` in the browser
SDK, `dba --origin <url>` or `$DBA_ORIGIN` for the CLI, and `createVerifier({ issuer })` in
`@devicebasedauth/verify`. The OpenAPI document (`/openapi.json`) uses a relative server URL, so
it describes whichever instance serves it.
