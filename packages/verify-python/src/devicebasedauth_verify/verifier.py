"""
A caching verifier for relying parties (port of packages/verify/src/verifier.js).

Credentials are verified offline with the issuer's JWKS and status lists, both CDN-served and
cached here, so a request costs no round trip to devicebasedauth.org in the common case. When the
issuer cannot be reached and nothing usable is cached, verification fails closed (503), as
spec/credential.md §5 requires.

Requests are framework-neutral: anything with ``method``, ``url`` and ``headers`` (attributes or
dict keys) works, and ``Request`` is provided for convenience. Fetching is injectable: pass
``fetch(url, method=..., headers=..., body=...) -> FetchResponse``; the default uses urllib.
"""
from __future__ import annotations

import json
import math
import time
import urllib.error
import urllib.request
from dataclasses import dataclass, field
from typing import Any, Callable, Mapping, Optional

from . import _js
from .credential import (CLOCK_SKEW, DEFAULT_ISSUER, STATUS_LIST_TYP, ReplayCache, VerificationError,
                         verify_confirmation, verify_credential, verify_proof)
from .grants import evaluate_grants
from .jose import decode_jws, parse_json, unb64u_json, verify_jws
from .message import MessageVerifier
from .statement import STATEMENT_MAX_AGE, verify_statement
from .status_list import decode_status_list, get_bit
from .address_lists import AddressListResolver, grant_address_lists
from .roles import ROLE_ID, RoleResolver, grant_roles, role_uri
from .named_lists import AreaListResolver, HoursListResolver, grant_named_lists
from .dns import DohResolver, grant_dns_names
from .rtt import RttChallenger, rtt_challenge_needed

USER_AGENT = "devicebasedauth-verify-python/0.1.0"
MAX_RESPONSE_BYTES = 32 * 1024 * 1024


@dataclass
class Request:
    """A framework-neutral request. ``cf`` is Cloudflare's request.cf, when there is one."""

    method: str
    url: str
    headers: Mapping[str, str] = field(default_factory=dict)
    cf: Optional[dict] = None


@dataclass
class FetchResponse:
    """What an injected fetch returns: an HTTP status and the raw body."""

    status: Any
    body: bytes = b""

    @property
    def ok(self) -> bool:
        return isinstance(self.status, int) and 200 <= self.status < 300

    def text(self) -> str:
        return self.body.decode("utf-8-sig", "replace") if isinstance(self.body, (bytes, bytearray)) else str(self.body)

    def json(self):
        return parse_json(self.body)


def default_fetch(url: str, method: str = "GET", headers: Optional[dict] = None, body: Optional[bytes] = None,
                  timeout: float = 10) -> FetchResponse:
    """GET/POST with urllib. HTTP errors become responses (not exceptions), as with fetch()."""
    request = urllib.request.Request(url, data=body, method=method, headers={"User-Agent": USER_AGENT, **(headers or {})})
    try:
        with urllib.request.urlopen(request, timeout=timeout) as response:
            return FetchResponse(response.status, response.read(MAX_RESPONSE_BYTES))
    except urllib.error.HTTPError as error:
        return FetchResponse(error.code, error.read(MAX_RESPONSE_BYTES))


def _field(request, name, default=None):
    if isinstance(request, Mapping):
        return request.get(name, default)
    return getattr(request, name, default)


def header(request, name: str) -> Optional[str]:
    """Case-insensitive header lookup over a dict, a list of pairs or a framework headers object."""
    headers = _field(request, "headers") or {}
    items = headers.items() if hasattr(headers, "items") else headers
    lowered = name.lower()
    for key, value in items:
        if key.lower() == lowered:
            return value
    return None


