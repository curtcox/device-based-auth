// Hand-written text the generated reference adds to what the source already says
// (scripts/docs-config.mjs): price summaries the pricing page does not have, hints for the most
// common error codes, the vendors the site uses, and search synonyms.

/** [title, summary] for prices without an entry in frontend/js/prices.js. */
export const PRICE_SUMMARIES = {
  event_token: ['Site event token', 'A short-lived token a sibling site uses to send site events to a joined topic.'],
  event_receipt: ['Site event receipt', 'One site event accepted and forwarded to its subetha topic.'],
  provider_event: ['Provider lifecycle event', 'One vendor lifecycle event (installation, membership, link change) recorded and delivered.'],
  provider_token: ['Provider token', 'A short-lived vendor token minted through a provider link.'],
  provider_proxy: ['Provider proxy call', 'One vendor API call made through the operator app on your behalf.'],
  provider_proxy_mib: ['Provider proxy data', 'Each MiB of a proxied vendor response beyond the first.'],
  provider_watch: ['Provider watch', 'One watch route kept for 30 days of renewals.'],
  provider_watch_event: ['Provider watch delivery', 'One watch route delivery, with the changed item read for it.'],
  directory_sync: ['Directory sync', 'One daily Google Directory, Entra or GitHub reconcile run.'],
  directory_fact: ['Directory fact', 'Each roster fact a directory sync writes.'],
  gate: ['Gate request', 'A gate asked to approve a request (device, TOTP or passkey gate).'],
  gate_webhook: ['Webhook gate request', 'A webhook gate asked to approve a request.'],
  gate_vendor: ['Vendor gate request', 'A gate answered through a vendor (a group gate checked against a roster).'],
  confirm: ['Confirmation', 'A confirmation proof issued for a credential that requires one.'],
  address_list: ['Address list', 'Register an address list (published network ranges for net constraints).'],
  address_list_day: ['Address list day', 'Each day a published address list is kept and served.'],
  trust_change: ['Trust policy change', 'Create or change a workload trust policy.'],
  link_token: ['Link token', 'A vendor access token from a provider link.'],
  workload_exchange: ['Workload exchange', 'Exchange a CI or cloud identity token for a workload credential.'],
  group_invite: ['Group invite', 'An invite to a group gate.'],
  identity_exchange: ['Identity exchange', 'Exchange a vendor identity assertion for a DBA credential.'],
  gateway_call: ['Gateway call', 'One tool call through the MCP gateway (/mcp/all).'],
  broker_fee: ['Broker fee', 'The fixed fee for one model broker call; the vendor bills its own usage.'],
  provenance_sign: ['Provenance signature', 'One provenance statement signed for a publish.'],
  operator_tokens: ['Operator-paid tokens', 'The fixed part of an operator-paid model call; usage is billed at 1.64 × the vendor list price.'],
  operator_media: ['Operator-paid media', 'An operator-paid model call that carries inline images or documents.'],
  moderation: ['Moderation', 'One OpenAI moderation call in the operator organization.'],
  ca_create: ['Certificate authority', 'Create a certificate authority of your own (its key and CSR), with a year of its record.'],
  ca_upload: ['CA certificate upload', 'Upload or renew the signed certificate of your certificate authority, with a year of its record.'],
  link_call: ['Provider link call', 'One SMS, spoken call or text to speech made with your own Twilio or ElevenLabs link; the vendor bills its usage to you.']
};

