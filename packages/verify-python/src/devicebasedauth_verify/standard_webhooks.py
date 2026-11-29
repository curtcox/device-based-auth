"""Standard Webhooks (https://www.standardwebhooks.com) signing and verification, a port of
packages/verify/src/standard-webhooks.js that passes spec/vectors/standard-webhooks.json.

HMAC-SHA256 over "<id>.<timestamp>.<body>" with the base64-decoded secret after "whsec_", sent as
webhook-id, webhook-timestamp and webhook-signature: "v1,<base64>" (several, space-separated,
during a secret rotation)."""
import base64
import hashlib
import hmac
import os
import re
import time

SECRET_PREFIX = "whsec_"
STANDARD_WEBHOOK_TOLERANCE_S = 300
_ID = re.compile(r"^[\x21-\x7e]{1,256}$")


def _secret_bytes(secret):
    if not isinstance(secret, str) or not secret.startswith(SECRET_PREFIX):
        raise ValueError("secret must start with whsec_")
    try:
        raw = base64.b64decode(secret[len(SECRET_PREFIX):], validate=True)
    except ValueError as error:
        raise ValueError("secret is not base64") from error
    if not 24 <= len(raw) <= 64:
        raise ValueError("secret must be 24 to 64 bytes")
    return raw


def _mac(secret, content):
    return hmac.new(_secret_bytes(secret), content.encode("utf-8"), hashlib.sha256).digest()


def new_webhook_secret():
    """A new random secret: whsec_ + base64 of 32 bytes."""
    return SECRET_PREFIX + base64.b64encode(os.urandom(32)).decode("ascii")


def sign_standard_webhook(secret, id, timestamp, body):  # pylint: disable=redefined-builtin
    """Sign one delivery; returns the three headers to send (timestamp in whole seconds)."""
    if not isinstance(id, str) or not _ID.match(id) or "." in id:
        raise ValueError('id must be 1-256 printable characters without "."')
    if not isinstance(timestamp, int) or isinstance(timestamp, bool) or timestamp < 0:
        raise ValueError("timestamp must be whole seconds")
    if not isinstance(body, str):
        raise ValueError("body must be the exact string sent")
    signature = base64.b64encode(_mac(secret, f"{id}.{timestamp}.{body}")).decode("ascii")
    return {"webhook-id": id, "webhook-timestamp": str(timestamp), "webhook-signature": f"v1,{signature}"}


def _header(headers, name):
    for key, value in (headers or {}).items():
        if key.lower() == name:
            return value
    return None


def verify_standard_webhook(headers, body, secrets, now=None, tolerance=STANDARD_WEBHOOK_TOLERANCE_S):
    """Verify one delivery against any of `secrets`. Returns {"ok": True, "id", "timestamp"} or
    {"ok": False, "reason"} with reason missing_headers, stale or bad_signature."""
    now = int(time.time()) if now is None else now
    msg_id, ts, sig = _header(headers, "webhook-id"), _header(headers, "webhook-timestamp"), _header(headers, "webhook-signature")
    if not msg_id or not ts or not sig or not isinstance(body, str):
        return {"ok": False, "reason": "missing_headers"}
    if not re.fullmatch(r"\d{1,12}", ts) or abs(now - int(ts)) > tolerance:
        return {"ok": False, "reason": "stale"}
    offered = []
    for part in sig.split(" "):
        version, _, value = part.partition(",")
        if version == "v1" and value:
            offered.append(value)
    for secret in [secrets] if isinstance(secrets, str) else secrets:
        expected = _mac(secret, f"{msg_id}.{int(ts)}.{body}")
        for value in offered:
            try:
                candidate = base64.b64decode(value, validate=True)
            except ValueError:
                continue
            if hmac.compare_digest(candidate, expected):
                return {"ok": True, "id": msg_id, "timestamp": int(ts)}
    return {"ok": False, "reason": "bad_signature"}
