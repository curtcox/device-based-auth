import { PROVIDERS } from '../providers/registry.js';

/**
 * The first-party audiences and their action catalogs. hashbin and cronly actions mirror
 * those sites' own scope lists (hashbin src/auth/scopes.js USER_SCOPES; cronly
 * src/auth/scopes.js), and subetha's its token scopes (workers/api/src/auth.ts scopeAllows), so a
 * DBA grant maps one-to-one onto the checks they already make. subetha grants name topics as
 * resources ("@alice/doorbell", "@alice/*"), as its own token scopes do.
 * "<ns>:session" means "may sign in to the site's web UI".
 */
export const DBA_SCOPES = Object.freeze({
  'joined:read': 'Read balances across the sites joined to this DBA account.',
  'joined:write': 'Stop sharing linked balances, set low-balance alerts, see and stop the events linked sites publish to your subetha topic, and share balances or turn those events on (needs a recent sign-in or the owner\'s approval).',
  'events:issue': 'Get short-lived subetha publish tokens for site events of accounts that consented to them, for first-party sites whose audience you own (paid from the balance).',
  'account:read': 'Read the account balance and monthly spend.',
  'transactions:read': 'Read the account ledger and audit trail.',
  'credentials:read': 'List and read devices, credentials and decisions.',
  'credentials:issue': 'Issue credentials (paid from the balance). A device can only issue credentials narrower than its own; an API key can grant devicebasedauth.org (dba:) actions only within its own scopes.',
  'credentials:revoke': 'Revoke credentials and devices.',
  'roles:read': 'List and read the account\'s roles: named sets of devices.',
  'roles:write': 'Create, change and delete roles, and remove their devices (adding one, and other widening changes, need a recent sign-in or the owner\'s approval).',
  'keys:read': 'List the account\'s API keys and connected apps: names, scopes and dates, never secrets.',
  'keys:write': 'Revoke API keys, and ask the owner to approve a new one (devices only: no API key or connected app can hold this).',
  'audiences:read': 'Read registered audiences.',
  'audiences:write': 'Register and change audiences you own.',
  'authorize': 'Ask for online authorization decisions for audiences you own (paid from the balance).',
  'networks:read': 'List and read the account\'s named address, area and hours lists.',
  'networks:write': 'Create, replace and delete named address, area and hours lists (deleting, and a change that may widen a list, need a recent sign-in or the owner\'s approval). Device resources may name exact list ids.',
  'certificates:read': 'List and read the account\'s certificate authorities (their CSRs and chains, never their keys).',
  'certificates:write': 'Create certificate authorities, upload their signed certificates and delete them (needs a recent sign-in).',
  'relay:forward': 'Forward devices\' requests as a relay and sign a hop for each (net.client.route); a grant\'s resources name the audiences it may forward to. Needs relay egress ranges set by the owner.',
  'links:read': 'List and read the account\'s provider links (Google, Azure, Anthropic, OpenAI) and their setup.',
  'links:write': 'Create, verify, cap and delete provider links (creating or changing a cap needs a recent sign-in).',
  'chat:send': 'Post as the devicebasedauth.org Google Chat app into spaces this account bound with /subetha subscribe (paid from the balance). Device resources name exact space ids.',
  'links:token': 'Get a short-lived vendor access token through a live provider link, for an operation it allows (paid from the balance). Device resources may name exact link ids; limits.spend_usd_per_month caps the credential\'s link fees each month.',
  'provenance:sign': 'Get signed provenance statements for content you publish (where it came from, as you say); each is paid from the balance.',
  'models:invoke': 'Call AI models (Claude) through a live provider link, which pays the vendor; the broker fee is paid from the balance. A device grant\'s resources name the models, e.g. claude/claude-haiku-*.',
  'workload:read': 'List and read workload trust policies (GitHub Actions, Google service accounts).',
  'workload:write': 'Add and remove workload trust policies (needs a recent sign-in or the owner\'s approval).',
  'identity:read': 'List the vendor accounts (GitHub, Microsoft, Google, Claude, OpenAI) linked to this account, by their immutable ids.',
  'identity:write': 'Unlink vendor accounts from this account (needs a recent sign-in).',
  'gates:read': 'List the account\'s gates (devices and services that approve requests).',
  'circles:read': 'Read aggregate circle policy, quorum, waiting periods and change timing, without names, invitations or approval powers. Device resources name exact gate ids.',
  'gates:write': 'Add and remove gates (needs a recent sign-in).',
  'approvals:answer': 'Answer gate requests as a DBA device gate (devices only: a device answers for the gates that name it), and the account\'s group gate invites from other accounts.'
});

