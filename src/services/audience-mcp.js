/**
 * The MCP tools plan_audience and apply_audience (done/staged_provisioning.md SP4): the same steps
 * as `dba audiences plan|apply`, from packages/cli/audiences-run.js, through the ordinary API with
 * the caller's own credential, so SP1's resource limits and spend caps hold as they do for the CLI.
 *
 * The Worker does not fetch the proof file itself (that would be a free outbound fetch to any
 * host): plan leaves it unchecked, and registration checks it, answering domain_unverified.
 * apply_audience is refused to OAuth sessions: their grants name scopes, not audiences, so one
 * would reach every audience of the account (the owner's choice, ^staging-mcp-tools).
 */
import { assert } from '../utils/errors.js';
import { ApiError } from '../../packages/cli/errors.js';
import { parseDesired, planSteps, formatSteps } from '../../packages/cli/audiences-plan.js';
import { assessAudience, applyAudienceOnce, exitFor, proofLines, NEEDS_ACTION, BLOCKED } from '../../packages/cli/audiences-run.js';

const OUTCOME = { 0: 'done', [NEEDS_ACTION]: 'needs_action', [BLOCKED]: 'blocked' };
const AGAIN = 'call apply_audience again';
// Each pass that changes something reads the state again; create, update, account events, then report.
const MAX_PASSES = 5;

/** The tool's desired state, checked as a desired-state file would be. */
function desiredFrom(args) {
  assert(args.desired && typeof args.desired === 'object' && !Array.isArray(args.desired), 'invalid_arguments', 'desired must be an object: { name, namespace, catalog?, … } as in a dba audiences file');
  try { return parseDesired(JSON.stringify(args.desired)); } catch (error) { assert(false, 'invalid_arguments', error.message); }
}

/** The API as packages/cli/audiences-run.js expects it, through the MCP call's invoke. */
function requester(invoke) {
  return async (method, path, { body } = {}) => {
    const response = await invoke(path, method, body);
    const data = await response.json().catch(() => ({}));
    if (!response.ok) throw new ApiError(data.error || `HTTP ${response.status}`, data.code, response.status, data);
    return data;
  };
}

const proofOf = state => ({ url: state.proof.url, document: state.proof.document });

/** plan_audience: what apply_audience would do, and what is left for the owner. Writes nothing. */
export async function planAudience(args, invoke, env) {
  const desired = desiredFrom(args);
  const state = await assessAudience(requester(invoke), desired, { withPrice: true, origin: env.APP_ORIGIN });
  const steps = planSteps(desired, state);
  const proofTodo = steps.some(s => s.step === 'domain proof' && s.state === 'todo');
  return {
    name: desired.name, account: state.account, outcome: OUTCOME[exitFor(steps)], steps,
    ...(state.price !== undefined ? { price_microdollars: state.price } : {}),
    ...(proofTodo ? { proof: proofOf(state) } : {}),
    summary: [...formatSteps(desired, steps, { price: state.price }), ...(proofTodo ? proofLines(state, 'call apply_audience') : [])].join('\n')
  };
}

/** apply_audience: do the steps this credential may, in order; stop at the first the owner must do. */
export async function applyAudience(args, invoke, env, auth) {
  assert(!auth.oauth, 'device_credential_required', 'apply_audience needs a device credential (its grant can name the audiences it may change) or an API key; an OAuth grant would reach every audience of the account. Use plan_audience, or `dba audiences apply`.', 403);
  const desired = desiredFrom(args);
  const request = requester(invoke);
  const log = [];
  let state; let code = null;
  for (let pass = 0; pass < MAX_PASSES && code === null; pass++) {
    state = await assessAudience(request, desired, { origin: env.APP_ORIGIN });
    code = await applyAudienceOnce(request, desired, state, { say: line => log.push(line), again: AGAIN });
  }
  if (code === null) code = NEEDS_ACTION;
  const steps = planSteps(desired, await assessAudience(request, desired, { origin: env.APP_ORIGIN }));
  const proofNeeded = log.some(line => line.startsWith('→ domain proof'));
  return { name: desired.name, account: state.account, outcome: OUTCOME[code] ?? 'needs_action', steps, ...(proofNeeded ? { proof: proofOf(state) } : {}), log: log.join('\n') };
}
