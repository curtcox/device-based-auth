/** The device's lifecycle: enroll, import, renew (and rotate) and revoke. */
import { rm } from 'node:fs/promises';
import { hostname } from 'node:os';
import { inspectCredential } from '@devicebasedauth/verify';
import { UsageError, ApiError } from '../errors.js';
import { secondsOption } from '../args.js';
import { DEFAULT_APPROVAL_WAIT_SECONDS, approvalWindow } from '../approval-wait.js';
import { audiencesFromOption, confirmFromOptions, grantsFromOptions, enrollmentPayload, enrollmentTokenOption, signEnrollmentRequest, rotationProof, pollEnrollment } from '../enrollment.js';
import { newDeviceKey, tpmKeyFile, windowsTpmKeyFile, loadDeviceKey, keyStoreOption, saveDeviceKey, forgetDeviceKey, credentialMatchesKey } from '../device-key.js';
import { describeCredential, shouldRenew, relativeTime } from '../credentials.js';
import { TPM_BACKEND, TPM_PROTECTION, createTpmKey, tpmAttestation, tpmAvailable } from '../tpm.js';
import { WINDOWS_TPM_BACKEND } from '../windows-tpm.js';
import { out, note, readJsonFile, readTextFile, writePrivate, ensureDir, loadProfile, releaseKey, requireDevice, usableDevice, keyWithdrawn, credentialArgument, lastAccount, saveCredential, withAccount, writeConfig } from './profile.js';

/**
 * A new device key, kept as `mode` says: made in the TPM for "tpm" (through tpm2-tools, or on
 * Windows the Platform Crypto Provider), else in software and saved by saveDeviceKey. Returns
 * { key, saved } like saveDeviceKey's result plus the loaded key.
 */
export async function newSavedKey(profile, mode) {
  if (mode !== 'tpm') {
    const key = await newDeviceKey();
    return { key, saved: await saveDeviceKey(key, { mode, secrets: profile.secrets }) };
  }
  if (profile.tpm.backend === WINDOWS_TPM_BACKEND) {
    let made;
    try { made = await profile.tpm.create(); } catch (error) { throw new UsageError(`Could not make a key in the TPM: ${error.message}. --key-store tpm on Windows needs a TPM 2.0 that Windows uses (tpm.msc shows it ready).`); }
    const file = windowsTpmKeyFile(made);
    return { key: await loadDeviceKey(file, { tpm: profile.tpm }), saved: { file, keyProtection: TPM_PROTECTION, store: null } };
  }
  if (!await tpmAvailable(profile.tpm.open)) throw new UsageError('No TPM is reachable: --key-store tpm needs tpm2-tools 5 and access to the TPM (/dev/tpmrm0, usually the "tss" group, or TPM2TOOLS_TCTI).');
  const made = await createTpmKey(profile.tpm.open);
  const file = tpmKeyFile(made);
  return { key: await loadDeviceKey(file, { tpm: profile.tpm }), saved: { file, keyProtection: TPM_PROTECTION, store: null } };
}

/**
 * The TPM's proof that the key is inside it. Enrollment goes ahead without one when the TPM
 * cannot give it (no EK certificate, a manufacturer the server does not know): the credential is
 * then still TPM-bound but grants that require attestation will deny.
 */
async function attestTpmKey(profile, key) {
  try {
    const attestation = await tpmAttestation(profile.tpm.open, key.tpm, { post: (path, body) => profile.client.request('POST', path, { body }) });
    note('The TPM proved the key is inside it (EK credential activation).');
    return attestation;
  } catch (error) {
    note(`dba: enrolling without attestation: ${error.message}${error.code ? ` (${error.code})` : ''}. Grants that require hardware attestation will deny this device.`);
    return undefined;
  }
}

/**
 * The key of the profile `name`, for a second profile of the same device (--link-home): its
 * current credential proves to devicebasedauth.org whose device this is (spec/home-links.md).
 * Returns { key, saved, prior }, saved as newSavedKey gives it.
 */
