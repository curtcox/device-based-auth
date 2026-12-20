"""
Peer authentication (typ "dba-peer+jwt", spec/peers.md): two devices, or a device and a server, prove
to each other which device they are and what they may do. Port of packages/verify/src/peer.js.
"""
from __future__ import annotations

import base64
import re
import secrets
import time
from typing import Callable, Optional

from . import _js
from ._js import get, is_safe_integer
from .credential import CLOCK_SKEW, PROOF_MAX_AGE, VerificationError, htu
from .device_jws import verify_device_jws
from .jose import decode_jws, export_public_jwk, sign_jws
from .roles import role_id_of

PEER_TYP = "dba-peer+jwt"
PEER_MAX_LENGTH = 4096
_USES = ("answer", "finish", "server")
_CHALLENGE = re.compile(r"[A-Za-z0-9_-]{22,128}")
_DEVICE_NAME = re.compile(r"device:dk_[A-Za-z0-9_-]{43}")


def _is_device(name) -> bool:
    return isinstance(name, str) and _DEVICE_NAME.fullmatch(name) is not None


def _is_challenge(value) -> bool:
    return isinstance(value, str) and _CHALLENGE.fullmatch(value) is not None


def device_name(payload: dict) -> str:
    """``device:<dk_…>`` for a credential payload (spec/device-key-ids.md)."""
    dk = get(payload, "dk")
    return f"device:{dk}" if _is_device(f"device:{dk}") else f"device:dk_{payload['cnf']['jkt']}"


def _claims_problem(p: dict) -> Optional[str]:
    use, peer_chal, cb = p.get("use"), p.get("peer_chal"), p.get("cb")
    if not isinstance(use, str) or use not in _USES:
        return f"use must be {', '.join(_USES)}"
    if not _is_device(p.get("to")):
        return "to must be device:<dk_...>"
    if not isinstance(peer_chal, str) or not 8 <= _js.js_len(peer_chal) <= 128:
        return "peer_chal must have 8 to 128 characters"
    if not _is_challenge(p.get("chal")) if use == "answer" else "chal" in p:
        return "chal must be a challenge of 22 to 128 characters in an answer, and absent otherwise"
    if not isinstance(p.get("htu"), str) if use == "server" else "htu" in p:
        return "htu must be the URL in a server proof, and absent otherwise"
    if "cb" in p and (not isinstance(cb, str) or not 1 <= _js.js_len(cb) <= 128):
        return "cb must be a string of at most 128 characters"
    return None if is_safe_integer(p.get("iat")) else "iat must be a NumericDate"


def create_peer_proof(*, private_key, credential: dict, use: str, to: str, peer_chal: str, chal: Optional[str] = None,
                      cb: Optional[str] = None, htu: Optional[str] = None, now: Optional[int] = None) -> str:
    """Sign a peer proof with the device key of a credential (its payload). Most callers want Peer or create_server_proof."""
    optional = {k: v for k, v in (("chal", chal), ("cb", cb), ("htu", htu)) if v is not None}
    payload = {"use": use, "to": to, "peer_chal": peer_chal, **optional, "iat": int(time.time()) if now is None else now}
    problem = _claims_problem(payload) if isinstance(get(credential, "cid"), str) else "a device credential is required"
    if problem:
        raise ValueError(f"invalid_peer_proof: {problem}")
    return sign_jws({"typ": PEER_TYP, "cid": credential["cid"], "jwk": export_public_jwk(private_key.public_key())}, payload, private_key)


