"""What every JWS signed by a device's key is checked for first (port of packages/verify/src/device-jws.js)."""
from __future__ import annotations

from . import _js
from ._js import get
from .credential import VerificationError
from .jose import decode_jws, jwk_thumbprint, verify_jws


def verify_device_jws(jws, *, typ: str, credential: dict, what: str, invalid: str, max_length: int) -> dict:
    """
    Check its type, that the key in its header is the credential's (a verified payload), the
    signature, and that it names the credential. Returns {header, payload}; raises VerificationError.
    """
    try:
        decoded = decode_jws(jws, max_length)
    except ValueError:
        raise VerificationError("invalid_format", f"{what} is not a compact JWS") from None
    header = decoded["header"]
    if not _js.strict_eq(get(header, "typ"), typ) or not _js.strict_eq(get(header, "alg"), "ES256"):
        raise VerificationError("wrong_type", f"{what} must have typ {typ} and alg ES256")
    try:
        thumbprint = jwk_thumbprint(get(header, "jwk"))
    except ValueError:
        raise VerificationError(invalid, f"{what} header jwk is not a P-256 key") from None
    jkt = get(get(credential, "cnf"), "jkt")
    if not isinstance(jkt, str) or thumbprint != jkt:
        raise VerificationError("key_mismatch", f"{what} was not signed by the credential key")
    try:
        signed = verify_jws(jws, header["jwk"], max_length) is not None
    except ValueError:
        signed = False
    if not signed:
        raise VerificationError("invalid_signature", f"{what} signature does not verify")
    if not _js.strict_eq(get(header, "cid"), get(credential, "cid")):
        raise VerificationError("wrong_credential", f"{what} names another credential")
    return decoded
