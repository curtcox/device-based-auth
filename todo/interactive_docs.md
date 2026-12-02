# Interactive documentation for the four sites (plan)

Status: **not started** (STATUS B18; decision D38). Written 2026-12-01 to be picked up cold. Like
[vendor_integrations.md](vendor_integrations.md) it spans DBA, `hashbin.org`, `cronly` and
`subetha`; this plan lives in the DBA repo, and each sibling's STATUS points at the DX IDs here.

**What it delivers.** Documentation for all four services that is:

- **extensive**: every public operation, concept, error code, price, SDK, CLI command and MCP tool
  documented on each site, plus recipes for how the sites work together and for every vendor
  integration that is built;
- **structured**: every page, concept, operation and example has a stable ID and typed metadata,
  so links between them are generated and checked rather than typed by hand;
- **searchable**: one search box on each site that finds pages, operations, concepts, error codes
  and examples across all four sites, filtered by site, kind, vendor and language;
- **interactive**: examples a reader can edit and run against production with their own account,
  with every billable call priced by a dry run and confirmed first.

Examples link to the API reference entries and concept pages they use, and every API and concept
entry lists the examples that use it.

## 1. Decisions (D38, owner, 2026-12-01)

| Question | Choice |
|----------|--------|
| Where the docs live | **Per site, with a shared docs kit.** Each site keeps its docs on its own domain. One kit (metadata schema, example format, runner, search, reference generator, CSS hooks) is shared by all four. Search is federated across the four sites. Recipes that span sites (interop and vendors) live on DBA and are linked from each site they touch. |
| Where "Run" executes | **Production, with the reader's own account.** A dry run prices each billable call, and the reader confirms it before the real call. A capped credential bounds what edited code can spend or do (§5). There is no hosted sandbox. CI still runs every example against the local four-site stack (§7). |
| Which languages run in the browser | **JavaScript and HTTP.** HTTP cells also produce a copyable `curl` / `dba curl` form. Python, Go, Swift, Java, Rust, TPM shell and CLI samples are shown read-only: tested in CI, with steps to run them locally. |
| First audience | **Integrators**: developers building on the services. Order of work: per-service reference, concepts and examples first (wave 1), then interop recipes (wave 2), then vendor recipes (wave 3) (§9). |

## 2. Where each site stands (2026-12-01)

| | DBA | hashbin | cronly | subetha |
|---|---|---|---|---|
| Docs pages | 7 hand-written HTML pages in `frontend/docs/` | 15 HTML pages in `frontend/docs/`, long Markdown in `docs/` (API.md etc.) not published as pages | 2 HTML pages in `frontend/docs/`; Markdown in `docs/` | Markdown in `docs/` built by `apps/site/build.mjs` (marked) into `/docs/` and GitHub Pages |
| Tested samples | `docs/samples/` run by `scripts/run-samples.mjs`; HTML code blocks marked `data-sample` are checked against them | `examples/` (textpad apps) | none in docs | `docs/samples/` pulled in by `<!-- include: -->`; TS samples run on Miniflare, others syntax-checked; unused samples fail the build |
| API description | `frontend/openapi.json` (generated, drift-tested) | `frontend/openapi.json` | `frontend/openapi.json` | `openapi.yaml` / `openapi.json` |
| Try-it | `/tools/explorer.html` (every operation against your own account; billable ones start as a dry run), playground, inspector, builder, signer | none | none | `/tools` |
| Machine-readable | `llms.txt`, `llms-full.txt`, `/mcp` | `llms.txt`, `/mcp` | `llms.txt`, `/mcp` | `llms.txt`, `llms-full.txt`, MCP |
| Search | none | none | none | none |
| Cross-site examples | `docs/samples/joined-*.mjs` on the real four-Worker stack (`npm run test:joined`), not shown as docs | — | — | — |

Two things already in place make this plan cheaper:

- **Dry runs and µ$ headers on all four sites** (J8): any billable call can be priced before it runs.
- **Composite app manifests** (J5, [spec/app-manifest.md](../spec/app-manifest.md)): one approval
  gives a browser app a credential for up to three sibling audiences, each grant with a
  `limits.spend_usd_per_month` caveat enforced by that site's ledger. The runner is such an app
  (§5.2).