def network_location(request, trust_proxy_headers: bool = False) -> Optional[dict]:
    """
    Read Cloudflare's request.cf (when present) and CF-Connecting-IP into a network location. The
    header gives the client's address only where Cloudflare set it: when the request carries
    ``cf`` (Python Workers) or the caller trusts the proxy in front (``trust_proxy_headers``).
    Elsewhere a client could send it itself and pass an address rule, so it is ignored.
    """
    raw_cf = _field(request, "cf")
    on_cloudflare = isinstance(raw_cf, dict)
    cf = raw_cf if on_cloudflare else {}
    ip = (header(request, "CF-Connecting-IP") or None) if (on_cloudflare or trust_proxy_headers is True) else None
    country, region_code = cf.get("country"), cf.get("regionCode")
    lat = _js.to_number(cf["latitude"]) if cf.get("latitude", _js.MISSING) is not _js.MISSING else None
    lon = _js.to_number(cf["longitude"]) if cf.get("longitude", _js.MISSING) is not _js.MISSING else None
    if not _js.truthy(country) and not ip and lat is None:
        return None
    location = {"country": country, "region": f"{country}-{region_code}" if _js.truthy(country) and _js.truthy(region_code) else None,
                "lat": lat, "lon": lon, "ip": ip}
    return {k: v for k, v in location.items() if v is not None}


def credential_from_request(request) -> Optional[dict]:
    """
    Pull the credential and proof out of request headers: {kind: 'device'|'access'|'connector', credential,
    proof}. Returns None for requests without a DBA credential, including other bearer tokens,
    which belong to the site's own auth.
    """
    auth = (header(request, "Authorization") or "").strip()
    space = auth.find(" ")
    scheme = auth[:space].lower() if space > 0 else ""
    value = auth[space + 1:].strip() if space > 0 else ""
    # HTTP authentication schemes are case-insensitive (RFC 9110 §11.1).
    if scheme == "dba":
        return {"kind": "device", "credential": value, "proof": header(request, "DPoP") or None}
    if scheme == "bearer":
        try:
            parts = value.split(".")
            typ = _js.get(unb64u_json(parts[0]), "typ")
            if _js.strict_eq(typ, "dba-access+jwt"):
                return {"kind": "access", "credential": value}
            # at+jwt is a common type; only DBA's connector tokens (svc "connector") are claimed.
            if _js.strict_eq(typ, "at+jwt") and _js.strict_eq(_js.get(unb64u_json(parts[1]), "svc"), "connector"):
                return {"kind": "connector", "credential": value}
        except Exception:
            pass  # not ours
    return None


def _union_bits(a: bytes, b: bytes) -> bytes:
    """Bitwise OR of two status lists (the longer length)."""
    longer, shorter = (a, b) if len(a) >= len(b) else (b, a)
    out = bytearray(longer)
    for i, byte in enumerate(shorter):
        out[i] |= byte
    return bytes(out)


def _kid_of(jws: str):
    try:
        return _js.get(unb64u_json(jws.split(".")[0]), "kid")
    except Exception:
        return _js.MISSING


def is_workload(payload) -> bool:
    """Whether a verified credential is a workload's (spec/credential.md §6c): a `wl` claim, or
    device kind `workload`."""
    if not isinstance(payload, dict):
        return False
    device = payload.get("device")
    return isinstance(payload.get("wl"), dict) or (isinstance(device, dict) and device.get("kind") == "workload")


