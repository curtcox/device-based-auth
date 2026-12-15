/** Google Workspace, Cloud and Gemini (task B16, todo/google_integration.md §6.4, §7). Data only. */
export default {
  id: 'google', name: 'Google',
  instance: { key: 'region', default: 'global', values: ['global'] },
  audience: {
    name: 'googleapis.com', namespace: 'google',
    actions: {
      'gmail:send': { permission: 'https://www.googleapis.com/auth/gmail.send', resources: ['mailbox'] },
      'gmail:read': { permission: 'delegated link', resources: ['mailbox'] },
      'calendar:read': { permission: 'https://www.googleapis.com/auth/calendar.events.readonly', resources: ['calendar'] },
      'calendar:write': { permission: 'https://www.googleapis.com/auth/calendar.events', resources: ['calendar'] },
      'drive:read': { permission: 'https://www.googleapis.com/auth/drive.file', resources: ['file', 'folder'] },
      'drive:write': { permission: 'https://www.googleapis.com/auth/drive.file', resources: ['file', 'folder'] },
      'sheets:write': { permission: 'https://www.googleapis.com/auth/spreadsheets', resources: ['sheet', 'file'] },
      'docs:write': { permission: 'https://www.googleapis.com/auth/documents', resources: ['file'] },
      'slides:write': { permission: 'https://www.googleapis.com/auth/presentations', resources: ['file'] },
      'tasks:write': { permission: 'https://www.googleapis.com/auth/tasks', resources: ['tasklist'] },
      'forms:read': { permission: 'https://www.googleapis.com/auth/forms.responses.readonly', resources: ['form'] },
      'chat:send': { permission: 'https://www.googleapis.com/auth/chat.messages.create', resources: ['space'] },
      // Event routes on a Chat or Meet space (Workspace Events API subscriptions, GO4).
      'chat:read': { permission: 'https://www.googleapis.com/auth/chat.messages.readonly', resources: ['space'] },
      'meet:read': { permission: 'https://www.googleapis.com/auth/meetings.space.readonly', resources: ['meet'] },
      'directory:read': { permission: 'delegated link', resources: ['group'] },
      // Only items the user picked in a Photos Picker session (the Library API stopped serving other items on 2025-03-31).
      'photos:read': { permission: 'https://www.googleapis.com/auth/photospicker.mediaitems.readonly', resources: [] }
    },
    resources: {
      mailbox: ['mailbox:me', 'mailbox:{email}'], calendar: ['calendar:{id}'], file: ['file:{id}'], folder: ['folder:{id}'],
      sheet: ['sheet:{id}/range:{range}'], tasklist: ['tasklist:{id}'], form: ['form:{id}'], space: ['space:{id}'], meet: ['meet:{id}'], group: ['group:{id}']
    },
    narrowable: ['mailbox', 'calendar'],
    hosts: ['www.googleapis.com', 'gmail.googleapis.com', 'sheets.googleapis.com', 'docs.googleapis.com', 'slides.googleapis.com', 'tasks.googleapis.com', 'forms.googleapis.com', 'chat.googleapis.com', 'photospicker.googleapis.com', 'lh3.googleusercontent.com']
  },
  models: ['gemini', 'claude'],
  links: [{ kind: 'vertex', description: 'Gemini and Claude on Vertex billed to your project' }, { kind: 'pubsub', description: 'Pub/Sub subscriptions you name' }, { kind: 'fcm', description: 'Firebase Cloud Messaging without a key' }, { kind: 'workspace', description: 'Workspace APIs by domain-wide delegation' }],
  trust: { kinds: ['google'] },
  // Security Event Tokens from Google's RISC stream (todo/google_integration.md §13.3) for users of
  // the operator client, whose client ids are the audiences (GOOGLE_RISC_AUDIENCES, comma-separated).
  ssf: { issuers: ['https://accounts.google.com/', 'https://accounts.google.com'], configuration: 'https://accounts.google.com/.well-known/risc-configuration', audiences: 'GOOGLE_RISC_AUDIENCES', identity: { provider: 'google', instance: 'accounts.google.com' } },
  flags: [
    { id: 'google_apps_script_workloads', description: 'Apps Script ID-token exchange pinned to the script OAuth client id and user sub (GO9); needs a live Google check.', default: false, local: true, fallback: 'Google service account workload policies still work.' },
    { id: 'google_digital_credentials', description: 'Digital-credential gates (ISO 18013-5 mdoc / OpenID4VP over the browser Digital Credentials API, GO11 §15.2); needs DIGITAL_CREDENTIAL_TRUST_ROOTS and D35 relying-party registration.', default: false, local: true, fallback: 'Other gate kinds (TOTP, security keys, webhooks, devices, groups) still work.' },
    { id: 'google_directory', description: 'Group rosters from the Directory API on workspace links (G6): daily reads of named groups as a Groups Reader admin; needs a live Google check.', default: false, local: true, fallback: 'Google group gates and require.google wait for rosters.' },
    { id: 'google_chat_app', description: 'Messages as the devicebasedauth.org Google Chat app into spaces bound with /subetha subscribe (subetha app mode, GO6 §10.1), keyless through GOOGLE_CHAT_APP; needs D35 and a live check.', default: false, local: true, fallback: 'subetha posts to Google Chat by incoming webhook or as the user (as_me).' },
    { id: 'google_dpop_refresh', description: 'Bind stored Google OAuth refresh tokens with DPoP (ES256, per-account key sealed apart from tokens; GO1 §6.3); needs a live check with Google.', default: false, local: true, fallback: 'Google refresh tokens stay unbound (standard client_secret exchange).' },
    { id: 'google_operator_client', description: 'The operator Google OAuth client (GO1); needs D35 verification.', default: false, fallback: 'Google links (Workload Identity Federation) only.' },
    { id: 'google_pubsub_sources', description: 'Event routes from Pub/Sub sources (Forms responses; Chat and Meet spaces by the Workspace Events API) through the operator project\'s topic (GO4); needs D35 and GOOGLE_PUBSUB_TOPIC / GOOGLE_PUBSUB_PUSH_ACCOUNT.', default: false, fallback: 'Calendar and Drive routes by push channels.' },
    { id: 'google_workspace_addon', description: 'Google Workspace HTTP-runtime add-on, link previews and Workspace Studio steps (/workspace-addon/*, GO8/GO9 §12.1–§12.2); needs D35 Marketplace listing and GOOGLE_WORKSPACE_ADDON_AUDIENCE.', default: false, local: true, fallback: 'Use the sites directly or through the MCP plugin.' },
    { id: 'google_workspace_scaled_tier', description: 'Workspace API Scaled Tier pass-through charges (from 2027-04-01).', default: false, fallback: 'Routes stay within the free tier.' }
  ]
};
