"""Requests as the verifier reads them (headers, location, credential) and the fetch it makes its own with."""

from __future__ import annotations

import urllib.error
import urllib.request
from dataclasses import dataclass, field
from typing import Any, Mapping, Optional

from . import _js
from .jose import parse_json, unb64u_json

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