const SERVICE_ACTIONS = new Set(['hashbin:balance:read', 'hashbin:transactions:read', 'cronly:account:read', 'subetha:account:read']);
const GATED_ACTIONS = Object.freeze({
  'hashbin:account': { require: true, fail_open: false },
  'subetha:tokens:write': { require: true, fail_open: false },
  'subetha:reports:setup': { require: true, fail_open: false },
  'subetha:workspaces:setup': { require: true, fail_open: false },
  'subetha:account:link': { require: true, fail_open: false }
});
const catalog = (ns, entries) => Object.entries(entries).map(([action, description]) => ({
  action: `${ns}:${action}`,
  description,
  ...(SERVICE_ACTIONS.has(`${ns}:${action}`) ? { service: true } : {}),
  ...(GATED_ACTIONS[`${ns}:${action}`] ? { gates: GATED_ACTIONS[`${ns}:${action}`] } : {})
}));

export const FIRST_PARTY = Object.freeze([
  {
    name: 'devicebasedauth.org', namespace: 'dba', description: 'devicebasedauth.org itself: manage devices, credentials and audiences.',
    catalog: catalog('dba', { session: 'Sign in to the devicebasedauth.org dashboard with this device.', ...DBA_SCOPES }),
    summary_url: 'https://devicebasedauth.org/api/v1/account',
    redirect_uris: []
  },
  {
    name: 'hashbin.org', namespace: 'hashbin', description: 'HashBin: pay-to-publish content addressed by 256t hashes.',
    catalog: catalog('hashbin', {
      session: 'Sign in to hashbin.org.',
      account: 'Do what otherwise needs your own sign-in, such as making API keys, approving apps, or deleting the account. You approve each use.',
      'circle:read': 'Read one exact HashBin circle attachment and its announced release timing, without publishing or circle-edit powers.',
      'circle:check': 'Update one exact HashBin attachment from its original DBA status. This cannot request release or skip its wait.',
      'circle:manage': 'Attach your HashBin account to one exact DBA circle. This does not grant publishing or circle-edit powers.',
      'aliases:read': 'Read your personal aliases and owned global aliases.',
      'aliases:write': 'Change alias values and renewal settings; delete personal aliases.',
      'aliases:share': 'Invite other accounts to read and change your personal aliases, remove them, and join aliases shared with you.',
      'aliases:purchase': 'Buy and renew aliases and make or withdraw offers, paid from your hashbin balance.',
      'aliases:sell': 'List global aliases for sale and accept or decline offers.',
      'content:write': 'Publish content, paid from your hashbin balance.',
      'content:extend': 'Extend how long content is kept, paid from your hashbin balance.',
      'content:delete': 'Delete content you uploaded.',
      'uploads:read': 'List the content you uploaded.',
      'availability:read': 'Read how often files you paid for were served or rate limited.',
      'balance:read': 'Read your hashbin balance.',
      'account:read': 'Read your hashbin account summary and balance (the cross-site name for balance:read).',
      'transactions:read': 'Read your hashbin balance history.',
      'ratelimit:purchase': 'Buy download allowances, paid from your hashbin balance.',
      'downloads:spend': 'Pay for downloads from your hashbin balance, within your caps.',
      'suppliers:read': 'List your alternate suppliers.',
      'suppliers:write': 'Register, change and remove alternate suppliers.',
      'apps:read': 'List the apps (OAuth clients) you registered.',
      'apps:register': 'Register new apps (OAuth clients) that send people back only to the websites named with it (resources: exact origins such as "https://you.example"). It cannot change or delete an app.'
    }),
    summary_url: 'https://hashbin.org/api/dba/summary',
    redirect_uris: ['https://hashbin.org/auth/dba/callback', 'https://hashbin.org/oauth/dba/callback']
  },
  {
    name: 'cronly.org', namespace: 'cronly', description: 'cronly: named HTTP and JavaScript actions on a schedule, paid per run.',
    catalog: catalog('cronly', {
      session: 'Sign in to cronly.org.',
      account: 'Manage account-level settings (API keys, export, adoption, linking, closure); requires online approval.',
      'account:read': 'Read balance, holds, spending and caps without jobs or runs.',
      read: 'Read jobs, runs, costs and configuration.',
      run: 'Run jobs and test actions, paid from your cronly balance.',
      change: 'Change actions, variables, jobs, triggers and keys.',
      prose: 'Translate prose to and from cron, paid from your cronly balance.',
      'secrets:write': 'Set and rotate secrets.'
    }),
    summary_url: 'https://cronly.org/api/dba/summary',
    redirect_uris: ['https://cronly.org/auth/dba/callback']
  },
  {
    name: 'subetha.us', namespace: 'subetha', description: 'SubEtha: send and receive messages between any devices over any transport, paid per message.',
    catalog: catalog('subetha', {
      session: 'Sign in to subetha.us.',
      'account:read': 'Read balance, reservations, caps, account status and usage totals.',
      'account:link': 'Link this devicebasedauth.org account to a SubEtha account (new or via a one-time link code) from a terminal, with your gate approval each time.',
      publish: 'Publish messages to topics (resources: topic names or "@handle/*"), paid from your subetha balance.',
      subscribe: 'Receive messages from topics (resources: topic names or "@handle/*").',
      notify: 'Register Web Push endpoints owned by this device and subscribe them to topics (resources: topic names or patterns such as "@me/pages_*", as for subetha:subscribe; each topic must pass both). Deleted when the device\'s credential is revoked.',
      'topics:setup': 'Create topics and set whether anyone may read them, how long they are kept, spending caps, rate limits, min_priority, dead_letter, dead_letter_on, and quiet_hours (resources: topic names or patterns such as "@me/pages_*"). Who may publish or read, transports and other settings stay with the account.',
      'routing:read': 'List endpoints and subscriptions bound to matching topics (resources: topic names or patterns such as "@me/alerts_*"). Endpoints and subscriptions for other topics stay hidden.',
      'routing:write': 'Create, verify, rename, set inbound_topic on, and delete endpoints used only by matching topics, and manage subscriptions (filters, escalation, pause) on those topics (resources: topic names or patterns). Routing to a new destination asks devicebasedauth.org online.',
      'tokens:write': 'Create scoped, daily-capped SubEtha API tokens (never admin) for matching topics with your gate approval each time, list them, and revoke them without approval. Token secrets are sealed to a caller-supplied P-256 public key.',
      'reports:setup': 'Turn problem reports from anyone on or off for matching topics, paid from your subetha balance: which keys can read them, how long they are kept and their limits, with your gate approval each time (resources: topic names or patterns such as "@me/app-reports"). Creates the topic when there is none. A device cannot raise the daily spending cap.',
      'workspaces:setup': "Create a workspace on a matching @handle, including claiming the handle when requested, or make an unfunded invite for a member or guest. Your approval is required for each workspace and each invite.",
      'workspaces:channels:write': "Create channels in matching @handle workspaces where this credential can act as a member."
    }),
    summary_url: 'https://subetha.us/v1/dba/summary',
    // The linking callback in production and staging, and Clerk's callback for DBA as a custom
    // OpenID Connect provider in subetha's Clerk application (sign-in, Stage A).
    redirect_uris: ['https://subetha.us/auth/dba/callback', 'https://staging.subetha.us/auth/dba/callback', 'https://clerk.subetha.us/v1/oauth_callback']
  }
]);

