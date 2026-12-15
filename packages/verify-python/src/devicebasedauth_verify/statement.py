"""
Device statements (typ "dba-statement+jwt", spec/credential.md §10): a payload chosen by a
relying party, signed by the device key of a credential, checkable offline. Port of
packages/verify/src/statement.js.
"""
from __future__ import annotations

import time

from . import _js
from ._js import get, is_safe_integer
from .credential import CLOCK_SKEW, VerificationError
from .jose import decode_jws, export_public_jwk, jwk_thumbprint, sign_jws, verify_jws

STATEMENT_TYP = "dba-statement+jwt"
STATEMENT_MAX_AGE = 300
STATEMENT_MAX_LENGTH = 16384


def create_statement(*, private_key, credential: dict, aud: str, payload: dict | None = None, now: int | None = None) -> str:
    """
    Sign a statement with a device key (a cryptography private key) for an audience of the
    credential (its payload). The signer sets aud and iat. Raises ValueError with
    'audience_not_granted' or 'invalid_payload'.
    """
    payload = {} if payload is None else payload
    if not isinstance(get(credential, "cid"), str) or not isinstance(get(credential, "aud"), list):
        raise ValueError("invalid_payload")
    if not isinstance(aud, str) or aud not in credential["aud"]:
        raise ValueError("audience_not_granted")
    if not isinstance(payload, dict) or ("aud" in payload and payload["aud"] != aud):
        raise ValueError("invalid_payload")
    jwk = export_public_jwk(private_key.public_key())
    claims = {**payload, "aud": aud, "iat": int(time.time()) if now is None else now}
    jws = sign_jws({"typ": STATEMENT_TYP, "cid": credential["cid"], "jwk": jwk}, claims, private_key)
    if len(jws) > STATEMENT_MAX_LENGTH:
        raise ValueError("invalid_payload")
    return jws


def verify_statement(jws, *, credential: dict, audience: str | None = None, max_age_seconds: int = STATEMENT_MAX_AGE,
                     now: int | None = None) -> dict:
    """
    Verify a statement against an already-verified device credential payload (verify the
    credential, including revocation, first: Verifier.verify_statement does both).
    Returns {header, payload}. Raises VerificationError: invalid_format, wrong_type,
    invalid_statement, key_mismatch, invalid_signature, wrong_credential, wrong_audience,
    stale_statement.
    """
    now = int(time.time()) if now is None else now
    try:
        decoded = decode_jws(jws, STATEMENT_MAX_LENGTH)
    except ValueError:
        raise VerificationError("invalid_format", "Statement is not a compact JWS") from None
    header, payload = decoded["header"], decoded["payload"]
    if not _js.strict_eq(get(header, "typ"), STATEMENT_TYP) or not _js.strict_eq(get(header, "alg"), "ES256"):
        raise VerificationError("wrong_type", f"Expected typ {STATEMENT_TYP} and alg ES256")
    try:
        thumbprint = jwk_thumbprint(get(header, "jwk"))
    except ValueError:
        raise VerificationError("invalid_statement", "Statement header jwk is not a P-256 key") from None
    jkt = get(get(credential, "cnf"), "jkt")
    if not isinstance(jkt, str) or thumbprint != jkt:
        raise VerificationError("key_mismatch", "Statement was not signed by the credential key")
    try:
        signed = verify_jws(jws, header["jwk"], STATEMENT_MAX_LENGTH) is not None
    except ValueError:
        signed = False
    if not signed:
        raise VerificationError("invalid_signature", "Statement signature does not verify")
    if not _js.strict_eq(get(header, "cid"), get(credential, "cid")):
        raise VerificationError("wrong_credential", "Statement names another credential")
    aud, iat = get(payload, "aud"), get(payload, "iat")
    if not isinstance(aud, str) or not is_safe_integer(iat):
        raise VerificationError("invalid_statement", "Statement needs aud (a string) and iat (a NumericDate)")
    granted = get(credential, "aud")
    if not isinstance(granted, list) or aud not in granted or (audience is not None and aud != audience):
        raise VerificationError("wrong_audience", f"Statement is not for {audience if audience is not None else 'this credential'}")
    if iat > now + CLOCK_SKEW or iat < now - max_age_seconds - CLOCK_SKEW:
        raise VerificationError("stale_statement", "Statement iat is outside the allowed window")
    return {"header": header, "payload": payload}