def verify_peer_proof(jws, *, credential: dict, use: str, to: str, peer_chal: str, cb: Optional[str] = None,
                      htu: Optional[str] = None, now: Optional[int] = None) -> dict:
    """
    Verify a peer proof against its already-verified credential payload: signature, shape, and that it
    was made for this use, this device (to), the challenge this side sent (peer_chal) and this
    channel, just now. Returns {header, payload}; raises VerificationError.
    """
    now = int(time.time()) if now is None else now
    decoded = verify_device_jws(jws, typ=PEER_TYP, credential=credential, what="Peer proof", invalid="invalid_peer_proof", max_length=PEER_MAX_LENGTH)
    payload = decoded["payload"]
    problem = _claims_problem(payload) or (None if payload["use"] == use else f'this proof is for "{payload["use"]}", not "{use}"')
    if problem:
        raise VerificationError("invalid_peer_proof", problem)
    if payload["to"] != to:
        raise VerificationError("wrong_addressee", f"Peer proof is for {payload['to']}")
    if payload["peer_chal"] != peer_chal:
        raise VerificationError("wrong_challenge", "Peer proof answers another challenge")
    if payload.get("cb") != cb or payload.get("htu") != htu:
        raise VerificationError("wrong_channel", "Peer proof was made for another channel or URL")
    if payload["iat"] > now + CLOCK_SKEW or payload["iat"] < now - PROOF_MAX_AGE - CLOCK_SKEW:
        raise VerificationError("stale_proof", "Peer proof iat is outside the allowed window")
    return decoded


def _check_expectation(names, action) -> None:
    if names is None and action is None:
        raise ValueError("say who the peer may be (names) or what it must be allowed to do (action)")
    if names is not None and (not names or not all(_is_device(n) or role_id_of(n) for n in names)):
        raise ValueError("names must list device:<dk_...> and role:<role_...> names")
    if action is not None and (not action or "*" in action):
        raise ValueError("action must be one action")


def _refusal(error: VerificationError) -> dict:
    return {"allow": False, "status": 503 if error.code.endswith("_unavailable") else 401, "code": error.code, "message": error.message, "reasons": []}


def _judge(verifier, payload: dict, names, action, resource) -> dict:
    """Is the verified peer who we expect, and may it do what we need? Like decide, with ``from``."""
    name = device_name(payload)
    found = {"from": name[7:], "account": payload.get("acct"), "credential": payload}
    if names is not None and name not in names:
        roles = [verifier.read_role(rid, payload) for rid in map(role_id_of, names) if rid]
        if not any(role and name[7:] in role["members"] for role in roles):
            if None in roles:
                raise VerificationError("role_unavailable", "A role the peer might hold could not be read")
            raise VerificationError("wrong_peer", f"The peer is {name[7:]}, which is none of the expected names")
    if action is None:
        return {"allow": True, "status": 200, "code": "ok", "reasons": [], **found}
    return {**verifier.decide(payload, action, resource=resource, resolved=verifier.resolve_net(payload.get("grants"), payload)), **found}


