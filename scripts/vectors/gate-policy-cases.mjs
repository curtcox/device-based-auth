// Audience policies that ask for several separate entries (spec/evaluation.md §3.8).
import { t } from './time.mjs';

const ACTION = 'example:records:delete';
const KEY = 'gate_YUBIKEY01'; const PHONE = 'gate_PHONE0001'; const CIRCLE = 'gate_CIRCLE001'; const LOOSE = 'gate_CIRCLE002'; const GROUP = 'gate_RELEASE01'; const KNOWN = 'gate_WHOASKS01';
const GATES = {
  [KEY]: { kind: 'webauthn' }, [PHONE]: { kind: 'dba-device' }, [GROUP]: { kind: 'group', approvals: 2 },
  [CIRCLE]: { kind: 'circle', approvals: 3, people: 2, min_wait_s: 300, owner_votes: false },
  [LOOSE]: { kind: 'circle', approvals: 2, people: 0, min_wait_s: 0, owner_votes: true },
  [KNOWN]: { kind: 'identity', approvals: 2, people: 1, min_wait_s: 0, owner_votes: false }
};
const HELPERS = { kinds: ['circle'], approvals: 3, people: 2, min_wait_s: 300, others_only: true };
const BOTH = [{ kinds: ['webauthn'] }, HELPERS];
const policy = (all, extra = {}) => ({ gates: { require: true, kinds: [], all, ...extra } });
const ctx = (all, extra = {}) => ({ now: t('2026-11-18T15:00:00Z'), action: ACTION, resource: 'doc-1', online: true, policy: policy(all), gates: GATES, ...extra });
const grant = (...entries) => [{ actions: [ACTION], ...(entries.length ? { require: { gates: entries } } : {}) }];
const one = (...any) => ({ any });
const met = (name, entries, context) => [name, grant(...entries), context, true, 0, [[]]];
const unmet = (name, entries, context, reason = 'gate_required') => [name, grant(...entries), context, false, null, [[reason]]];