/**
 * DBA-enforced vendor audiences (task B17 VX1/VX3): github.com, graph.microsoft.com,
 * googleapis.com, derived directly from the VX1 provider descriptors so action tables have one
 * source of truth. Kept separate from FIRST_PARTY so sibling-only views (joined balances, MCP
 * connectors, gateway) stay scoped to the four DBA sites.
 */
export const PROVIDER_AUDIENCES = Object.freeze(
  Object.values(PROVIDERS).filter(p => p.audience).map(p => ({
    name: p.audience.name,
    namespace: p.audience.namespace,
    description: `${p.name} API access enforced by devicebasedauth.org (VX3 token handout and proxy).`,
    provider_id: p.id,
    provider_audience: true,
    catalog: Object.entries(p.audience.actions).map(([action, meta]) => ({
      action: `${p.audience.namespace}:${action}`,
      description: `${p.name} ${action} (vendor permission: ${meta.permission}).`
    })),
    redirect_uris: []
  }))
);

/**
 * tally, the shared ledger. Its read-only summary joins the balance view. It has no MCP server,
 * so FIRST_PARTY's connector and gateway catalogs still leave it out. DBA's own pay-as-you-go
 * money is in tally, so signing in to it costs nothing (isLedgerOnly): an account with no
 * allowance has to reach tally to set one, and the operator to open the book.
 */
