import { describe, it, expect } from 'vitest';
import { generateKeyPair, exportPublicJwk } from './jose.js';
import { signJwt, publicKeyJwk } from './jwt.js';
import {
  DBSC_TYP, dbscRegistrationHeader, dbscChallengeHeader, verifyDbscProof,
  dbscSessionConfig, dbscClearSessionConfig
} from './dbsc.js';

// STATUS B16 GO11 §15.1: Chrome Device Bound Session Credentials (DBSC) helpers in @devicebasedauth/verify.

describe('Chrome Device Bound Session Credentials (GO11 §15.1)', () => {
  it('formats Secure-Session-Registration and Secure-Session-Challenge headers and Session Instructions', () => {
    expect(dbscRegistrationHeader({ path: '/auth/dbsc/register', challenge: 'chal_abc123', authorization: 'reg_tok' }))
      .toBe('(ES256 RS256);path="/auth/dbsc/register";challenge="chal_abc123";authorization="reg_tok"');
    expect(dbscChallengeHeader({ challenge: 'chal_next', sessionId: 'sess_42' }))
      .toBe('"chal_next";id="sess_42"');

    const cfg = dbscSessionConfig({
      sessionId: 'sess_42',
      refreshUrl: '/auth/dbsc/refresh',
      origin: 'https://hashbin.org',
      cookieName: '__Host-dba_session'
    });
    expect(cfg).toEqual({
      session_identifier: 'sess_42',
      refresh_url: '/auth/dbsc/refresh',
      scope: {
        origin: 'https://hashbin.org',
        include_site: false,
        scope_specification: [{ type: 'include', domain: 'hashbin.org', path: '/' }]
      },
      credentials: [{ type: 'cookie', name: '__Host-dba_session', attributes: 'Secure; HttpOnly; SameSite=Lax' }]
    });
    expect(dbscClearSessionConfig('sess_42')).toEqual({ session_identifier: 'sess_42', continue: false });
  });

  it('verifies ES256 and RS256 registration and refresh proofs and rejects swapped keys, wrong challenges and skewed iat', async () => {
    const now = 1_800_000_000;
    const ecPair = await generateKeyPair(false);
    const ecJwk = await exportPublicJwk(ecPair.publicKey);

    // Registration proof (ES256)
    const regProof = await signJwt(
      { alg: 'ES256', typ: DBSC_TYP, jwk: ecJwk },
      { jti: 'chal_reg_1', aud: 'https://hashbin.org/auth/dbsc/register', iat: now },
      ecPair.privateKey
    );
    const registered = await verifyDbscProof(regProof, {
      expectedChallenge: 'chal_reg_1',
      expectedAud: 'https://hashbin.org/auth/dbsc/register',
      now
    });
    expect(registered.jwk).toEqual(ecJwk);
    expect(registered.jkt).toMatch(/^[A-Za-z0-9_-]{43}$/);

    // Refresh proof signed by the same registered key succeeds
    const refProof = await signJwt(
      { alg: 'ES256', typ: DBSC_TYP },
      { jti: 'chal_ref_2', aud: 'https://hashbin.org/auth/dbsc/refresh', iat: now + 60 },
      ecPair.privateKey
    );
    const refreshed = await verifyDbscProof(refProof, {
      expectedChallenge: 'chal_ref_2',
      expectedAud: 'https://hashbin.org/auth/dbsc/refresh',
      publicKey: registered.jwk,
      now: now + 60
    });
    expect(refreshed.jkt).toBe(registered.jkt);

    // Swapped attacker key trying to refresh fails even if attacker puts their own jwk in header
    const attacker = await generateKeyPair(false);
    const attackerJwk = await exportPublicJwk(attacker.publicKey);
    const forged = await signJwt(
      { alg: 'ES256', typ: DBSC_TYP, jwk: attackerJwk },
      { jti: 'chal_ref_2', aud: 'https://hashbin.org/auth/dbsc/refresh', iat: now + 60 },
      attacker.privateKey
    );
    await expect(verifyDbscProof(forged, {
      expectedChallenge: 'chal_ref_2',
      expectedAud: 'https://hashbin.org/auth/dbsc/refresh',
      publicKey: registered.jwk,
      now: now + 60
    })).rejects.toMatchObject({ code: 'bad_signature' });

    // Wrong challenge rejected
    await expect(verifyDbscProof(refProof, {
      expectedChallenge: 'other_chal',
      expectedAud: 'https://hashbin.org/auth/dbsc/refresh',
      publicKey: registered.jwk,
      now: now + 60
    })).rejects.toMatchObject({ code: 'dbsc_challenge_mismatch' });

    // Skewed iat rejected
    await expect(verifyDbscProof(refProof, {
      expectedChallenge: 'chal_ref_2',
      expectedAud: 'https://hashbin.org/auth/dbsc/refresh',
      publicKey: registered.jwk,
      now: now + 900
    })).rejects.toMatchObject({ code: 'dbsc_iat_out_of_range' });

    // RS256 hardware key registration & refresh also works
    const rsaPair = await crypto.subtle.generateKey(
      { name: 'RSASSA-PKCS1-v1_5', modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: 'SHA-256' },
      true, ['sign', 'verify']
    );
    const rsaJwk = publicKeyJwk(await crypto.subtle.exportKey('jwk', rsaPair.publicKey));
    const rsaReg = await signJwt(
      { alg: 'RS256', typ: DBSC_TYP, jwk: rsaJwk },
      { jti: 'chal_rsa_1', aud: 'https://cronly.org/auth/dbsc/register', iat: now },
      rsaPair.privateKey
    );
    const verifiedRsa = await verifyDbscProof(rsaReg, {
      expectedChallenge: 'chal_rsa_1',
      expectedAud: 'https://cronly.org/auth/dbsc/register',
      now
    });
    expect(verifiedRsa.jwk.kty).toBe('RSA');
    expect(verifiedRsa.jkt).toMatch(/^[A-Za-z0-9_-]{43}$/);
  });
});
