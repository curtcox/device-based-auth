/**
 * The Provider links page's create form, by provider. No imports, so the unit tests can check it
 * against the server's link adapters.
 */

/**
 * What each provider's link needs (the API's `target` members) and the kinds it can serve. The
 * kinds must be the adapter's own (src/providers/links/*.js `kinds`): the API refuses any other,
 * and src/link-forms.test.js checks they match.
 */
export const LINK_FORMS = Object.freeze({
  // `workspace` (domain-wide delegation) is a link of its own, with its domains and scopes as lists.
  google: { label: 'Google Cloud', kinds: ['vertex', 'pubsub', 'fcm', 'workspace'], fields: [
    ['project_number', 'Project number (digits)', true], ['pool_id', 'Workload identity pool id', true], ['provider_id', 'Pool provider id', true],
    ['service_account', 'Service account email (optional; required for workspace)'], ['project_id', 'Project id (for Vertex AI)'], ['region', 'Region (for Vertex AI, e.g. us-central1)'],
    ['domains', 'Workspace domains, comma-separated (workspace only)', false, 'list'], ['delegated_scopes', 'Delegated scope URLs, comma-separated (workspace only)', false, 'list'],
    ['gmail_topic', 'Gmail Pub/Sub topic id for mailbox routes (workspace only)', false]] },
  microsoft: { label: 'Microsoft Azure', kinds: ['graph', 'foundry', 'management'], fields: [
    ['tenant_id', 'Directory (tenant) id', true], ['client_id', 'Application (client) id', true], ['subscription_id', 'Subscription id (optional)'], ['foundry_resource', 'Foundry resource name (for models)']] },
  anthropic: { label: 'Anthropic', kinds: ['api'], fields: [['organization_id', 'Organization id', true], ['workspace_id', 'Workspace id (optional)']] },
  openai: { label: 'OpenAI', kinds: ['api'], fields: [['identity_provider_id', 'Identity provider id', true], ['service_account_id', 'Service account id', true]] },
  // Secret links (B19 C5): no workload identity, so the form also takes the vendor secret, which
  // is sent once and sealed; no page ever shows it again.
  twilio: { label: 'Twilio (SMS and calls)', kinds: ['messaging'], secret: 'Auth token, or API key secret', fields: [['account_sid', 'Account SID (AC…)', true], ['from', 'Your Twilio number (+15551234567)', true], ['api_key_sid', 'API key SID (SK…, optional)']] },
  elevenlabs: { label: 'ElevenLabs (text to speech)', kinds: ['speech'], secret: 'API key', fields: [['voice_id', 'Default voice id (optional)']] },
  // ^oidc-broker-links: a broker the owner runs (cloudflare-sts) holds the vendor secret.
  oidc_broker: { label: 'OIDC broker (cloudflare-sts)', kinds: ['api'], fields: [
    ['broker', 'Broker URL (https://…)', true], ['scope', 'Broker profiles, space-separated', true], ['ttl', 'Token lifetime (optional, e.g. 15m)'],
    ['verify', 'Check the token with Cloudflare: cloudflare (default) or none']] }
});