async function homeKey(profile, name) {
  const home = await loadProfile({ profile: name, origin: profile.origin });
  if (home.paths.dir === profile.paths.dir) throw new UsageError('--link-home names another profile: give the new credential its own with --profile NAME');
  const { key, credential } = await requireDevice(home);
  if (inspectCredential(credential).payload.exp * 1000 <= Date.now()) throw new UsageError(`The credential in profile ${name} has expired; enroll it again first.`);
  const file = await readJsonFile(home.paths.key);
  // Windows seals a copy for each profile directory; every other store keeps one for both.
  if (file.key_store_account && profile.secrets?.backend === 'windows-dpapi') return { key, saved: await saveDeviceKey(key, { mode: 'os', secrets: profile.secrets }), prior: credential };
  return { key, saved: { file, keyProtection: file.key_protection, store: null }, prior: credential };
}

/** What a resumed enrollment already settled, so it cannot be given again. */
const SETTLED_OPTIONS = ['force', 'token', 'invitation', 'account', 'site', 'any-account', 'link-home', 'lifetime', 'name', 'kind', 'key-store', 'print-request', 'confirm-every', 'confirm-timeout', 'confirm-on-timeout'];
const LIST_OPTIONS = ['aud', 'action', 'grant'];

/** `dba enroll --resume`: the saved request and its key, waited for again. */
async function resumeEnrollment(profile, options, pending, waitSeconds) {
  if (SETTLED_OPTIONS.some(name => options[name]) || LIST_OPTIONS.some(name => options[name]?.length)) throw new UsageError('enroll --resume reuses the saved request; only --wait may be changed.');
  const file = await readJsonFile(profile.paths.key);
  if (pending?.kind !== 'enroll' || !file) throw new UsageError(`No pending enrollment in ${profile.paths.dir}.`);
  if (await readTextFile(profile.paths.credential)) throw new UsageError('This profile already has a credential.');
  const key = await loadDeviceKey(file, { secrets: profile.secrets, tpm: profile.tpm });
  return finishEnrollment(profile, key, pending.start, waitSeconds);
}

/** The enrollment token or invitation given, at most one of them. */
function enrollmentOffer(options) {
  const token = enrollmentTokenOption({ flag: options.token, env: process.env });
  if (token && options['print-request']) throw new UsageError('--print-request is for approval links; with an enrollment token the credential is issued at once');
  const invitation = options.invitation;
  if (invitation !== undefined && (token || !/^inv_[A-Za-z0-9_.-]+$/.test(invitation))) throw new UsageError('--invitation takes an inv_… invitation, and cannot be combined with an enrollment token');
  if (invitation && LIST_OPTIONS.some(name => options[name]?.length)) throw new UsageError('An invitation sets the audiences and grants; leave out --aud, --action and --grant');
  return { token, invitation };
}

/** What --account, --site and --any-account may not be combined with, checked before anything is asked or made. */
function checkApprover(options, { token, invitation }) {
  const { account, site } = options;
  const given = ['account', 'site', 'any-account'].filter(name => options[name] !== undefined);
  if (!given.length) return;
  if (given.length > 1) throw new UsageError('Say who may approve with one of --account, --site and --any-account, not both');
  if (token) throw new UsageError('With an enrollment token nobody approves this device: leave out --account, --site and --any-account');
  if (invitation) throw new UsageError('Only the account that made an invitation can approve it: leave out --account, --site and --any-account');
  if (account !== undefined && !/^[A-Za-z0-9_:-]{1,128}$/.test(account)) throw new UsageError('--account takes an account id, such as acct_…; the Account page shows it');
  if (site === '') throw new UsageError('--site takes the hostname of a registered site');
}

/**
 * The account that must approve: the one named, the owner of the site named, or else the one this
 * profile used before (`remembered`). None for any account, and when a token or an invitation
 * settles it.
 * @returns {Promise<{ account?: string, remembered?: true }>}
 */
async function approvingAccount(profile, options, { token, invitation }) {
  if (options.account !== undefined) return { account: options.account };
  if (options.site !== undefined) return { account: await siteOwner(profile, options.site) };
  if (options['any-account'] || token || invitation) return {};
  const account = await lastAccount(profile);
  return account === undefined ? {} : { account, remembered: true };
}

/** The account that owns a registered site. */
async function siteOwner(profile, site) {
  const { owner } = await profile.client.request('GET', `/api/v1/audiences/${encodeURIComponent(site.toLowerCase())}`);
  if (!owner) throw new Error(`The server did not say which account owns ${site}`);
  note(`${site} belongs to account ${owner}, so only that account can approve this device.`);
  return owner;
}

