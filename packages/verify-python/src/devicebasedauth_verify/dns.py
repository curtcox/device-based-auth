"""
The DNS source of ``net.client.addresses`` (port of packages/verify/src/dns.js): host names
resolved over DNS-over-HTTPS (the JSON API of resolvers such as 1.1.1.1), cached for the answer's
TTL bounded to 30–300 s. An answer counts as DNSSEC-validated only when the resolver set the AD
bit on both the A and the AAAA answer. A name that cannot be resolved is "unresolved" and matches
nothing: DNS never allows by failing.
"""
from __future__ import annotations

import time
import urllib.parse
from typing import Callable, Optional

DNS_DEFAULTS = {"endpoint": "https://cloudflare-dns.com/dns-query", "min_ttl": 30, "max_ttl": 300, "failure_ttl": 5,
                "max_names": 16, "max_entries": 10_000}
_TYPES = {"A": 1, "AAAA": 28}


class DohResolver:
    """resolve(name) -> {"addrs", "dnssec"} | "unresolved"; resolve_all(names) -> {name: answer}."""

    def __init__(self, *, fetch: Callable, now: Optional[Callable[[], int]] = None, **options):
        self.o = {**DNS_DEFAULTS, **options}
        self._fetch = fetch
        self._now = now or (lambda: int(time.time()))
        self._cache: dict = {}

    def _query(self, name: str, kind: str) -> dict:
        url = f"{self.o['endpoint']}?name={urllib.parse.quote(name, safe='')}&type={kind}"
        response = self._fetch(url, headers={"Accept": "application/dns-json"})
        if not response.ok:
            raise ValueError(f"DoH {response.status}")
        body = response.json()
        # NOERROR (0) or NXDOMAIN (3, the name has no addresses); anything else is a failure.
        if not isinstance(body, dict) or body.get("Status") not in (0, 3):
            raise ValueError("DoH status")
        answers = body.get("Answer") if isinstance(body.get("Answer"), list) else []
        records = [r for r in answers if isinstance(r, dict) and r.get("type") == _TYPES[kind] and isinstance(r.get("data"), str)]
        ttls = [r["TTL"] if isinstance(r.get("TTL"), (int, float)) and not isinstance(r.get("TTL"), bool) else self.o["min_ttl"] for r in records]
        return {"addrs": [r["data"] for r in records], "dnssec": body.get("AD") is True, "ttl": min(ttls) if ttls else self.o["min_ttl"]}

    def resolve(self, name: str):
        t = self._now()
        cached = self._cache.get(name)
        if cached and cached["until"] > t:
            return cached["answer"]
        try:
            a, aaaa = self._query(name, "A"), self._query(name, "AAAA")
            answer = {"addrs": a["addrs"] + aaaa["addrs"], "dnssec": a["dnssec"] and aaaa["dnssec"]}
            ttl = min(self.o["max_ttl"], max(self.o["min_ttl"], min(a["ttl"], aaaa["ttl"])))
        except Exception:
            answer, ttl = "unresolved", self.o["failure_ttl"]
        if len(self._cache) >= self.o["max_entries"]:
            self._cache.pop(next(iter(self._cache)))
        self._cache[name] = {"answer": answer, "until": t + ttl}
        return answer

    def resolve_all(self, names) -> dict:
        """Resolve up to max_names distinct names; any beyond that are left out (unresolved)."""
        unique = list(dict.fromkeys(names))[: self.o["max_names"]]
        return {name: self.resolve(name) for name in unique}


def create_doh_resolver(**options) -> DohResolver:
    return DohResolver(**options)


def grant_dns_names(grants) -> list:
    """Every host name the credential's grants name in net.client.addresses.dns."""
    names = []
    for grant in grants if isinstance(grants, list) else []:
        listed = ((((((grant or {}).get("net") or {}).get("client") or {}).get("addresses") or {}).get("dns") or {}).get("names")) if isinstance(grant, dict) else None
        if isinstance(listed, list):
            names.extend(n for n in listed if isinstance(n, str))
    return names
