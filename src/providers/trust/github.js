/**
 * GitHub Actions as a workload issuer (task B12 GH3, todo/github_integration.md §7). Everything
 * is matched by immutable id (repository and owner ids), never by name. Pull-request events are
 * refused unless the policy lists them, and then only read-only grants are allowed.
 */
import { assert } from '../../utils/errors.js';

const GITHUB_ISSUER = 'https://token.actions.githubusercontent.com';
const ENTERPRISE_ISSUER = /^https:\/\/token\.actions\.githubusercontent\.com\/[A-Za-z0-9-]{1,100}$/;
const PULL_REQUEST = /^pull_request/;
const REF = /^refs\/(heads|tags)\/[\x21-\x7e]{1,250}$/;
const WORKFLOW = /^\.github\/workflows\/[A-Za-z0-9._-]{1,200}\.ya?ml$/;
const JOB_WORKFLOW = /^[A-Za-z0-9._-]{1,100}\/[A-Za-z0-9._-]{1,100}\/\.github\/workflows\/[A-Za-z0-9._-]{1,200}\.ya?ml@[\x21-\x7e]{1,250}$/;
const ID = v => /^\d{1,20}$/.test(String(v ?? ''));

/** A ref pattern matches exactly, or by prefix when it ends in `*`. */
function refMatches(pattern, ref) { return pattern.endsWith('*') ? ref.startsWith(pattern.slice(0, -1)) : ref === pattern; }

export default {
  kind: 'github',

  cleanMatch(body, { grants }) {
    const m = body.match ?? {};
    assert(ID(m.repository_id) && ID(m.repository_owner_id), 'invalid_policy', 'match.repository_id and match.repository_owner_id must be the numeric ids (GitHub API: repository.id and repository.owner.id); names are not matched');
    assert(m.issuer === undefined || ENTERPRISE_ISSUER.test(m.issuer), 'invalid_policy', `match.issuer must be ${GITHUB_ISSUER}/<enterprise> for an enterprise's customised issuer`);
    assert(Array.isArray(m.ref) && m.ref.length >= 1 && m.ref.length <= 20 && m.ref.every(r => typeof r === 'string' && REF.test(r) && !r.slice(0, -1).includes('*')), 'invalid_policy', 'match.ref must list 1–20 refs such as "refs/heads/main" or "refs/tags/v*" (a "*" only at the end)');
    assert(m.environment === undefined || (typeof m.environment === 'string' && /^[\x21-\x7e ]{1,255}$/.test(m.environment)), 'invalid_policy', 'match.environment must be an environment name');
    assert(m.workflow_ref === undefined || WORKFLOW.test(m.workflow_ref), 'invalid_policy', 'match.workflow_ref must be a workflow path such as ".github/workflows/release.yml"');
    assert(m.job_workflow_ref === undefined || JOB_WORKFLOW.test(m.job_workflow_ref), 'invalid_policy', 'match.job_workflow_ref must be "owner/repo/.github/workflows/file.yml@ref" (a reusable workflow)');
    assert(m.event_name === undefined || (Array.isArray(m.event_name) && m.event_name.length >= 1 && m.event_name.length <= 20 && m.event_name.every(e => /^[a-z_]{1,50}$/.test(e))), 'invalid_policy', 'match.event_name must list event names');
    assert(m.runner_environment === undefined || ['github-hosted', 'self-hosted'].includes(m.runner_environment), 'invalid_policy', 'match.runner_environment must be github-hosted or self-hosted');
    // Pull requests run code from whoever opened them; such policies may only read.
    if (m.event_name?.some(e => PULL_REQUEST.test(e))) {
      assert(grants.every(g => g.actions.every(a => /:read$/.test(a))), 'invalid_policy', 'A policy that accepts pull_request events may only grant read actions');
    }
    return { repository_id: String(m.repository_id), repository_owner_id: String(m.repository_owner_id), ref: m.ref, ...(m.issuer ? { issuer: m.issuer } : {}), ...Object.fromEntries(['environment', 'workflow_ref', 'job_workflow_ref', 'event_name', 'runner_environment'].filter(k => m[k] !== undefined).map(k => [k, m[k]])) };
  },

  /** The workloads a policy trusts, in words: every condition it sets. */
  sourceText(match) {
    const conditions = [
      `on ${match.ref.join(' or ')}`,
      ...(match.workflow_ref ? [`from the workflow ${match.workflow_ref}`] : []),
      ...(match.job_workflow_ref ? [`through the reusable workflow ${match.job_workflow_ref}`] : []),
      ...(match.environment ? [`in the environment “${match.environment}”`] : []),
      ...(match.event_name ? [`for the events ${match.event_name.join(', ')}`] : []),
      ...(match.runner_environment ? [`on ${match.runner_environment} runners`] : []),
      ...(match.issuer ? [`with tokens from ${match.issuer}`] : [])
    ];
    return `GitHub Actions in repository ${match.repository_id} of owner ${match.repository_owner_id} (named at https://api.github.com/repositories/${match.repository_id}), ${conditions.join(', ')},`;
  },

  /** The issuers this policy trusts (checked before any key is fetched). */
  issuers(match) { return [match.issuer ?? GITHUB_ISSUER]; },

  /** Does a verified token match the policy? Returns null when it does, or the reason it does not. */
  mismatch(claims, match) {
    if (String(claims.repository_id) !== match.repository_id) return 'repository_id';
    if (String(claims.repository_owner_id) !== match.repository_owner_id) return 'repository_owner_id';
    if (typeof claims.ref !== 'string' || !match.ref.some(p => refMatches(p, claims.ref))) return 'ref';
    if (match.environment !== undefined && claims.environment !== match.environment) return 'environment';
    if (match.workflow_ref !== undefined) {
      // workflow_ref is "<owner>/<repo>/<path>@<ref>"; compare the path in this repository.
      const path = typeof claims.workflow_ref === 'string' ? claims.workflow_ref.split('@')[0].split('/').slice(2).join('/') : null;
      if (path !== match.workflow_ref) return 'workflow_ref';
    }
    if (match.job_workflow_ref !== undefined && claims.job_workflow_ref !== match.job_workflow_ref) return 'job_workflow_ref';
    const event = String(claims.event_name ?? '');
    if (match.event_name ? !match.event_name.includes(event) : PULL_REQUEST.test(event)) return 'event_name';
    if (match.runner_environment !== undefined && claims.runner_environment !== match.runner_environment) return 'runner_environment';
    return null;
  },

  /** The `wl.github` claim and the device name of the workload credential. */
  describe(claims) {
    const pick = ['repository_id', 'repository', 'repository_owner_id', 'run_id', 'run_attempt', 'sha', 'ref', 'workflow_ref', 'job_workflow_ref', 'environment', 'event_name', 'actor_id', 'runner_environment'];
    const wl = Object.fromEntries(pick.filter(k => typeof claims[k] === 'string' && claims[k].length <= 300).map(k => [k, claims[k]]));
    return { wl, name: `GitHub Actions ${String(claims.repository ?? claims.repository_id).slice(0, 60)} run ${String(claims.run_id ?? '?').slice(0, 20)}` };
  }
};
