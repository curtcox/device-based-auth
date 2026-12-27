/** OpenAI, ChatGPT and Codex (task B14, todo/openai_integration.md). Data only. */
export default {
  id: 'openai', name: 'OpenAI',
  instance: { key: 'region', default: 'global', values: ['global'] },
  audience: null,
  models: ['openai'],
  links: [{ kind: 'api', description: 'OpenAI API calls billed to your OpenAI organization' }],
  trust: { kinds: [] },
  flags: [
    { id: 'openai_wif', description: 'OpenAI links by workload identity federation (OA6) are on; the owner turned them on in production on 2026-12-27, before their live check. {"openai_wif":false} turns them off.', default: true, fallback: 'Links cannot be created.' },
    { id: 'chatgpt_mtls', description: 'mTLS-bound ChatGPT connector tokens (OA1, spike OA §6.3).', default: false, fallback: 'ChatGPT connects as an ordinary public client.' },
    { id: 'openai_signin', description: 'Sign in with ChatGPT identity linking (OA10); waits on trial admission (D29).', default: false, fallback: 'ChatGPT identity linking is off.' }
  ]
};
