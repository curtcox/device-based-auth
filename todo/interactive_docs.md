# Interactive documentation for the four sites (plan)

Status: **in progress** (STATUS B18; decision D38): DX1, DX2 (DBA), DX3 (DBA) and DX5 (DBA) built; see §13. Written 2026-12-01 to be picked up cold. Like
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

## 1. Decisions (D38, owner, 2026-12-01 and 2026-12-02)

| Question | Choice |
|----------|--------|
| Where the docs live | **Per site, with a shared docs kit.** Each site keeps its docs on its own domain. One kit (metadata schema, example format, runner, search, reference generator, CSS hooks) is shared by all four. Search is federated across the four sites. Recipes that span sites (interop and vendors) live on DBA and are linked from each site they touch. |
| Where "Run" executes | **Production, with the reader's own account.** A dry run prices each billable call, and the reader confirms it before the real call. A capped credential bounds what edited code can spend or do (§5). There is no hosted sandbox. CI still runs every example against the local four-site stack (§7). |
| Which languages run in the browser | **JavaScript and HTTP.** HTTP cells also produce a copyable `curl` / `dba curl` form. Python, Go, Swift, Java, Rust, TPM shell and CLI samples are shown read-only: tested in CI, with steps to run them locally. |
| First audience | **Integrators**: developers building on the services. Order of work: per-service reference, concepts and examples first (wave 1), then interop recipes (wave 2), then vendor recipes (wave 3) (§9). |
| Details (Q1–Q7, 2026-12-02) | As recommended in §11: separate runner domain with a network-less code frame; $0.50 per site and $1 combined budgets; dashboard handoffs for security settings; textarea editor; cronly to Markdown; synced sibling manifests; no analytics, opt-in problem reports. |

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

Page formats (Q5): **cronly** moves to Markdown with subetha's builder in DX6, since it has only two
HTML pages and its longer docs are already Markdown. **hashbin** keeps its HTML pages and moves
each to Markdown only when it is rewritten anyway. **DBA** stays HTML, where its `data-sample`
checks live. The plan works with both formats.

## 4. Examples

### 4.1 Format

An example is a directory under the owning repo's `docs/examples/<slug>/` (interop and vendor
recipes are in DBA's), holding:

- `example.json`: `id`, `title`, `summary`, `sites` (audiences touched), `uses` (operation, concept,
  tool and error IDs), `vendors`, `requires` (§4.3), `cost` (the upper bound in µ$, checked in CI,
  §7), `creates` (resource kinds it leaves behind, §5.5), `handoffs` (dashboard steps, §5.2),
  `languages`, `status`.