export const LEDGER_AUDIENCE = Object.freeze({
  name: 'tally.devicebasedauth.org',
  namespace: 'tally',
  summary_url: 'https://tally.devicebasedauth.org/v1/dba/summary',
  description: 'tally: the balance and allowances your pay-as-you-go services share.',
  catalog: [
    { action: 'tally:statement:read', description: 'Read your statement and download your data.' },
    { action: 'tally:account:read', service: true, description: 'Read your balance and a summary of your spending.' },
    { action: 'tally:topup', description: 'Start a top-up and set auto-recharge from a saved card.' },
    { action: 'tally:allowance:write', description: 'Move money between your balance and each service\'s allowance.' },
    { action: 'tally:transfer:write', description: 'Send money from your balance to another account.' },
    { action: 'tally:admin', description: 'Run the ledger (its operator only).' }
  ],
  redirect_uris: []
});

/** Sign-ins to the ledger one account may approve free in a UTC day. */
export const FREE_LEDGER_ISSUES_PER_DAY = 5;

/** True for a credential that names the ledger and nothing else. */
export const isLedgerOnly = aud => Array.isArray(aud) && aud.length === 1 && aud[0] === LEDGER_AUDIENCE.name;

/** The sibling sites built in (FIRST_PARTY without devicebasedauth.org itself). */
export const BUILT_IN_SIBLINGS = Object.freeze(FIRST_PARTY.filter(s => s.namespace !== 'dba').map(s => s.name));
const configured = new Map();

/**
 * The first-party sites of this instance (PRINCIPLES.md §3.2.3, ^first-party-config):
 * devicebasedauth.org itself, then the built-in sibling sites FIRST_PARTY_SITES names
 * (comma-separated; unset means every built-in site, empty or "none" means none). Only these are
 * seeded as first-party audiences, may be joined, or are offered as connectors and through the
 * gateway. Catalogs stay in code; where the siblings are reached is SIBLING_ORIGINS. An unknown
 * name throws, so a misspelt setting fails loudly instead of quietly dropping a site.
 */
export function firstParty(env) {
  const raw = env?.FIRST_PARTY_SITES;
  if (raw === undefined || raw === null) return FIRST_PARTY;
  if (!configured.has(raw)) {
    const names = String(raw).trim() === 'none' ? [] : String(raw).split(',').map(s => s.trim()).filter(Boolean);
    const unknown = names.filter(n => !BUILT_IN_SIBLINGS.includes(n));
    if (unknown.length) throw new Error(`FIRST_PARTY_SITES names ${unknown.join(', ')}; built-in sites are ${BUILT_IN_SIBLINGS.join(', ')}`);
    configured.set(raw, Object.freeze(FIRST_PARTY.filter(s => s.namespace === 'dba' || names.includes(s.name))));
  }
  return configured.get(raw);
}

/** The configured sibling sites (firstParty without devicebasedauth.org itself). */
export const firstPartySiblings = env => firstParty(env).filter(s => s.namespace !== 'dba');