/** What the options ask for: { token, invitation, aud, grants, lifetime, confirm, linkHome, keyStore }. */
function enrollmentPlan(options) {
  const { token, invitation } = enrollmentOffer(options);
  checkApprover(options, { token, invitation });
  // With a token, audiences and grants are optional: the token's template applies.
  const aud = invitation || (token && !options.aud?.length) ? undefined : audiencesFromOption(options.aud);
  const grants = invitation || (token && !options.grant?.length && !options.action?.length) ? undefined : grantsFromOptions(options);
  const lifetime = secondsOption(options.lifetime, 'lifetime');
  const confirm = confirmFromOptions(options);
  if (confirm && token) throw new UsageError('With an enrollment token nobody approves this device, so it cannot propose confirmation');
  const linkHome = options['link-home'];
  if (linkHome && options['key-store']) throw new UsageError('--link-home uses the key of the profile it names; leave out --key-store');
  return { token, invitation, aud, grants, lifetime, confirm, linkHome, keyStore: keyStoreOption({ flag: options['key-store'], env: process.env }) };
}

/** Make (or share) the device key and keep it in the profile. Returns { key, saved, prior? }. */
async function keepKey(profile, { linkHome, keyStore }) {
  const previous = await readJsonFile(profile.paths.key);
  const kept = linkHome ? await homeKey(profile, linkHome) : await newSavedKey(profile, keyStore);
  await ensureDir(profile.paths.dir);
  await writePrivate(profile.paths.key, `${JSON.stringify(kept.saved.file, null, 2)}\n`);
  await releaseKey(profile, previous);
  await rm(profile.paths.pending, { force: true });
  return kept;
}

/** Say on stderr where the private key is. */
function noteKeyPlace(profile, { linkHome, keyStore }, { key, saved, prior }) {
  if (prior) note(`Using the key of profile ${linkHome}; the account that issued its credential is named as this device's home.`);
  else if (key.tpm || key.keyName) note(`The private key is in ${profile.tpm.name}; it cannot leave it.`);
  else if (saved.store) note(`Keeping the private key in ${profile.secrets.name}.`);
  else if (keyStore === 'auto' && profile.secrets) note(`${profile.secrets.name} is not available; keeping the private key in ${profile.paths.key} (0600).`);
}

/** The enrollment request, signed by the kept key and attested when the TPM can. */
async function signedRequest(profile, options, plan, { key, saved, prior }) {
  const attestation = key.tpm ? await attestTpmKey(profile, key) : undefined;
  if (key.keyName) note('dba: enrolling without attestation: dba cannot yet ask Windows to prove the key is in its TPM. Grants that require hardware attestation will deny this device.');
  const { aud, grants, lifetime, invitation, account, confirm } = plan;
  return signEnrollmentRequest(key, enrollmentPayload({ aud, grants, name: options.name || hostname(), kind: options.kind, lifetime, keyProtection: saved.keyProtection, attestation, invitation, account, prior, confirm }));
}

/** Save an issued credential and describe it. `expected`: the account that had to approve it. */
async function saveIssued(profile, credential, message, expected) {
  await saveCredential(profile, credential, { expected });
  out(message);
  out('');
  for (const line of describeCredential(inspectCredential(credential).payload)) out(line);
}

