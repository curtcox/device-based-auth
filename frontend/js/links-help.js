/**
 * Help text for the Provider links page (frontend/js/help.js convention): the page intro, what
 * each kind a link can serve means, and what each vendor field holds. Kept apart from
 * dashboard-links.js so the page's code stays small; the kinds' wording follows the vendor
 * registry (src/providers/*.js `links`) and the fields follow each adapter's cleanTarget.
 */
import { h } from './html.js';
import { pageIntro } from './help.js';

/** What ticking each kind lets the link be used for (`provider:kind` first, where a kind name is shared). */
export const KIND_HELP = Object.freeze({
  vertex: 'Gemini and Claude models on Vertex AI, billed by Google to your project.',
  pubsub: 'Pub/Sub subscriptions you name in your project.',
  fcm: 'Firebase Cloud Messaging push notifications, without a server key.',
  workspace: 'Workspace APIs by domain-wide delegation: a link of its own, since delegation reaches every user in the domains you list.',
  graph: 'Microsoft Graph calls in your tenant, as the app (not as a signed-in user).',
  foundry: 'Claude and Azure OpenAI models on your Foundry resource.',
  management: 'Azure Resource Manager calls in your subscription.',
  'anthropic:api': 'Claude API calls, billed by Anthropic to your organization.',
  'openai:api': 'OpenAI API calls, billed by OpenAI to your organization.',
  messaging: 'Text messages and voice calls from your Twilio number, billed by Twilio to you.',
  speech: 'Text to speech with your ElevenLabs account, billed by ElevenLabs to you.',
  api: 'Short-lived tokens from your broker for the profiles you name below.'
});

/** What each vendor field holds (LINK_FORMS field names). */
export const FIELD_HELP = Object.freeze({
  project_number: 'Your Google Cloud project’s number: digits, shown on the project dashboard (not the project id).',
  pool_id: 'The workload identity pool you made in that project for devicebasedauth.org.',
  provider_id: 'The provider in that pool that trusts devicebasedauth.org; the setup shown after you create the link says how to set it up.',
  service_account: 'Optional: the service account (…@<project>.iam.gserviceaccount.com) the link acts as. A workspace link needs one that your Workspace admin granted domain-wide delegation.',
  project_id: 'For Vertex AI: the id of the project whose models are called, such as my-project.',
  region: 'For Vertex AI: the region to call, such as us-central1, or global.',
  domains: 'Workspace links only: 1 to 10 Workspace domains, such as example.com. Delegation can reach every user in them.',
  delegated_scopes: 'Workspace links only: the Google scope URLs your admin granted for delegation. Only these can be used.',
  gmail_topic: 'Workspace links only, with a Gmail scope and a project id: the Pub/Sub topic Gmail reports mailbox changes to. Leave empty if you do not route mail.',
  tenant_id: 'Your Microsoft Entra directory (tenant) id, a GUID.',
  client_id: 'The application (client) id, a GUID, of the app registration that trusts devicebasedauth.org. The link acts as this app.',
  subscription_id: 'Optional: the Azure subscription id (a GUID) for Resource Manager calls.',
  foundry_resource: 'For models: the name of your Foundry (Azure AI Services) resource, such as my-foundry.',
  organization_id: 'Your Anthropic organization id, from the Anthropic Console.',
  workspace_id: 'Optional: the id of a workspace in that organization.',
  identity_provider_id: 'The identity provider id from your OpenAI dashboard, for the provider that trusts devicebasedauth.org.',
  service_account_id: 'The service account id from your OpenAI dashboard that the link acts as.',
  account_sid: 'Your Twilio account SID: AC followed by 32 hexadecimal digits.',
  from: 'The Twilio number messages and calls come from, in international form such as +15551234567.',
  api_key_sid: 'Optional: a Twilio API key SID (SK…). Give one to use that key’s secret below instead of your auth token.',
  voice_id: 'Optional: the ElevenLabs voice used when a request names none.',
  broker: 'The address of the token broker you run, such as https://cloudflare-sts-api.example.workers.dev: https, with no path.',
  scope: 'The broker profiles this link may get tokens for: 1 to 8 names, separated by spaces.',
  ttl: 'Optional: how long each broker token lasts, such as 15m or 1h.',
  verify: 'Optional: cloudflare (the default) makes Verify check the token with Cloudflare; none skips that check.'
});

/** The Provider links page's intro. */
export function linksIntro() {
  return pageIntro({
    what: 'Link this account to your own cloud or AI vendor account (Google Cloud, Azure, Anthropic, OpenAI, Twilio, ElevenLabs or a token broker), see what each link cost this month, and verify, cap or delete links.',
    why: 'Create a link when your devices, jobs or sites should call a vendor with your own account and billing, without anyone holding a long-lived vendor key.',
    more: [
      'For most vendors you set up a rule at the vendor that trusts devicebasedauth.org for this one link. devicebasedauth.org then gets a short-lived vendor token for each use, and no secret is stored. Twilio and ElevenLabs have no such rule, so their links hold your secret, encrypted.',
      'A link can be used by the devices and API keys you allow to use provider links, and by devicebasedauth.org features you turn on that use it, such as model calls and group sync. They act in your vendor account with the permissions you granted there, so grant only what they need. The vendor bills its usage to you; devicebasedauth.org charges only its own fee per token or call, which the monthly cap limits.',
      h('p', {}, 'Read more in ', h('a', { href: '/docs/concepts/provider-link.html' }, 'Provider link'), '; prices are on the ', h('a', { href: '/pricing.html' }, 'pricing'), ' page.')
    ]
  });
}