## 3. Information model

### 3.1 Kinds of entry

| Kind | ID form | What it is | Source of truth |
|------|---------|------------|-----------------|
| `concept` | `<site>:concept/<slug>` (`dba:concept/grant`, `subetha:concept/topic`) | One idea, explained once: definition, diagram, rules, limits, related concepts | A concept file per site (§3.3) |
| `operation` | `<site>:op/<operationId>` | One API route | That site's OpenAPI document, plus its route table for access, billable and price family |
| `error` | `<site>:error/<code>` | One error code, its status, when it happens, what to do | Error tables: DBA's route errors, subetha `spec/errors.json`, others to be collected (DX2) |
| `price` | `<site>:price/<operation>` | A price and what it covers | `src/utils/pricing.js` and the siblings' equivalents |
| `tool` | `<site>:tool/<name>` | One MCP tool | The `dba-tools/1` catalogs (VX8) |
| `cli` | `<site>:cli/<command>` | One CLI command | The CLI's help definitions |
| `guide` | `<site>:guide/<slug>` | A task-oriented page that strings concepts and examples together | Page source |
| `example` | `<site>:example/<slug>`, or `x:example/<slug>` for interop and vendor recipes | A runnable example (§4) | Example file |
| `vendor` | `vendor:<name>` (`vendor:github`, `vendor:anthropic`, `vendor:stripe`) | A vendor and what of it each site uses | The VX1 provider registry, plus a short list of non-registry vendors (Stripe, Clerk, Twilio, SES, APNs, FCM, Cloudflare) |

Every entry has `id`, `title`, `summary` (one sentence, used in search results and link
previews), `site`, `kind`, `status` (`stable`, `beta`, `not_live` for code that has not passed its
live check), and `links` (typed: `uses`, `explains`, `see_also`, `requires`). Reverse links
("used by", "examples using this") are generated, never written by hand.

### 3.2 The docs manifest (`dba-docs/1`)

Each site publishes `/docs/manifest.json`: every entry above, with its URL and anchor. This is the
contract between sites. A link from a DBA recipe to `hashbin:op/uploadContent` resolves through
hashbin's manifest, and so does the search index. The manifest is generated at docs build time
from the sources in §3.1. It is never hand-edited, and a drift test regenerates it and compares,
as `openapi.json` is tested today.

The schema lives in `spec/docs-manifest.md` with JSON Schema and vectors (a manifest that should
validate, ones that should not). Size: a site with ~200 operations and ~50 concepts produces about
40 KiB. If one outgrows the 64 KiB data limit, it shards by kind (`manifest-operations.json`, …),
with `manifest.json` listing the shards.

### 3.3 Sources stay per site; metadata is added, not migrated

Rewriting every site's docs into one format would cost more than it returns. Each site keeps its
page format and adds metadata the kit can read:

- **HTML pages** (DBA, hashbin, cronly): a `<script type="application/json" id="dba-docs">` block
  per page (id, kind, summary, links), and `data-concept`, `data-op`, `data-example` attributes on
  elements. The kit enhances these: link previews, run buttons, "examples using this" lists.
- **Markdown pages** (subetha, and hashbin/cronly `docs/*.md` worth publishing): YAML front matter
  with the same fields, plus `<!-- example: id -->` and `<!-- concept: id -->` markers, read by
  subetha's existing builder, which gains a manifest step.
- **Concept files**: `docs/concepts/*.md` on each site, one concept per file, front matter as
  above. Rendered into `/docs/concepts/<slug>` pages and into `llms-full.txt`.