class Verifier(MessageVerifier):
    """
    Verify devicebasedauth.org credentials for one audience (your site's audience name).

    jwks_ttl / status_ttl bound how long keys and revocation lists are trusted (a status list's
    own ``ttl`` claim can shorten it further); failure_backoff stops a dead issuer being fetched
    on every request; jwks_cooldown spaces out the JWKS refetches an unknown kid forces (anyone can
    send a made-up kid); replay=False disables the proof replay cache (not recommended).
    online_api_key enables verify_online (POST {issuer}/api/v1/authorize, metered).
    """

    def __init__(self, audience: str, *, issuer: str = DEFAULT_ISSUER, fetch: Optional[Callable[..., FetchResponse]] = None,
                 now: Optional[Callable[[], int]] = None, jwks_ttl: int = 3600, status_ttl: int = 300, replay=None,
                 failure_backoff: int = 30, jwks_cooldown: int = 30, accept_access_tokens: bool = True,
                 accept_connector_tokens: bool = False, refuse_workloads: bool = False,
                 online_api_key: Optional[str] = None, catalog: Optional[list] = None,
                 trust_proxy_headers: bool = False, address_lists=True, dns=None, rtt: Optional[dict] = None,
                 area_lists=True, hours_lists=True, roles=True, accounts: Optional[list] = None,
                 names: Optional[list] = None, message_replay=None):
        if not audience:
            raise ValueError("Verifier needs an audience")
        self.audience = audience
        self.issuer = issuer
        # Looked up at call time so default_fetch can be replaced (tests do).
        self._fetch = fetch or (lambda url, **kw: default_fetch(url, **kw))
        self._clock = now or (lambda: int(time.time()))
        self.jwks_ttl, self.status_ttl, self.failure_backoff = jwks_ttl, status_ttl, failure_backoff
        self.jwks_cooldown = jwks_cooldown
        self.replay = None if replay is False else (replay or ReplayCache())
        self._set_up_messages(names, message_replay)
        self.accept_access_tokens = accept_access_tokens
        # Connector tokens (spec/credential.md §6d) are bearer tokens DBA gives an MCP client the
        # owner connected to this site; refused unless the site asks for them.
        self.accept_connector_tokens = accept_connector_tokens
        # Workload credentials (spec/credential.md §6c, a `wl` claim) are refused with 403
        # workload_not_accepted when the site reserves its actions for people.
        self.refuse_workloads = refuse_workloads
        # The only issuing accounts (acct) to accept, or None for any (spec/grantors.md);
        # others are refused with 403 grantor_not_accepted.
        if accounts is not None and not (isinstance(accounts, (list, tuple)) and accounts and all(isinstance(a, str) and a for a in accounts)):
            raise ValueError("accounts must be a non-empty list of account ids")
        self.accounts = list(accounts) if accounts is not None else None
        self.online_api_key = online_api_key
        # True when every request arrives through Cloudflare (or a proxy that sets CF-Connecting-IP
        # and strips a client's own): only then does the header name the client off Workers.
        self.trust_proxy_headers = trust_proxy_headers is True
        # Your action catalog's gate policies ([{action, gates: {require, kinds, fail_open}}],
        # spec/evaluation.md §3.8): gated actions become online only. Without it, an audience's
        # policy is enforced online only.
        self.catalog = {e["action"]: e for e in (catalog or []) if isinstance(e, dict) and isinstance(e.get("action"), str)}
        # Network constraints (done/network_constraints.md): named address lists are fetched (signed
        # by the issuer) unless address_lists=False; DNS names are resolved over DoH only with
        # dns=True (Cloudflare's 1.1.1.1), dns={...} options, or a resolver with resolve_all(names);
        # rtt={"secret": 32+ bytes} times devices for net.client.latency with DPoP nonces.
        fetcher = lambda url, **kw: self._get(url, **kw)  # noqa: E731
        # Named area and hours lists (where.lists, when.lists; spec/lists.md §2) work the same way.
        def list_resolver(option, cls):
            if option is False or option is None:
                return None
            if hasattr(option, "resolve_all"):
                return option
            return cls(issuer=issuer, fetch=fetcher, jwks=lambda force: self.jwks(force), now=lambda: self._clock(),
                       **(option if isinstance(option, dict) else {}))
        self.address_lists = list_resolver(address_lists, AddressListResolver)
        self.area_lists = list_resolver(area_lists, AreaListResolver)
        self.hours_lists = list_resolver(hours_lists, HoursListResolver)
        self.roles = list_resolver(roles, RoleResolver)
        if not dns:
            self.dns = None
        elif hasattr(dns, "resolve_all"):
            self.dns = dns
        else:
            self.dns = DohResolver(fetch=fetcher, now=lambda: self._clock(), **(dns if isinstance(dns, dict) else {}))
        self.rtt = RttChallenger(rtt["secret"], rtt.get("now")) if isinstance(rtt, dict) else None
        self._rtt_reuse: dict = {}
        self._jwks_cache: Optional[dict] = None
        self._jwks_failure: Optional[dict] = None
        self._status_cache: dict = {}
        self._status_failures: dict = {}

    def _get(self, url: str, **kw) -> FetchResponse:
        try:
            return self._fetch(url, **kw)
        except Exception as error:  # network errors are failures, never exceptions to the caller
            return FetchResponse(str(error))

    def jwks(self, force: bool = False) -> dict:
        """The issuer's JWKS, cached for jwks_ttl. A stale copy beats none while the issuer is down."""
        now = self._clock()
        cache = self._jwks_cache
        # A forced refetch (unknown kid) happens at most once per jwks_cooldown.
        if cache and (cache["fetched"] + self.jwks_cooldown > now if force else cache["expires"] > now):
            return cache["value"]
        # While the issuer is unreachable, fail fast instead of fetching on every request.
        if self._jwks_failure and self._jwks_failure["until"] > now:
            if self._jwks_cache:
                return self._jwks_cache["value"]
            raise VerificationError("jwks_unavailable", self._jwks_failure["message"])
        response = self._get(f"{self.issuer}/.well-known/jwks.json")
        if not response.ok:
            self._jwks_failure = {"until": now + self.failure_backoff, "message": f"JWKS fetch failed ({response.status})"}
            if self._jwks_cache:
                return self._jwks_cache["value"]
            raise VerificationError("jwks_unavailable", self._jwks_failure["message"])
        self._jwks_failure = None
        self._jwks_cache = {"value": response.json(), "expires": now + self.jwks_ttl, "fetched": now}
        return self._jwks_cache["value"]

    def _status_bytes(self, uri: str) -> bytes:
        now = self._clock()
        cached = self._status_cache.get(uri)
        if cached and cached["expires"] > now:
            return cached["bytes"]
        failed = self._status_failures.get(uri)
        if failed and failed["until"] > now:
            raise VerificationError("status_unavailable", failed["message"])
        response = self._get(uri, headers={"Accept": "application/statuslist+jwt"})
        if not response.ok:
            message = f"Status list fetch failed ({response.status})"
            self._status_failures[uri] = {"until": now + self.failure_backoff, "message": message}
            raise VerificationError("status_unavailable", message)
        self._status_failures.pop(uri, None)
        jws = response.text().strip()
        keys = _js.get(self.jwks(), "keys")
        kid = _kid_of(jws)
        key = next((k for k in keys if _js.strict_eq(_js.get(k, "kid"), kid)), None) if isinstance(keys, list) else None
        try:
            decoded = verify_jws(jws, key) if key is not None else None
        except (ValueError, TypeError):
            decoded = None
        # The list must be the issuer's list for exactly this uri, or it could revoke nothing.
        if (not decoded or not _js.strict_eq(_js.get(decoded["header"], "typ"), STATUS_LIST_TYP)
                or not _js.strict_eq(decoded["payload"].get("sub"), uri) or not _js.strict_eq(decoded["payload"].get("iss"), self.issuer)):
            raise VerificationError("status_unavailable", "Status list did not verify")
        exp = decoded["payload"].get("exp")
        if not _js.is_safe_integer(exp):
            raise VerificationError("status_unavailable", "Status list has no expiry")
        if exp < now - CLOCK_SKEW:
            raise VerificationError("status_unavailable", "Status list has expired")
        try:
            data = decode_status_list(decoded["payload"].get("status_list"))
        except (ValueError, TypeError):
            raise VerificationError("status_unavailable", "Status list could not be decoded") from None
        # The issuer never clears a bit (indexes are not reused), so every bit seen set stays set:
        # an older copy from a stale cache cannot bring a revoked credential back (spec/credential.md §7).
        if cached:
            data = _union_bits(data, cached["bytes"])
        ttl_claim = decoded["payload"].get("ttl")
        ttl = min(self.status_ttl, ttl_claim if _js.is_safe_integer(ttl_claim) else self.status_ttl)
        self._status_cache[uri] = {"bytes": data, "expires": now + ttl}
        return data

    def is_revoked(self, payload: dict) -> bool:
        """Is the credential revoked? Raises status_unavailable when that cannot be known."""
        status = payload["status"]["status_list"]
        return get_bit(self._status_bytes(status["uri"]), status["idx"]) == 1

    def verify(self, credential: str, typ: str = "device") -> dict:
        """Verify signature, claims and revocation; returns {header, payload}."""
        # Reject malformed input before any network fetch.
        try:
            decode_jws(credential)
        except ValueError:
            raise VerificationError("invalid_format", "Not a compact JWS") from None
        keys = self.jwks()
        try:
            result = verify_credential(credential, jwks=keys, issuer=self.issuer, audience=self.audience, now=self._clock(), typ=typ)
        except VerificationError as error:
            # A new signing key may have been published since the cache was filled.
            if error.code != "unknown_kid":
                raise
            keys = self.jwks(force=True)
            result = verify_credential(credential, jwks=keys, issuer=self.issuer, audience=self.audience, now=self._clock(), typ=typ)
        if self.is_revoked(result["payload"]):
            raise VerificationError("revoked", "Credential has been revoked")
        if self.accounts is not None and result["payload"].get("acct") not in self.accounts:
            raise VerificationError("grantor_not_accepted", f"Credentials for {self.audience} are accepted only from accounts its owner chose")
        return result

    def verify_statement(self, statement: str, credential: str, max_age_seconds: int = STATEMENT_MAX_AGE) -> dict:
        """Verify a device statement (spec/credential.md §10) and its credential, revocation included.
        Returns {credential, statement}, each {header, payload}."""
        verified = self.verify(credential)
        return {"credential": verified, "statement": verify_statement(statement, credential=verified["payload"], audience=self.audience,
                                                                      max_age_seconds=max_age_seconds, now=self._clock())}

    def _confirm(self, jws: str, credential: dict) -> dict:
        """Verify a confirmation (spec/credential.md §9) made for this credential; its claims."""
        def check(force):
            return verify_confirmation(jws, jwks=self.jwks(force), issuer=self.issuer, credential=credential, audience=self.audience)["payload"]
        try:
            try:
                return check(False)
            except VerificationError as error:
                if error.code != "unknown_kid":
                    raise
                return check(True)
        except VerificationError as error:
            raise VerificationError(f"confirmation_{error.code}", error.message) from None

    def authenticate_request(self, request) -> dict:
        """
        Verify a request's credential (and proof) without deciding an action yet. Returns
        {ok: True, kind, payload, proof, credential} or {ok: False, status, code, message}.
        """
        found = credential_from_request(request)
        if not found:
            return {"ok": False, "status": 401, "code": "credential_required"}
        try:
            if found["kind"] == "access" and self.accept_access_tokens is False:
                return {"ok": False, "status": 401, "code": "access_tokens_not_accepted"}
            if found["kind"] == "connector" and self.accept_connector_tokens is not True:
                return {"ok": False, "status": 401, "code": "connector_tokens_not_accepted"}
            payload = self.verify(found["credential"], typ=found["kind"])["payload"]
            if self.refuse_workloads is True and is_workload(payload):
                return {"ok": False, "status": 403, "code": "workload_not_accepted"}
            proof = None
            if found["kind"] == "device":
                if not found["proof"]:
                    return {"ok": False, "status": 401, "code": "proof_required"}
                proof = verify_proof(found["proof"], method=_field(request, "method"), url=_field(request, "url"),
                                     credential=found["credential"], jkt=payload["cnf"]["jkt"], now=self._clock(), replay=self.replay)
            # A confirmation presented as this credential's that does not verify is refused, not ignored.
            confirmation = None
            presented = (header(request, "DBA-Confirmation") or "").strip()
            if presented and found["kind"] == "device":
                confirmation = self._confirm(presented, payload)
            return {"ok": True, "kind": found["kind"], "payload": payload, "proof": proof, "credential": found["credential"], "confirmation": confirmation}
        except VerificationError as error:
            return {"ok": False, "status": error.status, "code": error.code, "message": error.message}

    def verify_request(self, request, action: str, resource: Optional[str] = None, location: Optional[dict] = None) -> dict:
        """
        Verify a request end to end and decide one action. Returns {allow, status, code, reasons,
        grant_index, grant, caveats, online_required, credential, device, account, credential_id}.
        status is what to answer with: 200, 401, 403 or 503.
        """
        auth = self.authenticate_request(request)
        if not auth["ok"]:
            return {"allow": False, "status": auth["status"], "code": auth["code"], "message": auth.get("message"), "reasons": []}
        resolved = self.resolve_net(auth["payload"].get("grants"), auth["payload"])
        if self.rtt is None or auth["kind"] != "device":
            return self.decide(auth["payload"], action, resource=resource, location=location, request=request, proof=auth["proof"],
                               confirmation=auth.get("confirmation"), resolved=resolved)
        return self._decide_timed(auth, action, resource, location, request, resolved)

    def read_role(self, rid: str, credential: dict) -> Optional[dict]:
        """The devices holding a role (spec/roles.md): {"max_members", "members", "ver"}, or None when
        it cannot be read. ``credential`` is any verified credential payload from this issuer."""
        uri = role_uri(credential, rid) if self.roles and ROLE_ID.fullmatch(rid) else None
        copy = self.roles.resolve_all([{"id": rid, "uri": uri}])[rid] if uri else None
        return copy if isinstance(copy, dict) else None

    def resolve_net(self, grants, payload=None) -> dict:
        """The named lists, roles and DNS answers the grants need: {address_lists?, area_lists?, hours_lists?,
        roles?, dns?}. Roles are found beside the status list of ``payload``, the verified credential."""
        out = {}
        lists = grant_address_lists(grants) if self.address_lists else []
        if lists:
            out["address_lists"] = self.address_lists.resolve_all(lists)
        for key, resolver, kind in (("area_lists", self.area_lists, "area"), ("hours_lists", self.hours_lists, "hours")):
            refs = grant_named_lists(grants, kind) if resolver else []
            if refs:
                out[key] = resolver.resolve_all(refs)
        held = grant_roles(payload) if self.roles else []
        if held:
            out["roles"] = self.roles.resolve_all(held)
        names = grant_dns_names(grants) if self.dns else []
        if names:
            out["dns"] = self.dns.resolve_all(names)
        return out

    def _decide_timed(self, auth, action, resource, location, request, resolved) -> dict:
        """decide, with the device's round trip measured by a timed DPoP nonce (net.client.latency)."""
        location = dict(location or {})
        network = location.get("network")
        if network is None:
            network = network_location(request, self.trust_proxy_headers) or {}
        payload = auth["payload"]
        jkt, peer = payload["cnf"]["jkt"], network.get("ip")
        reuse_key, now = f"{jkt} {peer or ''}", self._clock()
        remembered = self._rtt_reuse.get(reuse_key)
        if remembered and remembered["until"] <= now:
            self._rtt_reuse.pop(reuse_key, None)
            remembered = None
        measured = self.rtt.check((auth.get("proof") or {}).get("nonce"), jkt, peer)
        if measured is None and remembered:
            measured = {"rtt_ms": remembered["rtt_ms"], "samples": math.inf}
        if measured is not None and "rtt_ms" not in network:
            location["network"] = {**network, "rtt_ms": measured["rtt_ms"]}
        result = self.decide(payload, action, resource=resource, location=location, request=request, proof=auth["proof"],
                             confirmation=auth.get("confirmation"), resolved=resolved)
        finite = measured is not None and math.isfinite(measured["samples"])
        if result["allow"]:
            latency = (((result.get("grant") or {}).get("net") or {}).get("client") or {}).get("latency") or {}
            reuse = latency.get("reuse_s") or 0
            if finite and reuse > 0:
                if len(self._rtt_reuse) >= 10_000:
                    self._rtt_reuse.pop(next(iter(self._rtt_reuse)))
                self._rtt_reuse[reuse_key] = {"rtt_ms": measured["rtt_ms"], "until": now + reuse}
            return result
        needed = rtt_challenge_needed(payload["grants"], result["reasons"], measured if finite else None)
        if not needed:
            return result
        nonce = self.rtt.issue(jkt, peer, samples=measured["samples"] if finite else 0, best_ms=measured["rtt_ms"] if measured else None)
        return {**result, "status": 401, "code": "use_dpop_nonce", "dpop_nonce": nonce, "rtt": needed,
                "headers": {"WWW-Authenticate": 'DPoP error="use_dpop_nonce", algs="ES256"', "DPoP-Nonce": nonce}}

    def allowed_actions(self, payload: dict, actions: list, *, request=None, proof=None, location=None) -> list:
        """Which of these actions does a verified credential allow right now (offline checks only)?"""
        return [a for a in actions if self.decide(payload, a, location=location, request=request, proof=proof)["allow"]]

    def decide(self, payload: dict, action: str, *, resource: Optional[str] = None, location: Optional[dict] = None,
               request=None, proof: Optional[dict] = None, confirmation: Optional[dict] = None, resolved: Optional[dict] = None) -> dict:
        """
        Evaluate grants for an already-verified payload (and its verified confirmation's claims, if
        any), with the verifier's clock (never the device's). ``resolved`` carries what the net
        rules looked up: {address_lists, dns, route, route_error} (resolve_net gives the first two).
        """
        location = location or {}
        network = location.get("network")
        if network is None and request is not None:
            network = network_location(request, self.trust_proxy_headers)
        device = location.get("device")
        if device is None and proof:
            device = proof.get("loc")
        context = {"now": self._clock(), "action": action, "location": {k: v for k, v in (("network", network), ("device", device)) if v is not None},
                   "online": False}
        if resource is not None:
            context["resource"] = resource
        attestation = payload.get("device", {}).get("attestation") if isinstance(payload.get("device"), dict) else None
        if attestation is not None:
            context["attestation"] = attestation
        if action in self.catalog:
            context["policy"] = self.catalog[action]
        if confirmation is not None:
            context["confirmation"] = confirmation
        for key in ("address_lists", "area_lists", "hours_lists", "roles", "dns", "route", "route_error"):
            if resolved and key in resolved:
                context[key] = resolved[key]
        result = evaluate_grants(payload["grants"], context)
        return {
            "allow": result["allow"], "status": 200 if result["allow"] else 403,
            "code": "ok" if result["allow"] else "online_required" if result["online_required"] else "forbidden",
            "reasons": result["reasons"], "grant_index": result["grant_index"], "grant": result.get("grant"),
            "caveats": result.get("caveats", {}), "online_required": result["online_required"],
            "credential": payload, "device": payload.get("sub"), "account": payload.get("acct"), "credential_id": payload.get("cid"),
        }

    def verify_online(self, request, action: str, resource: Optional[str] = None, location: Optional[dict] = None,
                      body_sha256: Optional[str] = None) -> dict:
        """
        Ask devicebasedauth.org (metered; billed to your audience account). Needed for grants with
        usage limits, step-up or require.online, and for instant revocation. ``body_sha256``
        (base64url SHA-256 of the body) binds a gate request to this exact request; webhook gates
        are told it.
        """
        if not self.online_api_key:
            raise ValueError("verify_online needs online_api_key")
        found = credential_from_request(request)
        if not found:
            return {"allow": False, "status": 401, "code": "credential_required", "reasons": []}
        network = (location or {}).get("network") or network_location(request, self.trust_proxy_headers)
        body = {"credential": found["credential"], "proof": found.get("proof"),
                "request": {"method": _field(request, "method"), "url": _field(request, "url"),
                            **({"body_sha256": body_sha256} if body_sha256 else {})},
                "audience": self.audience, "action": action, "resource": resource,
                "context": {"network": network} if network is not None else {}}
        return self._ask_issuer(body)

    def _ask_issuer(self, body: dict) -> dict:
        if not self.online_api_key:
            raise ValueError("Online checks need online_api_key")
        body = {k: v for k, v in body.items() if v is not None}  # JSON.stringify drops undefined
        response = self._fetch(f"{self.issuer}/api/v1/authorize", method="POST",
                               headers={"Authorization": f"ApiKey {self.online_api_key}", "Content-Type": "application/json"},
                               body=json.dumps(body).encode("utf-8"))
        data = response.json()
        if not response.ok:
            # A 402 means *our* account is out of credit, not that the client did wrong.
            return {"allow": False, "status": 503 if response.status == 402 else response.status,
                    "code": data.get("code") if isinstance(data, dict) else None,
                    "message": data.get("error") if isinstance(data, dict) else None,
                    "reasons": []}
        return {**data, "status": 200 if data.get("allow") else 403}


def create_verifier(audience: str, **options) -> Verifier:
    """Create a Verifier (the JS createVerifier); see Verifier for the options."""
    return Verifier(audience, **options)
