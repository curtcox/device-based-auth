/** What most accounts pay for: all that the landing page lists, and first on the pricing page. */
export const EVERYDAY = Object.freeze({
  issue: { label: 'Issue a credential', detail: 'Includes its prepaid revocation and 13 months of records. Paid by the issuing account.' },
  renew: { label: 'Renew a credential', detail: 'Same key, same grants, a fresh expiry. Paid by the issuing account.' },
  decision: { label: 'Online authorization decision', detail: 'Instant revocation, usage limits and step-up. Paid by the site (audience) that asks.' },
  read: { label: 'API read', detail: 'A list or get made with an API key or a non-dashboard device. Dashboard reads are free.' },
  joined_read: { label: 'Joined balances', detail: 'A cached joined read or opted-in cache-only low-balance check. Uncached sibling reads cost extra.' },
  app_budget_check: { label: 'Combined app budget check', detail: 'One app’s current per-credential totals across sites. Daily by default; hourly optional. Normal sibling read prices apply in addition, including Hashbin 1¢. Monitoring costs sit outside the app allowance.' },
  token: { label: 'Access-token exchange', detail: 'Trade a credential for a 10-minute bearer token for scripts.' },
  login: { label: 'Sign in with devicebasedauth.org', detail: 'One OpenID Connect sign-in. Paid by the site.' },
  audience: { label: 'Register or change an audience', detail: 'Publish your site and its action catalog.' },
  notice: { label: 'Security email', detail: 'One email to the account owner: takeover-sensitive events at once, other issuances in an hourly digest. Charged when queued; the owner can turn them down or off.' },
  account_event: { label: 'Account change sent to your site', detail: 'One security change pushed to one site you own that asked for them, retries included.' }
});

const VENDOR_APPS = ['github_app', 'microsoft_operator_app', 'google_operator_client'];
const DIRECTORIES = ['github_directory', 'entra_directory', 'google_directory'];

/**
 * The rest, by what they are for. `needs`: flags (GET /api/v1/providers) of which one must be on for
 * the operation to be offered at all; without it, it always is.
 */