Whether hashbin and cronly move their HTML docs to Markdown (sharing subetha's builder) is an open
question (§11, Q5). The plan works either way.

## 4. Examples

### 4.1 Format

An example is a directory under the owning repo's `docs/examples/<slug>/` (interop and vendor
recipes are in DBA's), holding:

- `example.json`: `id`, `title`, `summary`, `sites` (audiences touched), `uses` (operation, concept,
  tool and error IDs), `vendors`, `requires` (§4.3), `cost` (the upper bound in µ$, checked in CI,
  §7), `creates` (resource kinds it leaves behind, §5.5), `languages`, `status`.
- `steps/NN-<name>.js` or `steps/NN-<name>.http`: ordered cells. A JS cell is an ES module
  exporting `run(ctx)` (the shape subetha's TS samples already use). `ctx` holds `fetch`
  (the runner's priced, signed fetch, §5.3), `sites` (base URLs), `dba` (the runner's device: sign,
  DPoP, credentials), `state` (values passed between cells), `log`, `show` (render a table, JSON or
  a credential inspection). An HTTP cell is a request template with `{{state.x}}` substitutions.
  The runner sends it through `ctx.fetch`, and the page shows it as an HTTP request, a `dba curl`
  command and a `fetch` call.
- `readonly/`: tested files in other languages for the same task (Python, Go, Swift, Java,
  shell, CLI). Each is linked from the page with its run-locally steps. Existing `docs/samples/`
  files are referenced, not copied.
- `cleanup.js`: undoes what the example created, where the API allows (§5.5).
- `transcript.json`: generated by CI (§7). The requests, priced dry runs, responses (secrets and
  ids redacted to stable placeholders) and console output of a clean run on the local stack. The
  page shows it as "what you should see" before anyone runs anything, and signed-out readers see
  it in place of the runner.

Prose around an example lives on the page that embeds it. An example can appear on several pages
(the per-site guide and the interop recipe). Each cell can carry a short `// why:` comment, which
the page shows beside the cell.

### 4.2 Links from examples

Each call through `ctx.fetch` is matched against the site's OpenAPI by method and path template.
The runner's output then links each request to its `operation` entry, each error response to its
`error` entry, and each charge to its `price` entry, all generated rather than written by hand.
The `uses` list in `example.json` must equal what CI observed the example call (§7), so the "API
used" panel and the reverse links cannot go stale. Concepts are listed by hand in `uses` (they are
not observable) and checked to exist.

### 4.3 Prerequisites

`requires` names what the reader must already have: `account:<site>` (a linked account on that
sibling; joined sharing for multi-site recipes), `balance:<site>` (≥ the example's cost),
`provider_link:<vendor>` (a VX2 link), `vendor_account:<vendor>` (for steps the reader does at the
vendor, such as a GitHub repository), `gate:<kind>`, `device:<kind>` (a TPM, a phone). Before the
first run the runner checks each prerequisite it can with read-only calls (`whoami`, balances,
`/api/v1/provider-links`). Each missing one is shown with a link to the guide that sets it up.
Prerequisites it cannot check (`vendor_account`, hardware) are shown as a checklist.

## 5. The runner on production

### 5.1 Isolation

Edited code is untrusted, even when the reader wrote it, so it never runs with the reader's
dashboard session:

- The runner lives on its own origin: `https://run.devicebasedauth.org` (Q1). The docs page embeds
  it in an iframe and talks to it by `postMessage`. Code the reader edits runs inside that iframe,
  in a module Worker created from a `blob:` URL. It cannot see the docs page's DOM, cookies or
  storage, or any site's session cookie.
- The runner origin serves no cookies, has a CSP of `default-src 'none'; script-src 'self' blob:;
  connect-src` (the four API origins only), and `frame-ancestors` (the four docs origins only).
  Its message protocol accepts messages only from those four origins.
- Output is rendered from structured data with the kit's escaping helpers. Response bodies are
  treated as untrusted, as the credential inspector already treats credentials.
- Each run has a wall-clock limit (60 s, with a button to extend it) and a request limit (100 per
  run). "Stop" terminates the Worker.

### 5.2 The runner's credentials

On first use the runner makes a non-extractable P-256 key in its own IndexedDB and enrolls through
the normal approval page. It asks for two credentials, both shown on the dashboard under the app
name "devicebasedauth.org docs runner":

- **Siblings:** one composite app manifest (J5) with `origins: ["https://run.devicebasedauth.org"]`
  and up to three grants (hashbin, cronly, subetha). Actions are the union of what the reader's
  chosen examples need (from their observed `uses`), never wildcards. Budgets default to $1 per
  site and $2 combined per month (Q2). The approval page lets the reader narrow or lower both.
- **DBA itself:** an ordinary credential for the `devicebasedauth.org` audience with only the
  non-sensitive actions the examples use (reading credentials, quoting, evaluating grants, issuing
  for a test device). No `dba:*` action that needs re-verification is ever requested, so examples
  that change security settings are read-only by design (Q3).

Both last 24 hours by default (7 days at most) and renew only while the reader keeps using the
runner. "End session" revokes both and deletes the key. When an example needs an action the
current credentials lack, the runner asks for a new approval naming only the added actions. It
never re-requests silently. The credentials' grants bound what edited code can do, and their
spend caps bound what it can cost.

### 5.3 Priced calls

`ctx.fetch` is the only network path the runner gives the reader's code (the Worker's own `fetch`
is replaced before user code loads, and CSP `connect-src` backs that up). For each request it:

1. resolves the operation (§4.2) and refuses hosts that are not one of the four sites;
2. attaches DPoP and the right credential for the audience;
3. if the operation is billable, sends it first with `?dry_run=1` and shows the quote: operation,
   price in µ$ and dollars, the reader's balance on that site, the cap left on the credential;
4. waits for **Confirm** (or **Confirm all up to N µ$ this run**, a per-run allowance the reader
   sets, which defaults to the example's `cost` bound and never more than the credential's cap);
5. sends the real request with an `Idempotency-Key`, and records the charge from the response's
   balance headers.

A running total per site sits beside the output, and the last 50 runs, with what each spent, are
kept in the runner's local storage. A 402 from any site stops the run and shows the deposit link
the site returned. Free reads (`whoami`, balances, dry runs) skip the confirmation.

### 5.4 Editing

- **Editor:** a `<textarea>` with a line-number gutter, tab indentation and light syntax colouring
  done by the kit. No framework and no bundler, per the frontend convention (Q4 asks whether to
  vendor a prebuilt CodeMirror bundle instead).
- **Reset** restores the published cell. **Diff** shows the reader's changes. Edits persist per
  example in the runner's local storage.
- **Share** puts the edited cells in the URL fragment (compressed, never sent to a server). A page
  opened from a shared fragment shows a banner saying the code was changed by someone else, shows
  the diff, and requires one click to load the code into the editor and another to run it.
- Read-only languages get **Copy** and **Download** (the file as tested), not edit.

### 5.5 What examples leave behind

`creates` lists resource kinds (`hashbin:content`, `cronly:job`, `subetha:topic`,
`dba:credential`, `dba:provider_link`). The runner records each created resource's id from the
responses. Afterwards a "Created by this run" panel lists them with their ongoing cost, if any
(rent, storage), and offers **Clean up** (runs `cleanup.js` with the recorded ids) or keep. Where a
resource cannot be deleted (hashbin content is content-addressed; deleting removes the reader's
pin, not the bytes), the example's page says so before the first run. Examples prefer the shortest
lifetimes and smallest sizes the API allows, so leftovers cost little.

### 5.6 What a signed-out reader gets

Everything except the network: the editor, the CI transcript, links, and a **Preview** that runs
the cells against the recorded transcript (each `ctx.fetch` answers from `transcript.json` in
order). The first step that does not match the recording stops with "this needs a live run".
Preview shows what an example does with no account and no money.

## 6. API reference, concepts and search

### 6.1 Generated reference

A kit script, `docs-kit reference`, turns a site's OpenAPI and route metadata into
`/docs/api/<tag>.html` pages with one anchor per operation. Each anchor has its parameters, request
and response schemas, access (DBA: the `API_ROUTES` access declaration; siblings: their
equivalent), billable or free with the price entry, the errors it returns, a **Try it** panel (the
DBA API explorer generalised into the kit, running through the same runner, §5), and "Examples
using this". The hand-written API pages (hashbin `docs/API.md`, subetha `docs/api.md`) keep their
narrative sections, and their per-route tables are replaced by links into the generated reference
(Q5).

### 6.2 Concepts

Each site writes its concepts once (§3.3). A first list from the existing docs and specs:

- **DBA**: account, device, credential, grant, audience, action, resource, constraint (`where`,
  `when`, `net`), caveat, DPoP proof, enrollment, approval, gate (each kind), confirmation, status
  list, revocation, renewal, delegation, attestation, fleet token, app manifest, joined account,
  site event, job credential, service credential, provider link, trust policy, workload credential,
  broker, gateway, agent key, provenance statement, Web Bot Auth, address list, µ$ and dry run.
- **hashbin**: content id, content domain, alias, pin and retention, deposit, publish step,
  provenance, dispute, take-down, hosted app, SDK.
- **cronly**: job, schedule, action (each kind: http, `ai`, `agent_session`, `github`, …), run,
  trigger (time, webhook, GitHub-verified, subetha), job credential, spend cap, browser app.
- **subetha**: topic, publish, subscribe, transport (each), transform, `ask`, token kinds,
  endpoint, subscription and escalation, E2EE keys, quiet hours, edge, ingest.

A concept page has a one-paragraph definition, the rules (linking into `spec/` where one exists),
limits and prices, related concepts, and the examples that use it (generated).

### 6.3 Search

- At docs build, each site emits `/docs/search-index.json`: one record per entry and per page
  section (id, site, kind, title, headings, summary, a trimmed body, facets: vendors, languages,
  `runnable`, `status`). Error codes, operation ids, paths and CLI commands are indexed as exact
  tokens, so searching `agent_not_allowed` or `POST /v1/ask` lands on the entry. The index is
  sharded at 64 KiB.
- The kit's search UI (one module, no library) loads the local site's index first and the other
  three in the background. Their URLs come from a `siblings` list in the kit config, and each site
  serves its index with `Access-Control-Allow-Origin` for the other three docs origins. Results
  are grouped by site, with facets for site, kind, vendor, language and "runnable".
- Ranking: exact id or code match first, then title, headings, summary, body (BM25-like scoring in
  ~150 lines). A tiny synonyms file per site maps terms like "API key" to "token" and "cron" to
  "schedule".
- `/` focuses search on every docs page. Results are links. Searching never sends the query to a
  server.
- Later (DX10): a `docs_search` MCP tool on each site's `/mcp` and the gateway, answering from the
  same indexes (free; static data).

## 7. Testing

Every example runs in CI before it can be published. "Never paste an untested sample" extends to
every runnable cell.

- **Run on the local stack:** single-site examples run against that site's local server, and
  interop and vendor recipes against the four-Worker joined stack (`npm run test:joined`) with
  VX14's fake vendors. A harness (`scripts/run-examples.mjs`, built from `run-samples.mjs`)
  constructs `ctx` with a test runner device, approves enrollments as the local owner as
  `run-samples.mjs` does, auto-confirms dry runs, runs `cleanup.js`, and writes `transcript.json`.
- **Checks per example:** it finishes without error; observed operations equal `uses`; total
  charge ≤ `cost`, and every dry-run quote equals the charge that followed; `creates` covers every
  created resource and cleanup removes the deletable ones; the transcript is redacted (a test
  fails on anything shaped like a key, token or secret); the transcript is current (drift test).
- **Manifest and link checks (every site):** every link resolves through the four manifests
  (sibling manifests fetched from their repos at a pinned commit in CI, or from production nightly,
  Q6); every operation in OpenAPI has a reference entry; every concept has a page; every example
  is embedded by at least one page; every error code that a route can return has an entry.
- **Runner (Playwright):** edited code cannot read the parent page, cookies or the runner's key;
  `fetch` to a fifth host is refused; a billable call waits for confirmation and a refused one
  sends nothing; a 402 stops the run; "End session" revokes; a shared fragment needs two clicks.
- **Read-only samples** keep their existing CI (`run-samples.mjs`, subetha's sample tests).
- **Production:** a live-check entry in [docs/ops/live-checks.md](../docs/ops/live-checks.md)
  (owner, small budget): run one example per site and one interop recipe from the published docs
  with a real account, record spend, clean up.

## 8. The shared kit

- **Source:** `packages/docs-kit/` in the DBA repo. It holds plain ES modules and one CSS file
  (runner client, editor, search UI, link previews, reference renderer, transcript viewer), plus
  Node scripts (manifest builder, index builder, reference generator, example harness, link
  checker). Styling uses CSS custom properties, so each site keeps its look, light/dark and
  390 px phone width.
- **Releases:** immutable `frontend/docs-kit/vX.Y.Z/` as with the SDK and frame. Siblings vendor a
  pinned release with `scripts/sync-docs-kit.mjs` (copies files and checks an integrity list, like
  the tool-catalog sync). The runner origin always serves the latest release, and its protocol is
  versioned so older kits keep working.
- **Runner origin:** a static route of the DBA Worker on `run.devicebasedauth.org` (one DNS record
  and a route; no new Durable Object, no new billable operation).
- **File sizes:** kit modules stay under 32 KiB each; examples' `transcript.json` under 64 KiB
  (examples that would exceed it are split).
- **Cost:** the docs add no new paid operations. Runner enrollment, credentials, renewals and every
  call the reader confirms are charged at existing prices, on the reader's account and with the
  quote shown first. The search index and manifests are static files. If DX10's MCP tool is added,
  it is free and rate-limited like other static reads; if measurement shows it is not cheap, it
  gets a price that passes the floor rule.

## 9. Work items and order

| ID | Item | Repos | Depends on |
|----|------|-------|------------|
| DX1 | `dba-docs/1` manifest spec, schema and vectors; entry kinds and IDs (§3); concept file format; manifest builder and link checker in the kit | DBA | — |
| DX2 | Reference generator (§6.1) with access, billable, price and error entries; error tables collected for hashbin and cronly | DBA, then each sibling | DX1 |
| DX3 | Example format and CI harness (§4, §7): transcripts, observed `uses`, cost bound, redaction and cleanup checks; first DBA examples converted from `docs/samples/` | DBA | DX1 |
| DX4 | Runner (§5): origin, isolation, runner credentials by app manifest, priced `ctx.fetch`, editor, preview from transcript, created-resources panel; Playwright tests | DBA (ops: DNS) | DX3 |
| DX5 | Search (§6.3): index builder, federated UI, CORS on the four indexes | all four | DX1 |
| DX6 | Kit release v1 and sibling adoption: sync script; subetha builder emits the manifest; hashbin and cronly pages get metadata; each site's reference generated | hashbin, cronly, subetha | DX2–DX5 |
| DX7 | **Wave 1, per service** (§10.1): concepts and examples for each site | all four | DX6 |
| DX8 | **Wave 2, interop** recipes (§10.2) on DBA, linked from each site | DBA + all | DX7 |
| DX9 | **Wave 3, vendors** recipes (§10.3) for built integrations; `not_live` shown where the live check is still open | DBA + all | DX8 |
| DX10 | Machine-readable: manifests and concepts in `llms-full.txt`; `docs_search` MCP tool; examples listed as MCP prompts | all four | DX5 |
| DX11 | Live checks on production (§7) and a docs-coverage report (operations without examples, concepts without pages), published with the build info | DBA | DX7 |

DX1, DX2 and DX5 can run in parallel. DX4 is the largest item and the one that needs most review,
for isolation and money.

## 10. Coverage

Only built features get runnable examples. Each list grows with the STATUS rows. A feature whose
live check is open (🟨 in STATUS) is documented with status `not_live`, and its page says so.

### 10.1 Wave 1: each service on its own

- **DBA**: enroll a browser device and call `whoami` with DPoP; inspect and evaluate a credential
  (the playground's checks as cells); build grants with `where`/`when`/`net` and see why a request
  is denied; verify a request in a Worker (`worker-middleware.mjs`) and in Node; revocation and a
  status-list check; renewal and rotation; quote anything with `?dry_run=1`; gates: add a TOTP or
  webhook gate and require it; fleet enrollment tokens; app manifests; address lists; OIDC
  sign-in for a relying party; MCP `/mcp` tools. Read-only: Python and Go verifiers, Android, iOS,
  TPM, OS keychain, CLI.
- **hashbin**: upload and retrieve content by id; aliases; pins, retention and their cost; publish
  steps; provenance statements read; deposits and balance; the hashbin SDK; hosted apps (textpad).
- **cronly**: create a job with an `http` action; schedules; run history; webhook triggers; spend
  caps; browser apps; the cronly SDK.
- **subetha**: publish and subscribe (poll, SSE, WebSocket from the runner); filters and `since`;
  tokens and their scopes; topic policies; endpoints and subscriptions; E2EE topic keys; dry runs
  and idempotency; transforms and `ask` (once a provider link exists, else preview).

### 10.2 Wave 2: interop (J-series and S-rows)

- Sign in to each sibling with devicebasedauth.org and link the account (S1, S2, S15).
- One device credential, three sites: an app manifest for hashbin, cronly and subetha with budgets
  (J5).
- Joined balances and summaries; refresh costs (J1–J3).
- A cronly job that publishes to hashbin with a job credential, then notifies a subetha topic
  (J6, from `joined-jobs.mjs`).
- Site events: cronly `run.finished` and hashbin `content.published` into a subetha topic and a
  cronly trigger (J7, `joined-events.mjs`, `joined-link-events.mjs`).
- Revocation everywhere: revoke on DBA and watch each sibling refuse (`joined.mjs`).
- Outages and expiry: what each site returns when another is down (`joined-resilience.mjs`, as a
  read-only walkthrough with its transcript).

### 10.3 Wave 3: vendors (B12–B17, as built)

Each recipe names the vendor entries it touches and the reader's prerequisites at that vendor.
Where a step happens outside the browser (a GitHub workflow, `gcloud`, `az`), the page shows that
file or command read-only, with the transcript from CI's fake vendor.

- **GitHub**: keyless CI with `setup-dba` and a trust policy (VX5); publishing to hashbin with a
  provenance statement from Actions (VX12, `hashbin-publish`); cronly triggers verified from
  GitHub webhooks.
- **Anthropic / Claude**: a provider link and a broker call (`/api/v1/claude/messages`, VX10);
  Managed Agents sessions and cronly `agent_session`, including finishing from webhooks; DBA as a
  Claude connector and the gateway `/mcp/all` (VX6, VX8); agent keys (VX9); subetha transforms and
  `ask`; hashbin publish steps.
- **OpenAI**: an OpenAI link, `/openai/responses` including background responses; ChatGPT as a
  connector client (private_key_jwt, VX6).
- **Google**: a Google Cloud link (WIF) and a Vertex broker call; Google Chat notifications through
  subetha; `require.google` org requirements (VX7).
- **Microsoft**: an Azure link and a Foundry broker call; Teams notifications through subetha;
  `require.entra`.
- **Cross-vendor**: org requirements in grants; the `group` gate; provider lifecycle events to a
  subetha topic; Web Bot Auth and the agent-traffic refusals.
- **Infrastructure vendors** (concept pages and short recipes, not vendor-account examples):
  Stripe deposits and receipts on each site, Clerk and DBA sign-in, subetha's Twilio, SES, APNs,
  FCM and webhook transports, Cloudflare Worker verification.

## 11. Open questions for the owner

| # | Question | Proposal |
|---|----------|----------|
| Q1 | Runner origin | `run.devicebasedauth.org`, served by the DBA Worker. A separate origin is required for isolation (§5.1). |
| Q2 | Default runner budgets | $1 per site and $2 combined per month; 24-hour credentials. |
| Q3 | Examples for security settings (gates, API keys, `dba:*`) | Read-only with transcripts. The runner never requests actions that need re-verification. |
| Q4 | Editor | Plain `<textarea>` with kit colouring (no dependency). Alternative: vendor a prebuilt CodeMirror 6 ESM bundle as a pinned data file (~150 KiB, over the 64 KiB limit unless split, so it needs a new size rule). |
| Q5 | Migrate hashbin and cronly HTML docs to Markdown with subetha's builder; replace hand-written route tables with the generated reference | Yes for route tables. Markdown migration only when a page is rewritten anyway. |
| Q6 | How CI on one repo sees the other sites' manifests | Pinned sibling commits in CI (as the joined stack does), plus a nightly production check that only reports. |
| Q7 | Analytics | None beyond what the sites log today: no tracking of searches or edits (the acceptable-use stance, L11). |

## 12. Not in scope

A hosted sandbox or free test balances (D38 chose production). Python, Go or CLI execution in the
browser. Translations. Video. Docs for internal admin and operator pages.