export const gatePolicyCases = [
  met('a policy with several requirements is met by an entry for each', [one(KEY), one(CIRCLE)], ctx(BOTH)),
  met('the order of the entries does not matter', [one(CIRCLE), one(KEY)], ctx(BOTH)),
  met('entries beyond the requirements are allowed', [one(PHONE), one(CIRCLE), one(KEY)], ctx(BOTH)),
  unmet('one of two requirements is not enough', [one(KEY)], ctx(BOTH)),
  unmet('several requirements refuse an ungated grant', [], ctx(BOTH)),
  unmet('one entry cannot meet two requirements', [one(KEY)], ctx([{ kinds: ['webauthn'] }, { kinds: ['webauthn', 'dba-device'] }])),
  unmet('one gate named in two entries is one approval', [one(KEY), one(KEY)], ctx([{ kinds: ['webauthn'] }, { kinds: ['webauthn'] }])),
  unmet('entries that share a gate cannot meet two requirements', [one(KEY, PHONE), one(PHONE)], ctx([{ kinds: ['webauthn', 'dba-device'] }, { kinds: ['webauthn', 'dba-device'] }])),
  met('an entry that could meet two requirements is left for the one that needs it', [one(KEY), one(PHONE)], ctx([{ kinds: ['webauthn', 'dba-device'] }, { kinds: ['webauthn'] }])),
  met('three requirements try every order', [one(KEY), one(PHONE), one(GROUP)], ctx([{ kinds: ['webauthn', 'dba-device', 'group'] }, { kinds: ['webauthn', 'dba-device'] }, { kinds: ['webauthn'] }])),
  unmet('every gate of an entry must meet the requirement', [one(CIRCLE, LOOSE), one(KEY)], ctx(BOTH)),
  met('several gates that each meet it may share an entry', [one(PHONE, KEY)], ctx([{ kinds: ['webauthn', 'dba-device'] }])),
  unmet('a requirement for approvals refuses a circle that needs fewer', [one(LOOSE)], ctx([{ kinds: ['circle'], approvals: 3 }])),
  met('a group counts its approvals', [one(GROUP)], ctx([{ kinds: ['group', 'circle'], approvals: 2 }])),
  unmet('a gate without a number of approvals counts as one', [one(KEY)], ctx([{ kinds: ['webauthn', 'circle'], approvals: 2 }])),
  met('one approval is what any gate gives', [one(KEY)], ctx([{ kinds: ['webauthn'], approvals: 1 }])),
  unmet('a requirement for people refuses a circle that asks for none', [one(LOOSE)], ctx([{ kinds: ['circle'], people: 1 }])),
  unmet('a gate that does not count people has none', [one(GROUP)], ctx([{ kinds: ['group'], people: 1 }])),
  unmet('a requirement for a wait refuses a gate without one', [one(LOOSE)], ctx([{ kinds: ['circle'], min_wait_s: 60 }])),
  met('the wait may come from the entry', [{ any: [LOOSE], min_wait_s: 60 }], ctx([{ kinds: ['circle'], min_wait_s: 60 }])),
  unmet('others_only refuses a circle whose owner votes', [one(LOOSE)], ctx([{ kinds: ['circle'], others_only: true }])),
  unmet('others_only refuses a gate that does not say whether the owner votes', [one(GROUP)], ctx([{ kinds: ['group'], others_only: true }])),
  met('others_only: false asks for nothing', [one(LOOSE)], ctx([{ kinds: ['circle'], others_only: false }])),
  met('an identity gate meets a requirement for its kind and numbers', [one(KNOWN)], ctx([{ kinds: ['identity'], approvals: 2, people: 1, others_only: true }])),
  unmet('an identity gate that asks for fewer people does not', [one(KNOWN)], ctx([{ kinds: ['identity'], people: 2 }])),
  unmet('saying who asks is not approving: an identity gate is no circle', [one(KNOWN)], ctx([{ kinds: ['circle'] }])),
  unmet('approving is not saying who asks: a circle is no identity gate', [one(CIRCLE)], ctx([{ kinds: ['identity'] }])),
  met('a policy may ask for both', [one(CIRCLE), one(KNOWN)], ctx([{ kinds: ['circle'], approvals: 3 }, { kinds: ['identity'], approvals: 1 }])),
  unmet('a requirement without kinds is met by nothing', [one(KEY)], ctx([{ approvals: 1 }])),
  unmet('a requirement with a member this version does not know is met by nothing', [one(KEY)], ctx([{ kinds: ['webauthn'], place: 'office' }])),
  unmet('a requirement whose number is not one is met by nothing', [one(CIRCLE)], ctx([{ kinds: ['circle'], approvals: '1' }])),
  unmet('an empty list of requirements is met by nothing', [one(KEY)], ctx([])),
  unmet('requirements that are not a list are met by nothing', [one(KEY)], ctx({ kinds: ['webauthn'] })),
  unmet('more than three requirements are met by nothing', [one(KEY), one(PHONE), one(GROUP)], ctx([{ kinds: ['webauthn'] }, { kinds: ['dba-device'] }, { kinds: ['group'] }, { kinds: ['webauthn'] }])),
  unmet('a gate the context does not describe meets no requirement', [one('gate_UNKNOWN01')], ctx([{ kinds: ['webauthn'] }])),
  met('a gate known only by its kind can meet a requirement without numbers', [one(KEY)], ctx([{ kinds: ['webauthn'] }], { gates: undefined, gate_kinds: { [KEY]: 'webauthn' } })),
  [`step-up meets a requirement for the owner`, [{ actions: [ACTION], require: { step_up: true } }], ctx([{ kinds: ['owner'] }]), true, 0, [[]]],
  unmet('offline, several requirements make the grant online only', [one(KEY), one(CIRCLE)], ctx(BOTH, { online: undefined }), 'online_required'),
  // What a verifier from before `all` reads of such a policy: it refuses, rather than ask for less.
  unmet('an empty list of kinds without requirements accepts no gate', [one(KEY)], ctx(undefined, { policy: { gates: { require: true, kinds: [] } } }))
];
