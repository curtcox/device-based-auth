/** Helpers of the identity gate tests (spec/identity-checks.md): the gate, and confirmers whose devices sign receipts. */
import { inspectCredential } from '../packages/verify/src/index.js';
import { createIdentityReceipt } from '../packages/verify/src/identity-check.js';
import { call, enroll, newDevice } from './env.js';
import { circleHelpers } from './circles.js';

/** @param {() => object} getEnv the env the running test uses; the gate is alice's */
export function identityHelpers(getEnv) {
  const circles = circleHelpers(getEnv);

  /** An identity gate that is on, with `members`: { account: 'person' | 'agent' }. */
  async function identityGate(members, settings = {}) {
    const { id } = (await call(getEnv(), 'POST', '/api/v1/gates', { auth: 'alice', body: { kind: 'identity', label: 'Who knows Alice', ...settings } })).body;
    for (const [account, as] of Object.entries(members)) await circles.join(id, account, as, 'identity');
    await circles.activate(id);
    return id;
  }

  /** A device of `account` that may answer: as P2PMFA's would. */
  async function confirmer(account) {
    const device = await newDevice();
    const credential = (await enroll(getEnv(), account, device, { aud: ['devicebasedauth.org'], grants: [{ actions: ['dba:approvals:answer'] }], name: `${account}'s phone` })).approve.body.credential;
    const as = async (method, path, body) => call(getEnv(), method, path, { headers: await device.headers(method, path, credential), body });
    const invite = async () => (await as('GET', '/api/v1/group-invites')).body.items[0];
    const receipt = (question, how = {}) => createIdentityReceipt({ privateKey: device.privateKey, publicJwk: device.publicJwk, credential, question, method: 'call_back', ...how });
    const answer = async body => as('POST', `/api/v1/group-invites/${(await invite()).id}/answer`, body);
    const confirm = async how => answer({ decision: 'allow', receipt: await receipt((await invite()).identity_check.question, how) });
    return { as, invite, receipt, answer, confirm, credential, cid: inspectCredential(credential).payload.cid };
  }
  return { ...circles, identityGate, confirmer };
}