class Peer:
    """
    One side of one handshake (make a new one each time):

      A: hello()         -> send it to B
      B: answer(hello)   -> send it to A
      A: finish(answer)  -> {allow, code, from, ..., finish}: if allow, A knows B; send finish to B
      B: accept(finish)  -> {allow, code, from, ...}: if allow, B knows A

    verifier is create_verifier for the site the peer's credential is for; credential the compact JWS
    of this device. Say what the peer must be: names (device:... and role:... names), action and
    resource. binding is the same string on both sides of one channel, such as a TLS exporter.
    """

    def __init__(self, *, verifier, private_key, credential: str, names=None, action: Optional[str] = None,
                 resource: Optional[str] = None, binding: Optional[str] = None, now: Optional[Callable[[], int]] = None):
        _check_expectation(names, action)
        self._verifier, self._key, self._credential, self._binding = verifier, private_key, credential, binding
        self._expect = (names, action, resource)
        self._payload = decode_jws(credential)["payload"]
        self._me = device_name(self._payload)
        self._now = now or (lambda: int(time.time()))
        self._chal = base64.urlsafe_b64encode(secrets.token_bytes(32)).rstrip(b"=").decode()
        self._state, self._peer = "new", None

    def _step(self, before: str, after: str) -> None:
        if self._state != before:
            raise RuntimeError(f"This side of the handshake is {self._state}; make a new Peer for each handshake")
        self._state = after

    def _prove(self, use: str, to: str, peer_chal: str, chal: Optional[str] = None) -> dict:
        proof = create_peer_proof(private_key=self._key, credential=self._payload, use=use, to=to, peer_chal=peer_chal, chal=chal, cb=self._binding, now=self._now())
        return {"credential": self._credential, "proof": proof}

    def _check(self, sent, use: str):
        credential, proof = get(sent, "credential"), get(sent, "proof")
        if not isinstance(credential, str) or not isinstance(proof, str):
            raise VerificationError("invalid_peer_proof", f"Expected the peer's {use}: {{ credential, proof }}")
        payload = self._verifier.verify(credential)["payload"]
        name = device_name(payload)
        if name == self._me:
            raise VerificationError("own_device", "The peer is this same device")
        if self._peer is not None and name != self._peer:
            raise VerificationError("wrong_peer", "The device that finished the handshake is not the one that started it")
        checked = verify_peer_proof(proof, credential=payload, use=use, to=self._me, peer_chal=self._chal, cb=self._binding, now=self._now())
        return payload, name, checked["payload"]

    def hello(self) -> dict:
        self._step("new", "waiting for an answer")
        return {"from": self._me, "chal": self._chal}

    def answer(self, hello) -> dict:
        """Raises VerificationError for a hello that is malformed or from this same device."""
        self._step("new", "waiting for the finish")
        name, chal = get(hello, "from"), get(hello, "chal")
        if not _is_device(name) or not _is_challenge(chal):
            raise VerificationError("invalid_peer_proof", 'Expected a hello: { from: "device:dk_...", chal }')
        if name == self._me:
            raise VerificationError("own_device", "The peer is this same device")
        self._peer = name
        return self._prove("answer", name, chal, self._chal)

    def finish(self, answer) -> dict:
        self._step("waiting for an answer", "finished")
        try:
            payload, name, proof = self._check(answer, "answer")
            result = _judge(self._verifier, payload, *self._expect)
        except VerificationError as error:
            return _refusal(error)
        # Only a peer that is allowed learns who this device is.
        return {**result, "finish": self._prove("finish", name, proof["chal"])} if result["allow"] else result

    def accept(self, finish) -> dict:
        self._step("waiting for the finish", "finished")
        try:
            return _judge(self._verifier, self._check(finish, "finish")[0], *self._expect)
        except VerificationError as error:
            return _refusal(error)


def create_server_proof(*, private_key, credential: str, auth: dict, url: str, now: Optional[int] = None) -> dict:
    """
    The server's half over HTTP: the headers to add to the answer of a request whose DPoP proof was
    verified (auth is what authenticate_request returned), so the client learns which device answered.
    """
    proof = create_peer_proof(private_key=private_key, credential=decode_jws(credential)["payload"], use="server", to=device_name(auth["payload"]),
                              peer_chal=auth["proof"]["jti"], htu=htu(url), now=now)
    return {"DBA-Server-Credential": credential, "DBA-Server-Proof": proof}


def verify_server_proof(headers, *, verifier, credential: str, dpop: str, url: str, names=None, action: Optional[str] = None,
                        resource: Optional[str] = None, now: Optional[int] = None) -> dict:
    """
    The client's check of those headers (a mapping). dpop is the DPoP proof it sent, credential its
    own, url the address it asked. Answers as Peer.finish does. It proves which device took part, not
    that the body is unchanged: TLS does that.
    """
    _check_expectation(names, action)
    found = {str(k).lower(): v for k, v in headers.items()}
    theirs, proof = found.get("dba-server-credential"), found.get("dba-server-proof")
    try:
        if not theirs or not proof:
            raise VerificationError("server_proof_required", "The server did not prove which device it is")
        payload = verifier.verify(theirs)["payload"]
        verify_peer_proof(proof, credential=payload, use="server", to=device_name(decode_jws(credential)["payload"]),
                          peer_chal=decode_jws(dpop)["payload"]["jti"], htu=htu(url), now=now)
        return _judge(verifier, payload, names, action, resource)
    except VerificationError as error:
        return _refusal(error)
