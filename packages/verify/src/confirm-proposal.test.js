import { expect, it } from 'vitest';
import { confirmProposalProblem } from './confirm-proposal.js';

it('takes whole hours and minutes, a timeout choice, and gate ids or kinds', () => {
  for (const good of [{ every_s: 3600 }, { every_s: 604800, timeout_s: 3600, on_timeout: 'allow', gates: ['webauthn', 'gate_01JEXAMPLE'] }]) expect(confirmProposalProblem(good)).toBeNull();
  for (const [bad, about] of [
    [null, 'object'], [[], 'object'], [{}, 'every_s'], [{ every_s: 5000 }, 'every_s'], [{ every_s: 608400 }, 'every_s'], [{ every_s: '3600' }, 'every_s'],
    [{ every_s: 3600, timeout_s: 90 }, 'timeout_s'], [{ every_s: 3600, timeout_s: 0 }, 'timeout_s'], [{ every_s: 3600, on_timeout: 'ask' }, 'on_timeout'],
    [{ every_s: 3600, gates: [] }, 'gates'], [{ every_s: 3600, gates: ['<b>'] }, 'gates'], [{ every_s: 3600, gates: ['a', 'b', 'c', 'd', 'e'] }, 'gates'], [{ every_s: 3600, net: {} }, 'takes']
  ]) expect(confirmProposalProblem(bad), JSON.stringify(bad)).toContain(about);
});
