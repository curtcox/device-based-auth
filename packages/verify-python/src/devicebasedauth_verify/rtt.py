"""
Round-trip-time challenges for ``net.client.latency`` (port of packages/verify/src/rtt.js).

The verifier answers a request it cannot yet allow with a DPoP nonce that encodes its own clock
reading; the device re-sends at once with a proof carrying that nonce, and the verifier
subtracts. No storage: the nonce is HMAC-sealed, bound to the key (``jkt``) and the peer address
it was issued to, and carries the best round trip and the samples taken so far. Nonces are
byte-for-byte those of the JavaScript library, so verifiers in either language sharing a secret
accept each other's.
"""
from __future__ import annotations

import hashlib
import hmac
import math
import time
from typing import Callable, Optional

from .jose import b64u, unb64u

RTT_NONCE_PREFIX = "rtt1."
RTT_NONCE_MAX_AGE_MS = 10_000
_NO_SAMPLE = 0xFFFF


def _digest8(text: str) -> bytes:
    return hashlib.sha256(text.encode("utf-8")).digest()[:8]


class RttChallenger:
    """issue(jkt, peer, samples, best_ms) -> nonce; check(nonce, jkt, peer) -> {rtt_ms, samples, issued_at} | None."""

    def __init__(self, secret, now: Optional[Callable[[], int]] = None, max_age_ms: int = RTT_NONCE_MAX_AGE_MS):
        raw = secret.encode("utf-8") if isinstance(secret, str) else bytes(secret) if isinstance(secret, (bytes, bytearray)) else None
        if raw is None or len(raw) < 32:
            raise ValueError("RttChallenger needs a secret of at least 32 bytes")
        self._key = raw
        self._now = now or (lambda: int(time.time() * 1000))
        self._max_age_ms = max_age_ms

    def _mac(self, body: bytes) -> bytes:
        return hmac.new(self._key, body, hashlib.sha256).digest()[:16]

    @staticmethod
    def _body(t: int, samples: int, best: int, jkt, peer) -> bytes:
        # issued at (6 bytes, ms) ‖ samples taken (1) ‖ best ms so far (2) ‖ jkt hash (8) ‖ peer hash (8)
        return (t.to_bytes(6, "big") + bytes([samples]) + best.to_bytes(2, "big")
                + _digest8(f"jkt:{jkt}") + _digest8(f"peer:{'' if peer is None else peer}"))

    def issue(self, jkt, peer=None, samples: int = 0, best_ms=None) -> str:
        finite = isinstance(best_ms, (int, float)) and not isinstance(best_ms, bool) and math.isfinite(best_ms)
        best = min(max(0, math.ceil(best_ms)), _NO_SAMPLE - 1) if finite else _NO_SAMPLE
        body = self._body(int(self._now()), min(samples, 255), best, jkt, peer)
        return RTT_NONCE_PREFIX + b64u(body + self._mac(body))

    def check(self, nonce, jkt, peer=None) -> Optional[dict]:
        if not isinstance(nonce, str) or not nonce.startswith(RTT_NONCE_PREFIX):
            return None
        try:
            sealed = unb64u(nonce[len(RTT_NONCE_PREFIX):])
        except Exception:
            return None
        if len(sealed) != 41:
            return None
        body = sealed[:25]
        if not hmac.compare_digest(self._mac(body), sealed[25:]):
            return None
        if not hmac.compare_digest(body[9:17], _digest8(f"jkt:{jkt}")) or not hmac.compare_digest(body[17:25], _digest8(f"peer:{'' if peer is None else peer}")):
            return None
        issued = int.from_bytes(body[0:6], "big")
        rtt = int(self._now()) - issued
        if rtt < 0 or rtt > self._max_age_ms:
            return None
        best = int.from_bytes(body[7:9], "big")
        return {"rtt_ms": rtt if best == _NO_SAMPLE else min(best, rtt), "samples": body[6] + 1, "issued_at": issued}


def create_rtt_challenger(secret, now: Optional[Callable[[], int]] = None, max_age_ms: int = RTT_NONCE_MAX_AGE_MS) -> RttChallenger:
    """``now`` is a milliseconds clock."""
    return RttChallenger(secret, now, max_age_ms)


def rtt_challenge_needed(grants, reasons, measured=None) -> Optional[dict]:
    """
    When no grant allows and some grant failed only for rtt_required or rtt_exceeded, the samples
    that grant still allows: {"samples_left": n}, or None when a challenge cannot help.
    """
    left = 0
    for i, found in enumerate(reasons):
        if not found or not all(r in ("rtt_required", "rtt_exceeded") for r in found):
            continue
        grant = grants[i] if i < len(grants) and isinstance(grants[i], dict) else {}
        latency = ((grant.get("net") or {}).get("client") or {}).get("latency") or {}
        want = latency.get("samples", 1) if latency.get("samples") is not None else 1
        left = max(left, want - ((measured or {}).get("samples") or 0))
    return {"samples_left": left} if left > 0 else None