/** Error codes worth a hand-written summary and what to do about them. */
export const ERROR_HINTS = {
  insufficient_balance: { summary: 'The account cannot pay for this operation.', hint: 'Add credit on the dashboard (the response includes a deposit link), or quote first with ?dry_run=1.' },
  credential_required: { summary: 'The request has no credential.', hint: 'Send Authorization: DBA <credential> with a DPoP proof, an API key, or a session.' },
  insufficient_scope: { summary: 'The credential or key does not allow this operation.', hint: 'Ask for a credential or key with the scope the operation names in its Access line.' },
  replayed_proof: { summary: 'A DPoP proof was used twice.', hint: 'Make a fresh proof (new jti, current iat) for every request.' },
  invalid_json: { summary: 'The request body is not a JSON object.' },
  body_too_large: { summary: 'The request body is larger than the route accepts.' },
  not_found: { summary: 'The thing named does not exist, or is not yours.' },
  use_rtt_nonce: { summary: 'The account\'s sign-in rule for this site limits the round trip, so the sign-in is being timed.', hint: 'Send rtt_nonce back at once: POST /api/v1/rtt { key, nonce } for each further sample (rtt.samples_left), then /oauth/authorize again with rtt_key and the last rtt_nonce. The consent page does this itself.' },
  rtt_nonce_invalid: { summary: 'The round-trip nonce was not given to this page at this address in the last 10 seconds.', hint: 'Send each nonce back as soon as it arrives, from the same network, with the same key.' },
  dashboard_net_not_allowed: { summary: 'A dashboard request came from outside the networks the account allows for its dashboard.', hint: 'The answer\'s address is what devicebasedauth.org saw. Sign in from an allowed network, or use a recovery code (POST /api/v1/session/recover) to let this session in for an hour and change the rule. API keys are not covered by the rule.' },
  server_route_unsupported: { summary: 'A grant may only be used through its owner\'s relays (net.server.route), and this client cannot send through one.', hint: 'Use dba curl --dba-relay=URL with an inline dba relay whose upstream is the site; dba headers, dba sign and browsers cannot.' },
  not_audience_owner: { summary: 'Only the account that owns an audience can publish address lists for it.', hint: 'Sign in as the account that registered the audience (GET /api/v1/audiences?mine=1 lists yours), or leave out audience for a list of your own.' },
  audience_list_scope: { summary: 'An audience\'s address list was named outside a grant for that audience.', hint: 'Name it only in a grant whose actions are all in that audience\'s namespace, on a credential whose aud includes the audience; use a list of your own for anything else.' },
  net_rule_excludes_you: { summary: 'A new dashboard network rule would refuse the request that sets it.', hint: 'The answer\'s address is the one you are using now. Add it (or its network) to the rule, or send the change again with confirm_excludes_me: true.' },
  ca_chain_invalid: { summary: 'The uploaded certificate chain for a certificate authority was refused.', hint: 'The answer\'s check names what failed (format, key, constraints, name_constraints, signature, validity): sign the CSR DBA gave you as a CA (CA:TRUE, pathlen 0), valid at least another day, and send it first, then its parents.' },
  ca_not_active: { summary: 'The certificate authority has no signed certificate yet.', hint: 'Sign its CSR and upload the chain with PUT /api/v1/cas/{id}/certificate.' },
  ca_expired: { summary: 'The certificate authority\'s certificate has expired.', hint: 'Re-sign the same CSR and upload the renewed chain.' },
  ca_audience_mismatch: { summary: 'The certificate authority issues only to credentials for its listed audiences.', hint: 'Use a credential for one of the CA\'s audiences, or a CA without an audience list.' },
  forbidden: { summary: 'The caller may not do this to this resource.' },
  reverification_required: { summary: 'A security setting needs a recent re-verification.', hint: 'Re-verify on the dashboard (a passkey or gate) and try again within the window.' },
  idempotency_key_reused: { summary: 'The Idempotency-Key was already used for a different request.', hint: 'Use a new key for a new request; reuse a key only to retry the same request.' },
  rate_limited: { summary: 'Too many requests.', hint: 'Wait for the Retry-After header and try again.' },
  cost_safety_brake: { summary: 'The cost-safety brake is on and the operation is paused.', hint: 'Try again later; status is on the site.' },
  agent_key_cap_reached: { summary: 'The agent key reached its monthly cap.', hint: 'Raise the cap with dba agent-key renew, or wait for next month.' },
  action_not_granted: { summary: 'No grant in the credential allows the action.' },
  credential_revoked: { summary: 'The credential has been revoked.' },
  credential_expired: { summary: 'The credential has expired.', hint: 'Renew it (dba renew) or enroll again.' }
};

/** Vendors: [name, title, summary]. Registry vendors take their name from src/providers/registry.js. */
export const VENDORS = [
  ['github', 'GitHub', 'GitHub Actions workload identity (keyless CI), the GitHub app for installations, teams and webhooks, and provenance from Actions.'],
  ['anthropic', 'Anthropic', 'Claude: provider links, the Messages broker, Managed Agents sessions, the Claude connector and agent keys.'],
  ['openai', 'OpenAI', 'OpenAI links, the Responses broker, background responses, moderation and ChatGPT as a connector client.'],
  ['google', 'Google', 'Google Cloud links through workload identity federation, Vertex, Workspace directory sync and Google sign-in requirements.'],
  ['microsoft', 'Microsoft', 'Azure and Entra links, Foundry, directory sync and Entra requirements.'],
  ['stripe', 'Stripe', 'Deposits into the prepaid balance, and receipts.'],
  ['clerk', 'Clerk', 'Dashboard sign-in.'],
  ['cloudflare', 'Cloudflare', 'Workers, Durable Objects and R2 that run the site, and Worker-side credential verification.'],
  ['ses', 'Amazon SES', 'Security email to account owners.'],
  ['twilio', 'Twilio', 'SMS transport on subetha.'],
  ['apns', 'Apple Push Notification service', 'iOS push transport on subetha.'],
  ['fcm', 'Firebase Cloud Messaging', 'Android push transport on subetha.']
];

/** Search synonyms: a term in the query also searches these. */
export const SYNONYMS = {
  'api key': ['token', 'keys'],
  cron: ['schedule', 'job'],
  login: ['sign in', 'oidc'],
  'sign in': ['login', 'oidc'],
  permission: ['grant', 'action', 'scope'],
  money: ['balance', 'price', 'microdollars'],
  cost: ['price', 'microdollars'],
  revoke: ['revocation', 'status list'],
  '2fa': ['gate', 'totp', 'step up'],
  mfa: ['gate', 'totp', 'step up'],
  ci: ['workload', 'github actions'],
  webhook: ['gate webhook', 'site event']
};