/** `dba enroll`: a new key, then a credential by approval link or enrollment token. */
export async function enroll(profile, { options }) {
  const waitSeconds = approvalWindow(secondsOption(options.wait, 'wait') ?? DEFAULT_APPROVAL_WAIT_SECONDS);
  const pending = await readJsonFile(profile.paths.pending);
  if (options.resume) return resumeEnrollment(profile, options, pending, waitSeconds);
  if (pending && !options.force) throw new UsageError('This profile has a pending request. Use enroll --resume for an enrollment, or --force to replace its key deliberately.');
  const plan = enrollmentPlan(options);
  // Replacing the key orphans the current credential, so never do it by accident.
  if (!options.force && await readTextFile(profile.paths.credential)) throw new UsageError(`This profile already has a credential (${profile.paths.credential}). Use --profile NAME for another device, or --force to replace it.`);

  Object.assign(plan, await approvingAccount(profile, options, plan));
  const before = await lastAccount(profile);
  // Keep the key before asking, so an interrupted wait can still be finished with `dba import`,
  // and so the request can say where the key lives.
  const kept = await keepKey(profile, plan);
  const request = await signedRequest(profile, options, plan, kept);
  noteKeyPlace(profile, plan, kept);
  await rm(profile.paths.credential, { force: true });
  // `dba import` holds what comes back to the same account.
  await writeConfig(profile, { accounts: withAccount(profile, before), requested_account: plan.account });
  if (options['print-request']) { note(whoMayApprove({ ...plan, invited: Boolean(plan.invitation) })); return out(request); }
  if (plan.token) {
    const issued = await profile.client.request('POST', '/api/v1/enrollments/redeem', { body: { request, enrollment_token: plan.token } });
    return saveIssued(profile, issued.credential, 'Enrolled with the enrollment token. Saved the credential.');
  }
  const start = await profile.client.request('POST', '/api/v1/enrollments', { body: { request, approval_timeout_seconds: approvalWindow(waitSeconds) } });
  if (needsConfirmation(plan.grants)) start.needs_confirmation = true;
  Object.assign(start, { account: plan.account, remembered: plan.remembered, invited: Boolean(plan.invitation) });
  await writePrivate(profile.paths.pending, `${JSON.stringify({ kind: 'enroll', start }, null, 2)}\n`);
  return finishEnrollment(profile, kept.key, start, waitSeconds);
}

/** Approving a device that acts on devicebasedauth.org itself needs its owner to confirm it is them. */
const needsConfirmation = grants => (grants || []).some(g => g.actions?.some(a => a === '*' || a.startsWith('dba:')));

/** Who can approve a request, in a sentence. */
function whoMayApprove({ account, remembered, invited }) {
  if (invited) return 'Only the account that made the invitation can approve this.';
  if (!account) return 'Any devicebasedauth.org account can approve this. To let only yours, run again with --force and --account acct_… or --site DOMAIN.';
  return `Only account ${account} can approve this${remembered ? ' (the account this profile used before; --force --any-account lets another)' : ''}.`;
}

/** Pick up the same approval with the same key after a process or agent interruption. */
async function finishEnrollment(profile, key, start, waitSeconds) {
  if (start.needs_confirmation) {
    out('Approving this device needs the owner to confirm it is them: by signing in again with Google or GitHub, or with a passkey or authenticator app.');
    out('They can check that first on the Account page: https://devicebasedauth.org/app.html#account');
    out('');
  }
  out(whoMayApprove(start));
  out(`Ask ${start.account ? 'its' : 'the account'} owner to open this link while signed in to ${start.account ? 'that account' : 'devicebasedauth.org'}, check the grants and approve:`);
  out('');
  out(start.approval_url);
  out('');
  const wait = Math.min(waitSeconds, start.expires_in ?? waitSeconds);
  note(`Waiting for approval (giving up ${relativeTime(Math.floor(Date.now() / 1000) + wait)}; Ctrl-C to stop)…`);
  const result = await pollEnrollment(profile.client, start, { waitSeconds: wait });
  if (result.status !== 'approved') {
    throw new ApiError({ denied: 'The owner denied this device.', expired: 'The enrollment request expired before anyone approved it.', timeout: 'Gave up waiting for approval.' }[result.status] || `Enrollment ended: ${result.status}`, `enrollment_${result.status}`);
  }
  if (!await credentialMatchesKey(result.credential, key)) throw new UsageError('The approved credential belongs to a different key.');
  await saveIssued(profile, result.credential, 'Approved. Saved the credential.', start.account);
}

/** `dba import`: save a credential issued for this profile's key (after `enroll --print-request`). */
export async function importCredential(profile, { positionals }) {
  const credential = await credentialArgument(positionals[0]);
  const file = await readJsonFile(profile.paths.key);
  if (!file) throw new UsageError(`No key in ${profile.paths.dir}. Run \`dba enroll --print-request\` first.`);
  if (!await credentialMatchesKey(credential, await loadDeviceKey(file, { secrets: profile.secrets, tpm: profile.tpm }))) throw new UsageError('That credential was issued for a different key (cnf.jkt does not match key.json).');
  await saveCredential(profile, credential, { expected: profile.config.requested_account });
  for (const line of describeCredential(inspectCredential(credential).payload)) out(line);
}