- `steps/NN-<name>.js` or `steps/NN-<name>.http`: ordered cells. A JS cell is an ES module
  exporting `run(ctx)` (the shape subetha's TS samples already use). `ctx` holds `fetch`
  (the runner's priced, signed fetch, §5.3), `sites` (base URLs), `dba` (the runner's device,
  read-only: public key, thumbprint and decoded credentials; signing happens only inside the
  trusted frame as part of `ctx.fetch`, so edited code cannot get signatures over arbitrary
  payloads), `state` (values passed between cells), `log`, `show` (render a table, JSON or a
  credential inspection). An HTTP cell is a request template with `{{state.x}}` substitutions.
  The runner sends it through `ctx.fetch`, and the page shows it as an HTTP request, a `dba curl`
  command and a `fetch` call. A step that changes a security setting is a **handoff** to the
  dashboard instead of a cell (§5.2), listed in `example.json` as `handoffs`.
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

- **Its own registrable domain** (working name `dba-run.dev`, Q1), not a subdomain of any of the
  four sites. A subdomain is the same *site*, so browsers would still attach that site's
  `SameSite` cookies; a separate domain can never receive any of the four sites' cookies, whatever
  they change later. hashbin's content domain (`256t.us`) is the precedent.
- **Two frames.** The docs page embeds the runner's **trusted frame** and talks to it by
  `postMessage`. The trusted frame holds the device key (IndexedDB), the credentials and the
  reader's saved edits, and does all signing, pricing and sending (§5.3). Inside it, the reader's
  code runs in a **code frame**: `sandbox="allow-scripts"` (an opaque origin, so no storage and no
  cookies), served with a CSP of `default-src 'none'; script-src blob:` and `connect-src 'none'`.
  The code frame has no network at all. Its only way out is a `postMessage` request to the trusted
  frame, which `ctx.fetch` wraps. Nothing in the code frame can recover a real `fetch`, because
  there is none to recover.
- The trusted frame serves no cookies. Its CSP is `default-src 'none'; script-src 'self';
  connect-src` (the four API origins only); `frame-ancestors` lists the four docs origins only.
  It accepts messages only from those four origins and from its own code frame (checked by
  `event.source`, since the code frame's origin is `null`).
- Output is rendered by the trusted frame from structured data with the kit's escaping helpers.
  Response bodies are treated as untrusted, as the credential inspector already treats credentials.
- Each run has a wall-clock limit (60 s, with a button to extend it) and a request limit (100 per
  run). "Stop" removes the code frame.

### 5.2 The runner's credentials

On first use the trusted frame makes a non-extractable P-256 key in its IndexedDB and enrolls through
the normal approval page. It asks for two credentials, both shown on the dashboard under the app
name "devicebasedauth.org docs runner":

- **Siblings:** one composite app manifest (J5) whose `origins` is the runner's origin, with up to
  three grants (hashbin, cronly, subetha). Actions are the union of what the reader's chosen
  examples need (from their observed `uses`), never wildcards. Budgets default to $0.50 per site
  and $1 combined per month (Q2); a live check costs about 300 µ$, so that covers well over a
  hundred runs. The approval page lets the reader narrow the actions and lower or raise the budgets.
- **DBA itself:** an ordinary credential for the `devicebasedauth.org` audience with only the
  non-sensitive actions the examples use (reading credentials, quoting, evaluating grants, issuing
  for a test device). No `dba:*` action that needs re-verification is ever requested (Q3).

**Security settings** (gates, API keys, re-verified `dba:*` actions) are never done by the runner.
An example that changes one runs every step it can. At the sensitive step it opens the dashboard
page for that setting in a new tab, with the form prefilled from `ctx.state` (passed in the URL
fragment, never secrets); the reader checks and submits it there, through the dashboard's own
re-verification, and returns to continue. The next cell reads the result back with a read-only
call. Each handoff is listed in `example.json` `handoffs` (step, dashboard page, fields). CI
completes handoffs as the local owner. Signed-out readers see the transcript.

Both last 24 hours by default (7 days at most) and renew only while the reader keeps using the
runner. "End session" revokes both and deletes the key. When an example needs an action the
current credentials lack, the runner asks for a new approval naming only the added actions. It
never re-requests silently. The credentials' grants bound what edited code can do, and their
spend caps bound what it can cost.

### 5.3 Priced calls

`ctx.fetch` is the reader's code's only network path: it posts the request to the trusted frame
(§5.1), which does the rest and posts back the response. For each request the trusted frame:

1. resolves the operation (§4.2) and refuses hosts that are not one of the four sites;
2. attaches DPoP and the right credential for the audience;
3. if the operation is billable, sends it first with `?dry_run=1` and shows the quote: operation,
   price in µ$ and dollars, the reader's balance on that site, the cap left on the credential;
4. waits for **Confirm** (or **Confirm all up to N µ$ this run**, a per-run allowance the reader
   sets, which defaults to the example's `cost` bound and never more than the credential's cap);
5. sends the real request with an `Idempotency-Key`, and records the charge from the response's
   balance headers.

A running total per site sits beside the output, and the last 50 runs, with what each spent, are
kept in the trusted frame's local storage. A 402 from any site stops the run and shows the deposit link
the site returned. Free reads (`whoami`, balances, dry runs) skip the confirmation.

### 5.4 Editing

- **Editor:** a `<textarea>` with a line-number gutter, tab indentation and light syntax colouring
  done by the kit. No framework and no bundler, per the frontend convention. It is the most
  accessible choice and works on phones (Q4).
- **One editor interface** (`mount(el, { value, language, readOnly, onChange })`, `getValue()`,
  `setValue()`, `destroy()`), so a tiny editing library (CodeJar, ~2 KiB) or a prebuilt
  CodeMirror 6 bundle can replace the textarea later without touching the runner.
- **Reset** restores the published cell. **Diff** shows the reader's changes. Edits persist per
  example in the trusted frame's local storage.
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

### 5.7 Feedback, without tracking

The docs add no analytics: no page counts, no record of searches or edits (Q7, the no-tracking
stance of L11). Each example has an opt-in **Report a problem** button. It shows the reader exactly
what it will send (example id, the failing step, the error code, the kit version and an optional
note) and sends only that, to a free, rate-limited `POST /api/v1/docs/feedback` on DBA that keeps
reports for 90 days and lists them on the operator dashboard. Usage needs no new tracking: each run
is a real, audited request from a device enrolled under the docs-runner app name, so runner
enrollments and the operations examples call are already countable from existing records.

## 6. API reference, concepts and search

### 6.1 Generated reference

A kit script, `docs-kit reference`, turns a site's OpenAPI and route metadata into
`/docs/api/<tag>.html` pages with one anchor per operation. Each anchor has its parameters, request
and response schemas, access (DBA: the `API_ROUTES` access declaration; siblings: their
equivalent), billable or free with the price entry, the errors it returns, a **Try it** panel (the
DBA API explorer generalised into the kit, running through the same runner, §5), and "Examples
using this". The hand-written API pages (hashbin `docs/API.md`, subetha `docs/api.md`) keep their
narrative sections, and their per-route tables are replaced by links into the generated reference
as part of DX6 (Q5).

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
- **Manifest and link checks (every site):** every link resolves through the four manifests;
  every operation in OpenAPI has a reference entry; every concept has a page; every example is
  embedded by at least one page; every error code that a route can return has an entry. Each repo
  keeps copies of the three sibling manifests in `docs/sibling-manifests/`, refreshed by
  `scripts/sync-docs-manifests.mjs` as an ordinary commit, like the tool-catalog sync (Q6), so CI
  is fast and reproducible. A nightly job compares the copies with production and reports
  differences without failing any build.
- **Runner (Playwright):** code in the code frame has no `fetch`, `XMLHttpRequest`, `WebSocket` or
  storage that works, and cannot read the docs page, the trusted frame or the key; a request to a
  fifth host is refused; a billable call waits for confirmation and a refused one sends nothing; a
  402 stops the run; "End session" revokes; a shared fragment needs two clicks; a security-setting
  handoff opens the dashboard and never gives the runner the setting's permission.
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
- **Runner origin:** a separate domain (working name `dba-run.dev`; ops: register it, about $15 a
  year, and add a Cloudflare zone) served as a static route of the DBA Worker. No new Durable
  Object, no new billable operation.
- **File sizes:** kit modules stay under 32 KiB each; examples' `transcript.json` under 64 KiB
  (examples that would exceed it are split).
- **Cost:** the docs add no new paid operations. Runner enrollment, credentials, renewals and every
  call the reader confirms are charged at existing prices, on the reader's account and with the
  quote shown first. The search index and manifests are static files. Problem reports (§5.7) are
  free to send and paid by the operator: one small row each, rate-limited per IP and capped per day,
  with the cost tracked by the cost monitor. If DX10's MCP tool is added,
  it is free and rate-limited like other static reads; if measurement shows it is not cheap, it
  gets a price that passes the floor rule.

## 9. Work items and order

| ID | Item | Repos | Depends on |
|----|------|-------|------------|
| DX1 | `dba-docs/1` manifest spec, schema and vectors; entry kinds and IDs (§3); concept file format; manifest builder and link checker in the kit | DBA | — |
| DX2 | Reference generator (§6.1) with access, billable, price and error entries; error tables collected for hashbin and cronly | DBA, then each sibling | DX1 |
| DX3 | Example format and CI harness (§4, §7): transcripts, observed `uses`, cost bound, redaction and cleanup checks; first DBA examples converted from `docs/samples/` | DBA | DX1 |
| DX4 | Runner (§5): separate domain, trusted and code frames, runner credentials by app manifest, priced `ctx.fetch`, dashboard handoffs, editor interface, preview from transcript, created-resources panel, problem reports; Playwright tests | DBA (ops: domain and zone) | DX3 |
| DX5 | Search (§6.3): index builder, federated UI, CORS on the four indexes | all four | DX1 |
| DX6 | Kit release v1 and sibling adoption: kit and manifest sync scripts; subetha builder emits the manifest; cronly moves to Markdown on that builder; hashbin pages get metadata; each site's reference generated and its hand-written route tables replaced | hashbin, cronly, subetha | DX2–DX5 |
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
  webhook gate (a dashboard handoff) and require it; fleet enrollment tokens; app manifests; address lists; OIDC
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

## 11. Details decided (Q1–Q7)

Options weighed 2026-12-02. **The owner approved every recommendation (★) on 2026-12-02**; they
are part of D38, and the plan's body follows them. The options are kept to show what was weighed.

### Q1: the runner's origin

| Option | Trade-off |
|--------|-----------|
| A. `run.devicebasedauth.org` | One DNS record. But a subdomain is the same *site*, so browsers still attach that site's `SameSite` cookies to its requests. DBA's API uses `Authorization` headers, but Clerk's cookies and the siblings' cookies would need checking now and after every change to them. |
| ★ B. A separate registrable domain (working name `dba-run.dev`), with edited code in a nested sandboxed frame | No cookie of any of the four sites can reach it, whatever they change later. hashbin's content domain (`256t.us`) is the precedent. Costs a domain (about $15 a year) and a Cloudflare zone. |
| C. A `sandbox` iframe alone (opaque origin) | The strongest isolation, but an opaque origin has no IndexedDB, so it cannot keep the device key. Only usable inside A or B. |

**Recommendation: B with C (§5.1).** A trusted frame on the separate domain holds the key, signs,
prices and sends. The reader's code runs in a nested `sandbox="allow-scripts"` frame whose CSP
allows no network at all, and asks the trusted frame for each request. This replaces the earlier
design, a Worker whose `fetch` was swapped out, which code could get around (a nested Worker gets a
fresh `fetch`).

### Q2: default runner budgets

| Option | Trade-off |
|--------|-----------|
| A. $1 per site, $2 combined, 24-hour credentials | Far more headroom than a docs reader needs. |
| ★ B. $0.50 per site, $1 combined, 24-hour credentials | A live check costs about 300 µ$, so $0.50 covers well over a hundred example runs. |
| C. No default; the reader enters a figure at approval | Safest, but one more decision before the first run. |
| D. 1-hour credentials | Less exposure, but a new approval in nearly every session. |

**Recommendation: B.** The approval page can lower or raise it. Each run also has its own allowance,
equal to the example's `cost` bound (§5.3). Short lifetimes keep device rent small.

### Q3: examples that change security settings (gates, API keys, `dba:*`)

| Option | Trade-off |
|--------|-----------|
| A. Read-only, with transcripts | Safe; those pages lose interactivity. |
| B. The runner requests re-verified `dba:*` actions after a fresh sign-in | Edited code would hold DBA's most powerful permissions. Rejected. |
| ★ C. Mixed: the runner does every step it can, and hands the sensitive step to the dashboard with the form prefilled, then continues | The reader makes the real change through the dashboard's own re-verification. No edited code holds the permission. |

**Recommendation: C, with A as the signed-out preview (§5.2).**

### Q4: the editor

| Option | Size | Trade-off |
|--------|------|-----------|
| ★ A. `<textarea>` with the kit's colouring | ~0 | Most accessible, works on phones, no dependency. No completion. |
| B. `<textarea>` plus a tiny editing library (CodeJar, ~2 KiB) and a small highlighter | ~10–25 KiB | Better editing for little cost. |
| C. Prebuilt CodeMirror 6 bundle | ~150 KiB+ | Completion, lint, brackets. Needs a new size rule or splitting. |
| D. Monaco | megabytes | Rejected. |

**Recommendation: A, behind a small editor interface (§5.4)** so B or C can replace it without
touching anything else. Examples are short.

### Q5: page formats on the siblings

| Option | Trade-off |
|--------|-----------|
| A. No migration; metadata added to existing pages | Least work; two source formats remain. |
| B. hashbin and cronly to Markdown with subetha's builder | One format on three sites; hashbin's 15 HTML pages are real work. |
| C. All four, DBA included | Most churn; DBA's pages carry the `data-sample` checks. |
| ★ D. Generated reference replaces hand-written route tables now; cronly moves to Markdown now; hashbin pages move only when rewritten; DBA stays HTML | cronly has two HTML pages and its longer docs are already Markdown, so moving it is cheap. |

**Recommendation: D (§3.3, §6.1, DX6).**

### Q6: how one repo's CI sees the other sites' manifests

| Option | Trade-off |
|--------|-----------|
| A. Check out each sibling at a pinned commit, as the joined stack does | Reproducible, but every repo's CI pulls three others. |
| B. Fetch production manifests in CI | Simple, but unrelated deploys break builds, and builds are not reproducible. |
| ★ C. Each repo keeps copies of the sibling manifests, refreshed by a sync script | Same as the tool-catalog sync. Fast and reproducible; a refresh is an ordinary commit. |
| D. A shared registry repository | A fifth repository to maintain. |

**Recommendation: C, plus a nightly production check that only reports (§7).**

### Q7: analytics

| Option | Trade-off |
|--------|-----------|
| A. None | Matches the no-tracking stance (L11). |
| B. Cookieless page counts (Cloudflare Web Analytics) | A third-party beacon on every docs page. |
| C. Log searches that found nothing | Useful for finding gaps, but it records what people search for. |
| ★ D. A, plus an opt-in **Report a problem** button on each example | Sends only what the reader sees: example id, failing step, error code and an optional note. |

**Recommendation: D (§5.7).** Usage needs no new tracking: each run is a real, audited request
from a device enrolled under the docs-runner app name, so runner enrollments and the operations
examples call are already countable.

## 12. Not in scope

A hosted sandbox or free test balances (D38 chose production). Python, Go or CLI execution in the
browser. Translations. Video. Docs for internal admin and operator pages.

## 13. Progress

- **DX1 (done, DBA):** [spec/docs-manifest.md](../spec/docs-manifest.md) with JSON Schema and
  vectors; the kit in `packages/docs-kit/` (ids, front matter, Markdown, manifest validation,
  reverse links, resolver, link checker); `scripts/build-docs.mjs` builds DBA's docs from
  `scripts/docs-config.mjs`; 35 concept files in `docs/concepts/`; the eight hand-written pages
  carry `dba-docs` blocks. `scripts/build-docs.test.js` fails on drift and broken links.
- **DX2 (done for DBA):** reference pages in `frontend/docs/api/` from the OpenAPI document and
  `API_ROUTES` (access, billable, price links), error codes collected from the source
  (`packages/docs-kit/node/errors.mjs`) with hand-written hints, prices, MCP tools, CLI commands
  and vendors. Large groups split into numbered pages under the 64 KiB limit. hashbin and cronly
  error tables remain (DX6).
- **DX5 (done for DBA):** `/docs/search-index.json` (sharded), the search UI
  (`search-ui.js`, `/` to focus), sibling indexes loaded from `siblings`, CORS on the index and
  manifest, sibling origins in the docs CSP. Siblings publish their indexes in DX6.
- **DX3 (done for DBA):** examples in `docs/examples/<slug>/` (example.json also carries the
  `grants` the runner needs); the shared runner core (`runner-core.js`: priced fetch with dry run,
  confirmation, allowance, idempotency key, DPoP nonce retry, 402 and request-limit stops, HTTP
  cells) and transcripts (`transcript.js`: stable redaction, Preview fetch); the harness
  (`node/harness.mjs`, `scripts/run-examples.mjs`, `npm run test:examples`, in CI) checks
  observed operations = `uses`, spend ≤ `cost`, quote = charge, `creates`, redaction and transcript
  drift. `scripts/run-examples.test.js` replays each example's Preview against its transcript.
  Four DBA examples: whoami, inspect-credential, list-credentials, quote-and-token. An HTTP cell's
  JSON response is saved as `ctx.state.<cell name in camelCase>`.
- **DX4 (built for DBA; live after the ops steps in [docs/ops/docs-runner.md](../docs/ops/docs-runner.md)):** the runner site (`packages/docs-kit/runner/`, built into
  `runner-site/` with its `_headers` by `node/runner-site.mjs`): a trusted frame on its own
  registrable domain (`https://dba-run.dev`; locally `scripts/serve-runner.mjs` on 127.0.0.1:8789,
  a different site from localhost) and a sandboxed, network-less code frame (CSP
  `connect-src 'none'`, fetch/XHR/WebSocket removed, `ctx.fetch` by postMessage). Example pages get
  an editor per cell, Reset, Diff, Share (`#edits=` fragment, two clicks to load and run) and Run /
  Preview. Deviation from §5.4: unsaved edits are kept in the docs origin's localStorage, not the
  trusted frame's, since the code never runs on the docs origin and only the trusted frame signs.
  The runner stays off on production (`kit-config.json` `runner.enabled: false`) until its domain
  is registered and deployed. Problem reports: `POST /api/v1/docs/feedback` (free, under the cost
  brake, at most 5 a day per address and 200 a day in all, kept 90 days in SafetyDO with no
  address stored; `GET` lists them to `OPERATOR_ACCOUNT`).
  Deploy: `wrangler.runner.toml` (assets-only Worker on `dba-run.dev`), the last step of
  `deploy.yml` when `DBA_RUNNER_DEPLOY_ENABLED` is `true`. `frontend/tests/docs-runner.spec.js`
  checks Preview, the code frame's isolation (no fetch, XHR, WebSocket, storage, cookies, parent or
  remote scripts), shared links (two clicks, nothing runs), a live run (approval popup, a fifth
  host refused, a billable call waiting and sending nothing when refused, then charged once when
  confirmed, End session revoking), and a 402 stop with a problem report.
- **DX10 (done for DBA):** `docs_search` on DBA's `/mcp` (free, answered from the published search
  index through the assets binding, same ranking as the search box; `src/services/docs-mcp.js`);
  each example is an MCP prompt (`prompts/list`, `prompts/get`: its steps, cost and how to run it
  in the runner); `frontend/llms-docs.txt` (generated by the kit's `node/llms.mjs`: every concept,
  every example with its steps, and an index of every entry), linked from `llms.txt`. It is a
  separate file because `llms-full.txt` is near its 160 KiB limit. The siblings add theirs in DX6.
