---
name: enhance-for-hashbin
description: Port a Claude artifact, ChatGPT widget/site, or Google AI Studio / Gemini Canvas page to hashbin.org using the devicebasedauth.org frame and model broker, strip vendor secrets, and attach signed provenance.
---

# Enhance a page for hashbin.org

Republish an AI-generated page on hashbin.org with a custom URL, content addressing, signed
provenance, server-side storage, schedules, push notifications and device-bound access.

## Import rules

- Always take the source from the user's side (saved file, exported HTML/Markdown, or local repo).
  Never ask our servers to fetch `claude.ai`, `chatgpt.com` or AI Studio origins.
- If the source came from someone else's shared artifact, ask the user to confirm they have
  permission to republish it.
- Never publish embedded vendor API keys (`GEMINI_API_KEY`, `sk-ant-…`, `sk-…`, `AIza…`, `dbak_…`,
  `dbag_…`).

## Unified porting table

| Source pattern | Replacement on hashbin.org |
|----------------|----------------------------|
| Claude artifact storage (`window.storage`, `window.claude`) | Hashbin per-viewer or shared storage through the DBA embeddable frame (`/frame/v1.1/`) |
| ChatGPT widget / MCP Apps (`window.openai.callTool`, `setWidgetState`, `uploadFile`, `ui/*` bridge) | Direct calls to the four sites through the DBA frame; `uploadFile` → Hashbin upload; `setWidgetState` → Hashbin storage; remove `requestCheckout` (link to the site's top-up page instead) |
| AI Studio / Gemini Canvas (`GEMINI_API_KEY`, `GoogleGenAI`, `generativelanguage.googleapis.com`) | Remove the browser key and call DBA's model broker (`POST /api/v1/gemini/generate`, `/claude/messages`, or `/openai/responses`) through the frame |
| Direct vendor API calls (`api.anthropic.com`, `api.openai.com`) | DBA's model broker with a J5 `dba_app:1` manifest naming allowed models, `limits.max_output_tokens`, `limits.payers` and a monthly spend cap |

## Check, publish and attach provenance

1. Run `dba enhance-check <file...>` locally to fail on embedded secrets and list remaining
   host-specific runtime calls from the porting table.
2. Add a `dba_app:1` manifest so viewers consent once to the sites and budgets the page needs.
3. Publish to hashbin.org, then sign a provenance statement (`POST /api/v1/provenance` with source
   kind `claude.artifact`, `chatgpt.work`, `chatgpt.site`, `google.ai_studio` or
   `google.gemini_canvas`) and attach it (`POST /api/content/<cid>/provenance`).
4. Add ongoing capabilities if the user wants them: recurring updates with `cronly_apply_change`,
   notifications with `subetha_estimate_cost` and `subetha_publish`, or status panels with
   `joined_balances`.

## Reverse mode (back into an AI host)

When turning a hashbin.org page into a single-file Claude artifact or an MCP App widget, replace
direct frame calls with the gateway's connector tools (`joined_balances`, `cronly_recent_runs`,
`subetha_poll`) and keep all approvals and gates on `devicebasedauth.org`.
