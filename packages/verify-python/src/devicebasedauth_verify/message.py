"""
Device messages (typ "dba-message+jwt", spec/messages.md): an authorization request signed by a
device's key that may travel through relays and queues. Port of packages/verify/src/message.js.
"""
from __future__ import annotations

import base64
import re
import secrets
import time

from . import _js
from ._js import get, is_safe_integer
from .credential import CLOCK_SKEW, ReplayCache, VerificationError
from .jose import decode_jws, export_public_jwk, jwk_thumbprint, sign_jws, verify_jws
from .roles import role_id_of

MESSAGE_TYP = "dba-message+jwt"
MESSAGE_MAX_LIFE = 600
MESSAGE_MAX_LENGTH = 16384
# How long a message id must be remembered: from CLOCK_SKEW before iat to CLOCK_SKEW after exp.
MESSAGE_REPLAY_TTL = MESSAGE_MAX_LIFE + 2 * CLOCK_SKEW + 5

_AUDIENCE = re.compile(r"[a-z0-9]([a-z0-9.-]{0,251}[a-z0-9])?")
_DEVICE = re.compile(r"device:dk_[A-Za-z0-9_-]{43}")
_SHA256 = re.compile(r"[A-Za-z0-9_-]{43}")
_ABSENT = object()


def is_addressee(to) -> bool:
    """Is this something a message can be addressed to: an audience, device:<dk_...> or role:<role_...>?"""
    if not isinstance(to, str):
        return False
    if to.startswith("role:"):
        return role_id_of(to) is not None
    pattern = _DEVICE if to.startswith("device:") else _AUDIENCE
    return pattern.fullmatch(to) is not None


def _claims_problem(p: dict):
    act, res, iat, exp, jti = p.get("act"), p.get("res", _ABSENT), p.get("iat"), p.get("exp"), p.get("jti")
    if not isinstance(act, str) or not act or _js.js_len(act) > 300 or "*" in act:
        return "act must be one action, without wildcards"
    if res is not _ABSENT and (not isinstance(res, str) or _js.js_len(res) > 1024):
        return "res must be a string of at most 1024 characters"
    if not is_addressee(p.get("to")):
        return "to must be an audience, device:<dk_...> or role:<role_...>"
    if not is_safe_integer(iat) or not is_safe_integer(exp):
        return "iat and exp must be NumericDates"
    if exp <= iat or exp - iat > MESSAGE_MAX_LIFE:
        return f"exp must be 1 to {MESSAGE_MAX_LIFE} seconds after iat"
    if not isinstance(jti, str) or not 8 <= _js.js_len(jti) <= 128:
        return "jti must have 8 to 128 characters"
    if "body_sha256" in p and ("body" in p or not isinstance(p["body_sha256"], str) or not _SHA256.fullmatch(p["body_sha256"])):
        return "body_sha256 must be a base64url SHA-256, without body beside it"
    return None


def create_message(*, private_key, credential: dict, act: str, to: str, res: str | None = None, ttl: int = MESSAGE_MAX_LIFE,
                   now: int | None = None, jti: str | None = None, **body) -> str:
    """
    Sign a message with the device key (a cryptography private key) of a credential (its payload).
    Pass body=<any JSON value> or body_sha256=<base64url digest>, or neither. Raises ValueError
    (its text starts with 'invalid_message') when it would not be well formed.
    """
    if set(body) - {"body", "body_sha256"}:
        raise TypeError("create_message takes body or body_sha256")
    if not isinstance(get(credential, "cid"), str):
        raise ValueError("invalid_message: a device credential is required")
    now = int(time.time()) if now is None else now
    jti = base64.urlsafe_b64encode(secrets.token_bytes(16)).rstrip(b"=").decode() if jti is None else jti
    payload = {"act": act, **({} if res is None else {"res": res}), "to": to, "iat": now, "exp": now + ttl, "jti": jti, **body}
    problem = _claims_problem(payload)
    if problem:
        raise ValueError(f"invalid_message: {problem}")
    jws = sign_jws({"typ": MESSAGE_TYP, "cid": credential["cid"], "jwk": export_public_jwk(private_key.public_key())}, payload, private_key)
    if len(jws) > MESSAGE_MAX_LENGTH:
        raise ValueError(f"invalid_message: a message may be at most {MESSAGE_MAX_LENGTH} characters; send body_sha256 and the body beside it")
    return jws