const LESS_COMMON = Object.freeze({
  login_timed: { label: 'Sign-in with a round-trip check', detail: 'A sign-in to a site where your network rule also times the connection. Paid by the site, instead of the plain sign-in.' },
  login_device: { label: 'Device sign-in to a site', detail: 'A device signs in to a site as itself, with no person present. Paid by the site.' },
  gate: { label: 'Gate request', detail: 'One of your devices, passkeys or authenticator apps asked to approve. Paid by the account the gate is on.' },
  gate_webhook: { label: 'Gate request to your own service', detail: 'One of your webhook gates asked to approve.' },
  gate_vendor: { label: 'Gate request through Duo or Okta Verify', detail: 'One of your Duo or Okta gates asked to approve, checked until it is answered.' },
  group_invite: { label: 'Circle or group member asked', detail: 'One member of a circle or group asked to approve, on top of the gate request.' },
  confirm: { label: 'Periodic confirmation', detail: 'A credential that must be confirmed now and then is confirmed. Paid by the issuing account.' },
  change_request: { label: 'Change request', detail: 'A device or script asks you to approve one change to the account.' },
  home_link: { label: 'Device linked to its home account', detail: 'Charged with the credential when another account\'s device gets one from yours.' },
  address_list: { label: 'Address, area or hours list, or role', detail: 'Create or change one. Each started 1,000 address ranges, or 16 KiB of another list, counts once.' },
  address_list_day: { label: 'A day of publishing a list', detail: 'Each day that creating or changing a list extends its published life; it is published for 13 months.' },
  address_check: { label: 'Address question to your own service', detail: 'One of your webhooks is asked whether a device\'s network address is allowed. Remembered answers are free.' },
  location_handoff: { label: 'Location samples from a phone', detail: 'A place for a phone to leave sealed location samples for your computer, for a day.' },
  ca_create: { label: 'Create a certificate authority', detail: 'Under your own root, with its record for a year.' },
  ca_upload: { label: 'Upload a certificate authority\'s certificate', detail: 'The certificate your root signed, first or renewed, with its record for a year.' },
  export: { label: 'Account export, per page', detail: 'Everything the account keeps, read a page at a time.' },
  event_token: { label: 'Site event token', detail: 'A site gets a short-lived token to publish an event you chose. Paid by the site.' },
  event_receipt: { label: 'Site event receipt', detail: 'A site tells the service about an event, so that joined balances stay fresh. Paid by the site.' },
  provider_event: { label: 'Provider notice or event', detail: 'A provider link failed or reached its cap, or a connected GitHub, Microsoft or Google account changed, told to your topic.' },
  trust_change: { label: 'Change what the account trusts', detail: 'Create or change a provider link, workload trust policy, trusted issuer, home rule or circle.' },
  link_token: { label: 'Token through a provider link', detail: 'A short-lived vendor token from your own Google, Azure, Anthropic or OpenAI link. The vendor bills its usage to you.' },
  link_call: { label: 'Call through a provider link', detail: 'One text message, call or speech request made with your own Twilio or ElevenLabs link. The vendor bills its usage to you.', needs: ['twilio_links', 'elevenlabs_links'] },
  broker_fee: { label: 'Model call', detail: 'One Claude, OpenAI or Gemini request passed on through your own link. The vendor bills the tokens to you.' },
  gateway_call: { label: 'Tool call through the MCP gateway', detail: 'One call to a sibling site\'s tool through /mcp/all, besides that site\'s own price.' },
  workload_exchange: { label: 'Workload token exchange', detail: 'A job such as a GitHub Actions run trades its own token for a credential, under a trust policy.' },
  identity_exchange: { label: 'Company sign-in exchange', detail: 'An app trades a token from an issuer you trust for access to your account.' },
  provenance_sign: { label: 'Signed provenance statement', detail: 'A signed record of where something was made or imported from.' },
  provider_token: { label: 'Token from a connected app', detail: 'A short-lived token of the GitHub, Microsoft or Google app installed for you.', needs: VENDOR_APPS },
  provider_proxy: { label: 'Request through a connected app', detail: 'One GitHub, Microsoft or Google request made for a device within its grant.', needs: [...VENDOR_APPS, 'google_chat_app'] },
  provider_proxy_mib: { label: 'Large request through a connected app', detail: 'Each started MiB of a request, or of an imported file, after the first.', needs: VENDOR_APPS },
  provider_watch: { label: 'Watching a mailbox, calendar or drive', detail: 'One watched source for 30 days.', needs: ['microsoft_operator_app', 'google_operator_client'] },
  provider_watch_event: { label: 'Change in a watched source', detail: 'One change delivered with the changed item read for it.', needs: ['microsoft_operator_app', 'google_operator_client'] },
  directory_sync: { label: 'Daily directory check', detail: 'One daily comparison of a group list with GitHub, Entra or Google.', needs: DIRECTORIES },
  directory_fact: { label: 'Membership change from a directory check', detail: 'Each change that the daily check records.', needs: DIRECTORIES },
  operator_tokens: { label: 'Model call paid from your balance', detail: 'The fixed part of a call without a link of your own; the vendor\'s tokens are added at 1.64 times their list price.', needs: ['operator_payers'] },
  operator_media: { label: 'Images or documents in such a call', detail: 'Added once when a call paid from your balance carries any.', needs: ['operator_payers'] },
  moderation: { label: 'Text screened by OpenAI', detail: 'One moderation request, which OpenAI itself does not charge for.', needs: ['operator_payers'] }
});

/**
 * What each priced operation is. The numbers themselves always come from GET /api/public/config
 * (src/utils/pricing.js is the only place prices live).
 */
export const OPERATIONS = Object.freeze({ ...EVERYDAY, ...LESS_COMMON });

/** Free things, for the same tables. */
export const FREE = Object.freeze([
  ['Offline verification', 'Servers verify credentials themselves with @devicebasedauth/verify.'],
  ['Revocation', 'Prepaid when the credential is issued, so it works even at a zero balance.'],
  ['JWKS, status lists, SDK and docs', 'Static files served from the CDN.'],
  ['Developer tools and dashboard reads', 'Inspector, playground, grant builder and request signer.']
]);