- **DX11 (built for DBA; the live check waits for the runner's domain):** `/docs/coverage.json`
  and `/docs/coverage.html` (kit `node/coverage.mjs`), generated with every build: operations no
  example calls, concepts no guide or example uses, error codes without a hint, examples by status
  (at first 5 of 237 operations, 20 of 35 concepts, 11 of 328 error codes). The live checks are
  §4 of [docs/ops/live-checks.md](../docs/ops/live-checks.md).
- **DX6, DBA side (done):** kit v1.0.0 released to `frontend/docs-kit/v1.0.0/` with
  `integrity.json`, its hash pinned in `frontend/docs-kit/releases.json`
  (`node scripts/release-docs-kit.mjs`; a test fails when the kit's sources change without a new
  version). Siblings vendor it with `node ../device-based-auth/scripts/sync-docs-kit.mjs --version
  1.0.5` (the latest) (checks every file and the pinned hash). `scripts/sync-docs-manifests.mjs` copies their
  manifests into `docs/sibling-manifests/` once they publish them (`--check` for a nightly
  report).
- **DX7, DBA wave 1 (started):** three more examples, all free: `discovery` (dba-sites.json,
  audiences, JWKS), `quote-table` (quotes for several operations) and `revocation-status` (the
  status claim, then inspect's authoritative revoked bit). `inspect-credential` read `check`
  where inspect answers `evaluation`, so it showed DENY for a granted action; fixed. Coverage: 8
  of 237 operations, 22 of 35 concepts. Then `grants-and-denials` (the runner's credential
  carries a second grant limited by `when` and `where`; inspect explains each denial) and
  `balance` (`GET /api/v1/account`, then what the balance covers): 9 of 237 operations. Kit
  v1.0.1: transcripts fix calendar periods (`2026-12`, `2026-12-04`), which otherwise changed with
  the day CI ran. `net-grants` (allowed address ranges and a 40 ms round-trip limit, a
  vocabulary 2 credential).
- **Handoffs (§5.2, built):** `handoffs` in `example.json` (`after`, `title`, `page`, `form`,
  `fields` templates over `ctx.state`, and `api`, the call the form makes), checked by the kit.
  The runner opens `/app.html#<page>&prefill=<json>`; `frontend/js/dashboard-prefill.js` fills
  only forms in its `PREFILL_FORMS` list (`gate-webhook-form`, `gate-totp-form`; never the sign-in
  gates form, where a bad value could lock the owner out), marks the form, drops the
  values from the address bar and never submits. Preview shows the step as a note. CI makes the
  `api` call as the local owner and the transcript lists it (`handoffs`). First example:
  `webhook-gate` (prepare an approval service, add it on the dashboard, read it back with
  `dba:gates:read`), then `totp-gate` (only the label is prefilled; the secret is shown once on
  the dashboard and never reaches the runner; CI's gate stays pending). Kit v1.0.2 (also redacts `gate_` ids).
- **Renewal (built):** `renewal` renews the runner's own credential (25 µ$, priced first) and
  reads whoami back with the new version. The trusted frame keeps a renewed credential (its next
  renewal would otherwise be refused as superseded) and refuses `new_key_proof`, so edited code
  can never rotate the runner's credential to a key it made. The harness keeps the renewed
  credential the same way. Kit v1.0.3 fixes a flaky redaction (base64url values starting or
  ending with `-` slipped past `\b`); the drift check prints the first differing line. Left for DBA:
  Worker and Node verification, device gates (handoff), fleet
  enrollment tokens, app manifests, address lists, OIDC sign-in.
- **MCP tools (built):** `mcp-tools` calls `/mcp` as an AI client would (initialize, tools/list
  with each tool's hints, `whoami`, `docs_search`, `evaluate_grants`), all free. `/mcp` now also
  accepts the runner's origin, `DOCS_RUNNER_ORIGIN` (the gateway `/mcp/all` does not). Transcripts
  rewrite date-shaped strings, so steps should not print values such as MCP's protocol version.
- **DX8 (started):** examples that call a sibling or need linked sibling accounts run on the
  four-site stack: `npm run test:joined` ends with them (`scripts/examples-harness.mjs`, shared with
  `npm run test:examples`, which skips them), as the joined owner; `--write-examples` records them,
  against clean clones of the sibling commits CI pins. First: `joined-balances` (J1–J3): turn on
  balance sharing with a dashboard handoff (`joined-consent` added to `PREFILL_FORMS`), then read
  every site's balance with `dba:joined:read`. Balances on the shared stack depend on what ran before
  (CI once differed by 14 µ$ from the recording), so an example may list `varies` keys in
  `example.json`; the CI harness replaces their values with `"<varies>"` before the steps see
  them, keeping the recording, Preview and output stable. Live runs show the real values. Kit v1.0.4 fixes ISO date-times in transcripts
  (`as_of`). Kit v1.0.5 fixes the runner's sibling credential request: it sent
  `format: 'dba_app:1'` with grants keyed by audience, which the server refuses; it now sends the
  spec's `dba_app: 1` with a list of `{ aud, actions, budget_usd_per_month }` (`siblingManifest`
  in `runner-core.js`, tested against the shared validator). Next: recipes that call the siblings
  themselves (J5–J7); they wait for the siblings' published `dba-docs/1` manifests (their DX6),
  since the harness refuses any call that matches no documented operation.
  **Left (sibling repos):** DX6 adoption, then DX7–DX9 content and the siblings' share
  of DX5 and DX10.
