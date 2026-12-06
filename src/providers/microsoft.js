/** Microsoft 365, Entra and Azure (STATUS B15, todo/microsoft_integration.md §6.4, §7). Data only. */
export default {
  id: 'microsoft', name: 'Microsoft',
  instance: { key: 'cloud', default: 'global', values: ['global'] },
  audience: {
    name: 'graph.microsoft.com', namespace: 'ms',
    actions: {
      'mail:send': { permission: 'Mail.Send', resources: ['mailbox'] },
      'mail:read': { permission: 'Mail.Read', resources: ['mailbox'] },
      'calendar:read': { permission: 'Calendars.Read', resources: ['calendar'] },
      'calendar:write': { permission: 'Calendars.ReadWrite', resources: ['calendar'] },
      'files:read': { permission: 'Files.Read', resources: ['drive', 'site'] },
      'files:write': { permission: 'Files.ReadWrite', resources: ['drive', 'site'] },
      'lists:read': { permission: 'Sites.Read.All', resources: ['list'] },
      'lists:write': { permission: 'Lists.SelectedOperations.Selected', resources: ['list'] },
      'tasks:write': { permission: 'Tasks.ReadWrite', resources: ['plan', 'todo'] },
      'teams:send': { permission: 'ChannelMessage.Send', resources: ['channel', 'chat'] },
      'teams:notify': { permission: 'TeamsActivity.Send', resources: ['user', 'team'] },
      'directory:read': { permission: 'GroupMember.Read.All', resources: ['group'] },
      'excel:write': { permission: 'Files.ReadWrite', resources: ['drive'] },
      'copilot:connections': { permission: 'ExternalConnection.ReadWrite.OwnedBy', resources: ['connection'] },
      'copilot:items': { permission: 'ExternalItem.ReadWrite.OwnedBy', resources: ['connection'] }
    },
    resources: {
      mailbox: ['mailbox:me', 'mailbox:{email}'], calendar: ['calendar:me'],
      drive: ['drive:{id}', 'drive:{id}/path:{glob}', 'drive:{id}/item:{item}/table:{name}'], site: ['site:{id}'],
      list: ['list:{site}/{id}'], plan: ['plan:{id}'], todo: ['todo:me'],
      channel: ['channel:{team}/{id}'], chat: ['chat:{id}'], user: ['user:{id}'], team: ['team:{id}'], group: ['group:{id}'],
      connection: ['connection:{id}']
    },
    narrowable: ['mailbox', 'calendar', 'todo'],
    hosts: ['graph.microsoft.com']
  },
  models: ['claude', 'openai'],
  // An "Azure link": a federated identity credential on the user's own app or managed identity.
  links: [{ kind: 'graph', description: 'Microsoft Graph app-only calls in your tenant' }, { kind: 'foundry', description: 'Claude and Azure OpenAI on your Foundry resource' }, { kind: 'management', description: 'Azure Resource Manager calls' }],
  trust: { kinds: ['entra'] },
  flags: [
    { id: 'entra_workloads', description: 'Entra workload trust policies (MS10); needs the operator Entra app API registration (D32).', default: false, local: true, fallback: 'GitHub and Google workload policies still work.' },
    { id: 'microsoft_operator_app', description: 'The operator multi-tenant Entra app (MS1); needs D32 publisher verification.', default: false, fallback: 'Azure links (tenant apps) only.' },
    { id: 'entra_directory', description: 'Entra group rosters from Microsoft Graph on Azure graph links (G6): daily reads of named groups with GroupMember.Read.All; needs a live Entra check.', default: false, local: true, fallback: 'Entra group gates and require.entra wait for rosters.' },
    { id: 'entra_external_mfa', description: 'DBA as a Microsoft Entra External MFA provider (/entra-mfa, RS256 + x5c, MS12 §12.4); needs tenant admin registration and D32.', default: false, local: true, fallback: 'Entra External MFA endpoints answer 503 provider_not_available.' },
    { id: 'entra_flexible_fic', description: 'Flexible federated identity credentials for custom issuers (preview; not offered for DBA\'s issuer).', default: false, fallback: 'Exact subject matching, negative probe at creation only.' }
  ]
};
