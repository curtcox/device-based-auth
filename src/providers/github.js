/** GitHub (task B12, todo/github_integration.md §6.1). Data only: read by every foundation. */
export default {
  id: 'github', name: 'GitHub',
  instance: { key: 'github_host', default: 'github.com', values: ['github.com'] },
  audience: {
    name: 'github.com', namespace: 'github',
    actions: {
      'metadata:read': { permission: 'metadata:read', resources: ['repo'] },
      'contents:read': { permission: 'contents:read', resources: ['repo', 'ref', 'path'] },
      'contents:write': { permission: 'contents:write', resources: ['repo', 'ref', 'path'] },
      'issues:read': { permission: 'issues:read', resources: ['repo'] },
      'issues:write': { permission: 'issues:write', resources: ['repo'] },
      'pulls:read': { permission: 'pull_requests:read', resources: ['repo'] },
      'pulls:write': { permission: 'pull_requests:write', resources: ['repo'] },
      'checks:write': { permission: 'checks:write', resources: ['repo'] },
      'statuses:write': { permission: 'statuses:write', resources: ['repo'] },
      'deployments:write': { permission: 'deployments:write', resources: ['repo', 'environment'] },
      'actions:read': { permission: 'actions:read', resources: ['repo', 'workflow'] },
      'actions:write': { permission: 'actions:write', resources: ['repo', 'workflow'] },
      'pages:write': { permission: 'pages:write', resources: ['repo'] },
      'discussions:write': { permission: 'discussions:write', resources: ['repo'] },
      'projects:write': { permission: 'organization_projects:write', resources: ['org'] },
      'gists:read': { permission: 'gists:read', resources: [] },
      'gists:write': { permission: 'gists:write', resources: [] },
      'members:read': { permission: 'members:read', resources: ['org'] }
    },
    // Ids only; names are display. ref/path/workflow/environment are enforced in proxy mode only.
    resources: {
      repo: ['repo:{id:int}', 'repo:{owner:int}/*'],
      org: ['org:{id:int}'],
      ref: ['ref:{ref}'], path: ['path:{glob}'], workflow: ['workflow:{file}'], environment: ['environment:{name}']
    },
    narrowable: ['repo'],
    hosts: ['api.github.com', 'uploads.github.com']
  },
  models: [],
  links: [],
  trust: { kinds: ['github'] },
  flags: [
    { id: 'github_app', description: 'The operator GitHub App (GH1); needs D23 registration.', default: false, fallback: 'Trust policies (VX5) and direct webhooks work without it; GitHub accounts are linked through the site\'s own GitHub sign-in.' },
    { id: 'github_secret_scanning', description: 'GitHub secret scanning partner reports (GH8): leaked DBA keys revoked, sibling keys forwarded to their sites; needs the operator\'s partner enrolment (D23).', default: false, local: true, fallback: 'Owners revoke leaked keys themselves on each site.' },
    { id: 'github_directory', description: 'GitHub\'s daily membership reconcile on an organisation installation (GH7, G6): reads the organisation\'s members and named teams with members:read; needs the operator App (github_app) and a live GitHub check.', default: false, local: true, fallback: 'Membership webhooks alone feed GitHub rosters.' }
  ]
};
