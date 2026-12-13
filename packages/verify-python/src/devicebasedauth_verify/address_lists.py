"""
The named-list source of ``net.client.addresses`` (port of packages/verify/src/address-lists.js):
lists are published by the issuer as signed ``dba-addresses+jwt`` documents at the URI the grant
names. A copy is used for at most ``max_age`` seconds; when a fetch fails, the last good copy is
served for up to ``stale_for`` seconds more, then the list is "unavailable" and matches nothing.
A copy with a lower ``ver`` than one already seen is ignored (no rollback to a wider list); a
deleted list (a signed tombstone) and an expired copy match nothing.
"""
from __future__ import annotations

import time
from typing import Callable, Optional

from . import _js
from .jose import decode_jws, verify_jws

ADDRESS_LIST_TYP = "dba-addresses+jwt"
ADDRESS_LIST_DEFAULTS = {"max_age": 60, "stale_for": 600, "failure_backoff": 5, "max_lists": 8, "max_entries": 10_000,
                         "max_bytes": 2 * 1024 * 1024, "clock_skew": 60}


def grant_address_lists(grants) -> list:
    """Every list the grants name in net.client.addresses.lists, once each: [{id, uri}]."""
    seen: dict = {}
    for grant in grants if isinstance(grants, list) else []:
        lists = ((((grant or {}).get("net") or {}).get("client") or {}).get("addresses") or {}).get("lists") if isinstance(grant, dict) else None
        for entry in lists if isinstance(lists, list) else []:
            if isinstance(entry, dict) and isinstance(entry.get("id"), str) and isinstance(entry.get("uri"), str) and entry["id"] not in seen:
                seen[entry["id"]] = {"id": entry["id"], "uri": entry["uri"]}
    return list(seen.values())


def verify_address_list(jwt, *, id: str, uri: str, issuer: str, keys: dict, now: int,
                        clock_skew: int = ADDRESS_LIST_DEFAULTS["clock_skew"]) -> Optional[dict]:
    """Check one fetched list document against the issuer's JWKS; the payload, or None."""
    max_bytes = ADDRESS_LIST_DEFAULTS["max_bytes"]
    try:
        header = decode_jws(jwt, max_bytes)["header"]
    except ValueError:
        return None
    candidates = _js.get(keys, "keys")
    key = next((k for k in candidates if isinstance(k, dict) and _js.strict_eq(k.get("kid"), _js.get(header, "kid"))), None) if isinstance(candidates, list) else None
    if key is None or not _js.strict_eq(_js.get(header, "typ"), ADDRESS_LIST_TYP):
        return None
    try:
        decoded = verify_jws(jwt, key, max_bytes)
    except (ValueError, TypeError):
        return None
    if not decoded:
        return None
    payload = decoded["payload"]
    if not (_js.strict_eq(payload.get("iss"), issuer) and _js.strict_eq(payload.get("sub"), uri) and _js.strict_eq(payload.get("id"), id)):
        return None
    if not _js.is_safe_integer(payload.get("ver")) or not _js.is_safe_integer(payload.get("exp")) or payload["exp"] < now - clock_skew:
        return None
    cidrs = payload.get("cidrs")
    if not isinstance(cidrs, list) or any(not isinstance(c, str) for c in cidrs):
        return None
    return payload


class AddressListResolver:
    """resolve_all(refs) -> {id: {"cidrs", "ver"} | "unavailable"}. ``jwks(force)`` gives the issuer's key set."""

    def __init__(self, *, issuer: str, fetch: Callable, jwks: Callable[[bool], dict], now: Optional[Callable[[], int]] = None, **options):
        self.o = {**ADDRESS_LIST_DEFAULTS, **options}
        self.issuer, self._fetch, self._jwks = issuer, fetch, jwks
        self._now = now or (lambda: int(time.time()))
        self._cache: dict = {}

    def _fetch_list(self, ref: dict, t: int) -> Optional[dict]:
        try:
            response = self._fetch(ref["uri"], headers={"Accept": "application/jwt"})
        except Exception:
            return None
        if not response.ok:
            return None
        text = response.text().strip()
        if len(text) > self.o["max_bytes"]:
            return None
        check = dict(id=ref["id"], uri=ref["uri"], issuer=self.issuer, now=t, clock_skew=self.o["clock_skew"])
        try:
            payload = verify_address_list(text, keys=self._jwks(False), **check)
            # A key the cached JWKS does not hold yet: ask once more with a refreshed set.
            return payload or verify_address_list(text, keys=self._jwks(True), **check)
        except Exception:
            return None

    def _resolve(self, ref: dict) -> Optional[dict]:
        t = self._now()
        cached = self._cache.get(ref["id"])
        same = cached is not None and cached["uri"] == ref["uri"]
        if same and (cached["fresh_until"] > t or cached["failed_until"] > t):
            return cached
        payload = self._fetch_list(ref, t)
        if payload and (not same or payload["ver"] >= cached["ver"]):
            entry = {"uri": ref["uri"], "ver": payload["ver"], "list": None if _js.truthy(payload.get("deleted")) else {"cidrs": payload["cidrs"], "ver": payload["ver"]},
                     "exp": payload["exp"], "fresh_until": t + self.o["max_age"], "good_until": t + self.o["max_age"] + self.o["stale_for"], "failed_until": 0}
            if ref["id"] not in self._cache and len(self._cache) >= self.o["max_entries"]:
                self._cache.pop(next(iter(self._cache)))
            self._cache[ref["id"]] = entry
            return entry
        # A failed fetch or a rolled-back copy: keep serving what we had (until it goes stale).
        if same:
            cached["failed_until"] = t + self.o["failure_backoff"]
            if payload:
                cached["fresh_until"] = t + self.o["max_age"]
            return cached
        return None

    def resolve_all(self, refs) -> dict:
        t = self._now()
        unique = list({r["id"]: r for r in refs or []}.values())[: self.o["max_lists"]]
        out = {}
        for ref in unique:
            entry = self._resolve(ref)
            usable = entry is not None and entry["list"] is not None and entry["good_until"] > t and entry["exp"] >= t - self.o["clock_skew"]
            out[ref["id"]] = entry["list"] if usable else "unavailable"
        return out


def create_address_list_resolver(**options) -> AddressListResolver:
    return AddressListResolver(**options)
