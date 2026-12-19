# The interactive docs' runner (owner steps)

The runner runs the docs' examples on production with the reader's own account
(todo/interactive_docs.md §5, task B18 DX4). It is static files on its own registrable domain,
`dba-run.dev`, so the runner credential it holds and the reader's edited code never share a site
with devicebasedauth.org or the sibling sites. Until the steps below are done, example pages offer
no Run or Preview button; they say the runner is not available yet and show CI's transcript.

## What is in the repository

| Piece | Where |
|-------|-------|
| Sources | `packages/docs-kit/runner/` (trusted frame `index.html` + `trusted.js`, code frame `code.html` + `code.js`) |
| Built site | `runner-site/`, written by `node scripts/build-docs.mjs` with the kit modules, the SDK bundle, `config.json` and `_headers`; a test fails on drift |
| Security headers | `runner-site/_headers`, from `packages/docs-kit/node/runner-site.mjs`: the trusted frame may be framed only by the four docs origins and may connect only to the four sites' APIs and the status lists; the code frame is sandboxed, has `connect-src 'none'`, and may be framed only under the runner and the docs |
| Deploy config | `wrangler.runner.toml`: an assets-only Worker, `dba-docs-runner-prod`, custom domain `dba-run.dev` |
| Deploy step | `.github/workflows/deploy.yml`, last step, only when the GitHub variable `DBA_RUNNER_DEPLOY_ENABLED` is `true` |
| MCP | `/mcp` refuses browser origins other than the app's, except `DOCS_RUNNER_ORIGIN` in `wrangler.toml` (`https://dba-run.dev`; locally `http://127.0.0.1:8789`); change it with the domain |
| Switch on the docs | `runner: { origin, enabled }` in `scripts/docs-config.mjs`, published as `frontend/docs/kit-config.json` |

## Turning it on

1. Register `dba-run.dev` (any registrable domain different from the four sites works; if you
   pick another, change `RUNNER_ORIGIN` in `scripts/docs-config.mjs` and the route in
   `wrangler.runner.toml`, then run `npm run docs:generate`). Add it as a zone to the same
   Cloudflare account as devicebasedauth.org. `.dev` is on the HSTS preload list, so it is
   HTTPS only, which the runner needs anyway.
2. Make sure the deploy token (`CLOUDFLARE_API_TOKEN`) can edit Workers and custom domains on that
   zone.
3. Set the GitHub variable `DBA_RUNNER_DEPLOY_ENABLED=true` (environment `production`) and run the
   Deploy production workflow (or push to `main`).
4. Check the deployed headers:

   ```bash
   curl -sI https://dba-run.dev/ | grep -i content-security-policy
   ```

   ```bash
   curl -sI https://dba-run.dev/code | grep -i content-security-policy
   ```

   The first must end in `frame-ancestors https://devicebasedauth.org https://hashbin.org
   https://cronly.org https://subetha.us`. The second must start with `sandbox allow-scripts` and
   contain `connect-src 'none'`.
5. Set `enabled: true` in `runner` in `scripts/docs-config.mjs`, run `npm run docs:generate`, and
   commit with a task B18 note. Example pages then show Run and Preview.
6. Open https://devicebasedauth.org/docs/examples/whoami.html, press Preview (it spends nothing),
   then Run on production with a funded account: approve the runner, confirm the read (12 µ$ on 2026-12-18), and
   check that End session revokes the runner's credential on the dashboard.

## Turning it off

Set `enabled: false` in `scripts/docs-config.mjs` and deploy: pages stop offering the runner at
once. To also take the site down, delete the `dba-docs-runner-prod` Worker in the Cloudflare
dashboard and unset `DBA_RUNNER_DEPLOY_ENABLED`. Runner credentials already issued expire within
24 hours, or can be revoked from the dashboard (app name "docs-runner").

## Dashboard handoffs

An example step that changes a security setting (a gate, for now) is never made by the runner.
The runner shows **Open the dashboard**, which opens `/app.html#<page>&prefill=<json>`;
`frontend/js/dashboard-prefill.js` fills that page's form, marks it "Filled in by a
devicebasedauth.org docs example", removes the values from the address bar and submits nothing.
The owner checks the form and submits it with the page's own checks (a recent sign-in for gates),
then presses **I have done it, continue** in the runner, whose next step reads the result back.
Only forms listed in `PREFILL_FORMS` can be filled (`gate-webhook-form` and `gate-totp-form`), since any
page can make such a link. The sign-in gates form is deliberately not listed: a wrong value there
could lock the owner out. CI completes the same step by making the form's API call (`api` in the
example's `handoffs`) as the local owner, and the transcript lists it.

## Problem reports

The runner's opt-in **Report a problem** button posts to `POST /api/v1/docs/feedback`. It is free,
under the cost-safety brake, limited to 5 reports a day per address and 200 a day in all, and
reports are kept 90 days with no address stored. Read them as the operator account
(`DBA_OPERATOR_ACCOUNT`), with a dashboard session token (Clerk) in `DBA_SESSION`:

```bash
curl -s https://devicebasedauth.org/api/v1/docs/feedback -H "Authorization: Bearer $DBA_SESSION"
```

Each item is `{ id, received_at, example, step, error_code, kit, note }`; `next_cursor` pages back.

## Local runs

```bash
npm run dev:local
```

```bash
node scripts/serve-runner.mjs
```

Then open http://localhost:8787/docs/examples/whoami.html?runner=http://127.0.0.1:8789. 127.0.0.1
and localhost are different sites to the browser, as the runner's domain is on production.
