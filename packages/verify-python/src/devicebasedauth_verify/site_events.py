"""Bounded site-event+jwt envelopes (spec/site-events.md); no implicit HTTP or replay store."""
from __future__ import annotations

import re
import time

from ._js import get, is_safe_integer
from .credential import CLOCK_SKEW, VerificationError
from .jose import decode_jws, verify_jws

SITE_EVENT_TYP = "site-event+jwt"
SITE_EVENT_MAX_AGE = 600
SITE_EVENT_MAX_LENGTH = 4096
SITE_EVENT_TYPES = ("balance.low", "balance.deposited", "transfer.completed", "account.frozen", "account.link_removed", "credential.revoked", "run.finished", "run.failed", "content.published", "content.expiring", "alias.expiring", "endpoint.failed",
                    "anthropic.link_failed", "anthropic.link_limited", "openai.link_failed", "openai.link_limited",
                    "microsoft.link_failed", "microsoft.link_limited", "google.link_failed", "google.link_limited",
                    "github.event", "microsoft.event", "google.event")
_ID = re.compile(r"[A-Za-z0-9_.:-]{1,128}")
_ORIGIN = re.compile(r"(?:https://[a-z0-9](?:[a-z0-9.-]*[a-z0-9])?|http://(?:localhost|127\.0\.0\.1|\[::1\]))(?::[1-9][0-9]{0,4})?")


def _identifier(value):
    return isinstance(value, str) and _ID.fullmatch(value) is not None


def _origin(value):
    if not isinstance(value, str) or len(value) > 255 or _ORIGIN.fullmatch(value) is None:
        return False
    port = re.search(r":(\d+)$", value)
    return not port or int(port[1]) <= 65535


def validate_site_event_payload(payload):
    """Shape only. Signed data remains untrusted application input."""
    if not isinstance(payload, dict):
        return ["payload must be an object"]
    problems = []
    if not _origin(get(payload, "iss")):
        problems.append("iss must be an HTTPS origin (or HTTP loopback)")
    if not _identifier(get(payload, "acct")):
        problems.append("acct must name the DBA account")
    if not _identifier(get(payload, "jti")):
        problems.append("jti must be an event identifier")
    if not is_safe_integer(get(payload, "iat")) or payload["iat"] < 0:
        problems.append("iat must be a NumericDate")
    if get(payload, "type") not in SITE_EVENT_TYPES:
        problems.append("type must be a known site event")
    if not isinstance(get(payload, "data"), dict):
        problems.append("data must be an object")
    return problems


def verify_site_event(jws, *, jwks, issuer, account, now=None):
    """Verify trusted site/account, signature and age. Returns {header, payload}."""
    try:
        if not isinstance(jws, str) or len(jws) > SITE_EVENT_MAX_LENGTH:
            raise ValueError()
        decoded = decode_jws(jws)
    except ValueError:
        raise VerificationError("invalid_format", "Site event is not a bounded compact JWS") from None
    header, payload = decoded["header"], decoded["payload"]
    if get(header, "typ") != SITE_EVENT_TYP:
        raise VerificationError("wrong_type", f"Expected typ {SITE_EVENT_TYP}")
    if "crit" in header or "b64" in header:
        raise VerificationError("invalid_format", "Unsupported JWS extension")
    kid = get(header, "kid")
    candidates = get(jwks, "keys")
    keys = [key for key in candidates if get(key, "kid") == kid] if isinstance(candidates, list) and isinstance(kid, str) and 0 < len(kid) <= 128 else []
    if len(keys) != 1:
        raise VerificationError("unknown_kid", "Expected one trusted key for the event kid")
    try:
        valid = verify_jws(jws, keys[0])
    except Exception:
        valid = False
    if not valid:
        raise VerificationError("invalid_signature", "Site event signature does not verify")
    if not _origin(issuer) or get(payload, "iss") != issuer:
        raise VerificationError("wrong_issuer", "Site event is not from the configured issuer")
    problems = validate_site_event_payload(payload)
    if problems:
        raise VerificationError("invalid_claims", "; ".join(problems))
    if not _identifier(account) or payload["acct"] != account:
        raise VerificationError("wrong_account", "Site event is not for the configured DBA account")
    now = int(time.time()) if now is None else now
    if not is_safe_integer(now) or now < 0:
        raise VerificationError("invalid_options", "now must be a NumericDate")
    if payload["iat"] > now + CLOCK_SKEW or payload["iat"] < now - SITE_EVENT_MAX_AGE:
        raise VerificationError("stale_event", "Site event is too old or from the future")
    return {"header": header, "payload": payload}
