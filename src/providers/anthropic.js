/** Anthropic and Claude (task B13, todo/anthropic_integration.md). Data only. */
export default {
  id: 'anthropic', name: 'Anthropic',
  instance: { key: 'region', default: 'global', values: ['global'] },
  audience: null,
  models: ['claude'],
  links: [{ kind: 'api', description: 'Claude API calls billed to your Anthropic organization' }],
  trust: { kinds: [] },
  flags: [
    { id: 'anthropic_wif', description: 'Anthropic links by Workload Identity Federation (AN6). The exchange shape is unverified until the live check (AN12).', default: false, local: true, fallback: 'Links stay in "verifying" and no token is minted.' },
    { id: 'anthropic_linked_billing', description: 'Linked billing through DBA\'s Claude OAuth app (AN7, beta); needs D26.', default: false, fallback: 'The broker pays from a link or the balance only.' },
    { id: 'anthropic_signin', description: 'Claude identity sign-in linking (AN10); needs DBA\'s OAuth app in the Claude Console (D26, docs/ops/vendor-settings.md).', default: false, fallback: 'Claude identity linking uses EMA or Linked billing only.' }
  ]
};
