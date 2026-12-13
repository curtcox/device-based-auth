<p align="center"><img src="frontend/logo.svg" alt="DBA logo" width="360"></p>

# devicebasedauth.org

Revocable, device-bound authentication and authorization as a simple pay-as-you-go web service.

Enroll a device — a browser, phone, laptop, server, script or AI agent. It generates and keeps its
own private key; devicebasedauth.org issues it a signed, human-readable credential listing exactly
what it may do, on which site, at which times and in which places. Servers verify credentials
offline for free, or online (metered) for instant revocation, usage limits and owner approval.
Owners see every credential they issued and can revoke any of them at any time. An account can be
created with nothing but a device and a card: no password, and no sign-in provider
([docs](frontend/docs/accounts.html)).

Sibling of [hashbin.org](https://github.com/curtcox/hashbin.org) and
[cronly.org](https://github.com/curtcox/cronly): Cloudflare Workers, Durable Objects and R2, Clerk
(optional), and a prepaid balance held in [tally](https://github.com/curtcox/tally), the micro-dollar
ledger the four sites share; no subscription.

**Status:** live at https://devicebasedauth.org since 2026-11-22. Since 2026-12-09 money is in tally:
people top up there and give DBA an allowance, and paid operations draw on it (DBA no longer takes
cards itself). What is done and what is left: [TASKS.md](TASKS.md).

## What's here

| Part | Where |
|------|-------|
| Credential format, evaluation rules, events, frame, conformance vectors | [spec/](spec/) |
| The service (Cloudflare Worker + Durable Objects), vendor adapters in `src/providers/` | [src/](src/) |
| `@devicebasedauth/verify`: zero-dependency verifier and site helpers | [packages/verify/](packages/verify/) |
| Python and Go verifiers (same vectors) | [packages/verify-python/](packages/verify-python/), [packages/verify-go/](packages/verify-go/) |
| Browser SDK (`/sdk/v1.6.0/dba.js`, SRI-pinnable) and embeddable frame (`/frame/v1.2/`; `/frame/v1.4/` adds durable gate requests) | [packages/browser-sdk/](packages/browser-sdk/) |
| `dba` command-line tool | [packages/cli/](packages/cli/) |
| AI-client plugin and skills; Apps Script and Looker Studio connectors | [packages/plugin/](packages/plugin/), [packages/apps-script/](packages/apps-script/), [packages/looker-studio/](packages/looker-studio/) |
| Website: dashboard, approval page, developer tools, docs, pricing | [frontend/](frontend/) |
| Samples run in CI (shell, Node, Worker, Python, Go, Android/JVM, iOS/Swift, TPM, four-site stack) | [docs/samples/](docs/samples/) |
| Pricing, runbooks, security review log | [docs/](docs/) |
| Sibling-site rollout | [integrations/](integrations/) |
| Design and plans | [todo/master_plan.md](todo/master_plan.md), [todo/](todo/) |

## Try it locally

```bash
npm install
```

```bash
npm run dev:local
```

Open http://localhost:8787/app.html, sign in with any local name, add development credit, then
enroll a device from another terminal:

```bash
DBA_ORIGIN=http://localhost:8787 node packages/cli/dba.js enroll --aud hashbin.org --action hashbin:content:write
```

Open the printed approval link, approve, and the CLI saves its credential. `node packages/cli/dba.js status`
shows what it may do; `node packages/cli/dba.js headers POST https://hashbin.org/api/content` prints the headers a server
would verify.

## Verify on a server

```js
import { createVerifier } from '@devicebasedauth/verify';
const dba = createVerifier({ audience: 'example.com' });
const result = await dba.verifyRequest(request, { action: 'example:write' });
if (!result.allow) return new Response(result.code, { status: result.status });
```

## Tests

```bash
npm test
```

```bash
npm run test:samples
```

```bash
npm run test:e2e
```

Contributors and agents: start with [AGENTS.md](AGENTS.md).