/** `dba renew --if-due`: renew at two thirds of the lifetime, or when the issuer withdrew the key. */
async function renewIfDue(profile) {
  const before = await requireDevice(profile);
  const { payload } = inspectCredential(before.credential);
  if (payload.exp * 1000 <= Date.now()) throw new ApiError('The credential has expired; enroll again with `dba enroll --force`.', 'expired');
  if (!shouldRenew(payload) && !await keyWithdrawn(profile, before.credential)) { out(`Not due: ${payload.cid} expires ${relativeTime(payload.exp)}; renewal is due ${relativeTime(Math.ceil(payload.iat + ((payload.exp - payload.iat) * 2) / 3))}.`); return; }
  const after = await usableDevice(profile, { force: true });
  if (after.credential === before.credential) throw new ApiError('The credential was not renewed (see the message above, or another dba process is renewing it now).', 'renew_failed');
}

/** Where a rotated key goes: the place the previous one (its key.json) was kept in. */
function keyPlace(previous) {
  if ([TPM_BACKEND, WINDOWS_TPM_BACKEND].includes(previous?.key_store)) return 'tpm';
  return previous?.key_store ? 'os' : 'file';
}

/** `dba renew`: renew now, optionally moving to a new key (--rotate), or only when due (--if-due). */
export async function renew(profile, { options }) {
  if (options['if-due']) {
    if (options.rotate) throw new UsageError('--if-due and --rotate cannot be combined');
    return renewIfDue(profile);
  }
  const device = await requireDevice(profile);
  const { cid } = inspectCredential(device.credential).payload;
  const previous = options.rotate ? await readJsonFile(profile.paths.key) : null;
  // The new key goes where the old one was. In the OS store it gets its own entry now (named by
  // its thumbprint, so the old one is untouched); key.json changes only after the server agreed:
  // until then the old key and credential are the good pair. A rotated credential carries no
  // attestation (the server drops it), so a TPM key is not attested again here.
  const fresh = options.rotate ? await newSavedKey(profile, keyPlace(previous)) : null;
  const next = fresh?.key ?? null;
  const saved = fresh?.saved ?? null;
  const body = next ? { new_key_proof: await rotationProof(next, cid) } : {};
  let result;
  try {
    result = await profile.client.request('POST', `/api/v1/credentials/${encodeURIComponent(cid)}/renew`, { device, body });
  } catch (error) {
    if (saved) await forgetDeviceKey(saved.file, { secrets: profile.secrets, tpm: profile.tpm });
    throw error;
  }
  if (saved) {
    await writePrivate(profile.paths.key, `${JSON.stringify(saved.file, null, 2)}\n`);
    await releaseKey(profile, previous);
  }
  await writePrivate(profile.paths.credential, `${result.credential}\n`);
  out(`${result.rotated ? 'Rotated to a new key and renewed' : 'Renewed'} ${result.cid}${result.recovered ? ' (the issuer withdrew the key that signed it; no charge)' : ''} (now ${result.jti}); expires ${new Date(result.exp * 1000).toISOString()} (${relativeTime(result.exp)}).`);
}

/** `dba revoke`: revoke this device's credential and delete its files. */
export async function revoke(profile) {
  const device = await requireDevice(profile);
  const { cid, acct } = inspectCredential(device.credential).payload;
  const accounts = withAccount(profile, acct);
  try {
    await profile.client.request('POST', '/api/v1/self/revoke', { device, body: {} });
    out(`Revoked ${cid}.`);
  } catch (error) {
    // Already dead credentials cannot authenticate to revoke themselves; deleting them is still right.
    if (!['revoked', 'expired'].includes(error.code)) throw error;
    out(`${cid} was already ${error.code}.`);
  }
  const key = await readJsonFile(profile.paths.key);
  await releaseKey(profile, key);
  for (const path of [profile.paths.pending, profile.paths.credential, profile.paths.confirmation, profile.paths.key, profile.paths.config, profile.paths.certificate, profile.paths.certificateKey, profile.paths.ca]) await rm(path, { force: true });
  // Only the account's id stays, so that enrolling again asks the same one; the saved origin goes.
  profile.config = { accounts };
  await writePrivate(profile.paths.config, `${JSON.stringify(profile.config, null, 2)}\n`);
  out(`Deleted the key and credential in ${profile.paths.dir}. The next \`dba enroll\` there asks account ${acct} again, unless you give --account, --site or --any-account.`);
}