def verify_message(jws, *, credential: dict, names, now: int | None = None) -> dict:
    """
    Verify a message against an already-verified device credential payload: signature, shape,
    addressee (one of names) and time. Not the grants, nor whether it was seen before:
    Verifier.verify_message does all of it. Returns {header, payload}. Raises VerificationError.
    """
    now = int(time.time()) if now is None else now
    try:
        decoded = decode_jws(jws, MESSAGE_MAX_LENGTH)
    except ValueError:
        raise VerificationError("invalid_format", "Message is not a compact JWS") from None
    header, payload = decoded["header"], decoded["payload"]
    if not _js.strict_eq(get(header, "typ"), MESSAGE_TYP) or not _js.strict_eq(get(header, "alg"), "ES256"):
        raise VerificationError("wrong_type", f"Expected typ {MESSAGE_TYP} and alg ES256")
    try:
        thumbprint = jwk_thumbprint(get(header, "jwk"))
    except ValueError:
        raise VerificationError("invalid_message", "Message header jwk is not a P-256 key") from None
    jkt = get(get(credential, "cnf"), "jkt")
    if not isinstance(jkt, str) or thumbprint != jkt:
        raise VerificationError("key_mismatch", "Message was not signed by the credential key")
    try:
        signed = verify_jws(jws, header["jwk"], MESSAGE_MAX_LENGTH) is not None
    except ValueError:
        signed = False
    if not signed:
        raise VerificationError("invalid_signature", "Message signature does not verify")
    if not _js.strict_eq(get(header, "cid"), get(credential, "cid")):
        raise VerificationError("wrong_credential", "Message names another credential")
    problem = _claims_problem(payload)
    if problem:
        raise VerificationError("invalid_message", problem)
    if payload["to"] not in names:
        raise VerificationError("wrong_addressee", f"Message is for {payload['to']}")
    if payload["iat"] > now + CLOCK_SKEW or payload["exp"] < now - CLOCK_SKEW:
        raise VerificationError("stale_message", "Message is not valid yet, or has expired")
    return {"header": header, "payload": payload}


class MessageVerifier:
    """The message half of Verifier (verifier.py), which supplies verify, decide and the rest."""

    def _set_up_messages(self, names, message_replay) -> None:
        """
        names: who this receiver is: its device:<dk_...> and role:<role_...> names, and the audience
        if it is that site. Default [audience]. message_replay: a replay cache of their own, since messages live longer than
        proofs; share one (anything with check(key, now)) between processes that get the same messages.
        """
        self.names = [self.audience] if names is None else list(names)
        if not all(n == self.audience or (is_addressee(n) and n.startswith(("device:", "role:"))) for n in self.names):
            raise ValueError("names must list device:<dk_...> and role:<role_...> names, or the audience")
        self.message_replay = None if message_replay is False else (message_replay or ReplayCache(MESSAGE_REPLAY_TTL))

    def _check_message(self, message: str, credential: str):
        payload = self.verify(credential)["payload"]
        return payload, verify_message(message, credential=payload, names=self.names, now=self._clock())["payload"]

    @staticmethod
    def _described(result: dict, payload: dict, claims: dict) -> dict:
        return {**result, "claims": claims, "action": claims["act"], "resource": claims.get("res"),
                "from": payload.get("dk") if is_addressee(f"device:{payload.get('dk')}") else f"dk_{payload['cnf']['jkt']}"}

    def verify_message(self, message: str, credential: str, *, confirmation: str | None = None) -> dict:
        """
        Verify a device message (spec/messages.md), its credential (revocation included) and that the
        sender's grants allow its act and res, offline. Returns what decide does, plus claims (the
        message's), action, resource and from (the sender's device key id). An allowed message is
        accepted once. Check that action is one you mean to carry out: the sender chose it.
        """
        try:
            payload, claims = self._check_message(message, credential)
            confirmed = self._confirm(confirmation, payload) if confirmation else None
            result = self.decide(payload, claims["act"], resource=claims.get("res"), confirmation=confirmed, resolved=self.resolve_net(payload.get("grants"), payload))
            # Last, so a refused message can go on to verify_message_online.
            if result["allow"] and self.message_replay is not None and not self.message_replay.check(f"m:{payload['cnf']['jkt']}:{claims['jti']}", self._clock()):
                raise VerificationError("replayed_message", "Message was already used")
            return self._described(result, payload, claims)
        except VerificationError as error:
            return {"allow": False, "status": error.status, "code": error.code, "message": error.message, "reasons": []}

    def verify_message_online(self, message: str, credential: str) -> dict:
        """verify_message, decided by devicebasedauth.org (metered): for grants with usage limits, gates or require.online."""
        try:
            payload, claims = self._check_message(message, credential)
        except VerificationError as error:
            return {"allow": False, "status": error.status, "code": error.code, "message": error.message, "reasons": []}
        return self._described(self._ask_issuer({"credential": credential, "message": message, "audience": self.audience,
                                                 "action": claims["act"], "resource": claims.get("res")}), payload, claims)
