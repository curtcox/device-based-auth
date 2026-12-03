"""Provenance statements (typ "dba-provenance+jwt", spec/provenance.md), a port of
packages/verify/src/provenance.js that passes spec/vectors/provenance.json: devicebasedauth.org's
signed record that a publisher put content with a given SHA-256 on a site, where it came from and
how DBA knows that."""
from __future__ import annotations

import re

from . import _js
from ._js import get, is_safe_integer, js_len
from .credential import DEFAULT_ISSUER, VerificationError
from .jose import decode_jws, verify_jws

PROVENANCE_TYP = "dba-provenance+jwt"
PROVENANCE_ASSERTED_BY = ("publisher", "workload", "proxy")

_GITHUB_REPO = ["repository", "repository_id", "sha"]
_MICROSOFT = {"required": ["drive_id", "item_id", "version"], "made": "Microsoft 365"}
_GOOGLE_FILE = {"required": ["file_id", "revision"], "made": "Google Workspace"}

#: Source kinds: required and optional members, and what made the content (spec/provenance.md §2).
PROVENANCE_KINDS = {
    "upload": {},
    "github.commit": {"required": _GITHUB_REPO, "optional": ["path", "ref"]},
    "github.release": {"required": _GITHUB_REPO + ["tag"], "optional": ["asset"]},
    "github.gist": {"required": ["gist_id", "revision"], "optional": ["path"]},
    "github.actions": {"required": _GITHUB_REPO + ["ref", "workflow_ref", "run_id"], "optional": ["github_host"]},
    "claude.artifact": {"optional": ["url", "version_id"], "made": "Claude"},
    "claude.file": {"required": ["file_id"], "made": "Claude"},
    "chatgpt.work": {"optional": ["url"], "made": "ChatGPT"},
    "chatgpt.site": {"optional": ["url"], "made": "ChatGPT"},
    "codex": {"optional": ["url"], "made": "Codex"},
    "microsoft.onedrive": _MICROSOFT, "microsoft.sharepoint": _MICROSOFT, "microsoft.word": _MICROSOFT,
    "microsoft.excel": {**_MICROSOFT, "optional": ["worksheet"]}, "microsoft.powerpoint": _MICROSOFT,
    "google.drive": _GOOGLE_FILE, "google.docs": _GOOGLE_FILE, "google.sheets": _GOOGLE_FILE, "google.slides": _GOOGLE_FILE,
    "google.photos": {"required": ["media_item_id"], "made": "Google Photos"},
    "google.ai_studio": {"optional": ["url"], "made": "Gemini"},
    "gemini.canvas": {"optional": ["url"], "made": "Gemini"},
}

_SHA256 = re.compile(r"[0-9a-f]{64}")
_MEDIA_TYPE = re.compile(r"[a-z0-9][a-z0-9!#$&^_.+-]{0,126}/[a-z0-9][a-z0-9!#$&^_.+-]{0,126}")
_HTTPS_URL = re.compile(r"https://[^\s/?#]+(?:[/?#]\S*)?")
_JTI = re.compile(r"prv_[0-9A-Z]{16}")


def _short(value) -> bool:
    return isinstance(value, str) and 1 <= js_len(value) <= 255


def _https_url(value) -> bool:
    return isinstance(value, str) and js_len(value) <= 2048 and _HTTPS_URL.fullmatch(value) is not None


def validate_provenance_payload(p) -> list:
    """Problems with a statement payload (empty when valid)."""
    if not isinstance(p, dict):
        return ["payload must be an object"]
    problems = []
    if not isinstance(get(p, "iss"), str):
        problems.append("iss is required")
    if not _short(get(p, "aud")):
        problems.append("aud must name the site")
    if not _short(get(p, "sub")):
        problems.append("sub must name the publisher")
    if not (isinstance(get(p, "jti"), str) and _JTI.fullmatch(p["jti"])):
        problems.append("jti must be prv_ and 16 characters")
    if not (is_safe_integer(get(p, "iat")) and p["iat"] >= 0):
        problems.append("iat must be a NumericDate")
    c = get(p, "content")
    if not (isinstance(c, dict) and isinstance(get(c, "sha256"), str) and _SHA256.fullmatch(c["sha256"])):
        problems.append("content.sha256 must be 64 lower-case hex digits")
    else:
        if "size" in c and not (is_safe_integer(c["size"]) and c["size"] >= 0):
            problems.append("content.size must be a whole number of bytes")
        if "media_type" in c and not (isinstance(c["media_type"], str) and _MEDIA_TYPE.fullmatch(c["media_type"])):
            problems.append("content.media_type must be a media type")
        if any(k not in ("sha256", "size", "media_type") for k in c):
            problems.append("content has unknown members")
    s = get(p, "source")
    kind = PROVENANCE_KINDS.get(s.get("kind")) if isinstance(s, dict) and isinstance(s.get("kind"), str) else None
    if kind is None:
        problems.append("source.kind must be a known kind")
    else:
        if not (isinstance(s.get("asserted_by"), str) and s["asserted_by"] in PROVENANCE_ASSERTED_BY):
            problems.append("source.asserted_by must be publisher, workload or proxy")
        required = kind.get("required", [])
        allowed = {"kind", "asserted_by", *required, *kind.get("optional", [])}
        for k in required:
            if k not in s:
                problems.append(f"source.{k} is required")
        for k, v in s.items():
            if k not in allowed:
                problems.append(f"source.{k} is not allowed")
            elif k == "url" and not _https_url(v):
                problems.append("source.url must be an https URL")
            elif k not in ("url", "kind", "asserted_by") and not _short(v):
                problems.append(f"source.{k} must be a string of 1-255 characters")
    if any(k not in ("iss", "aud", "sub", "jti", "iat", "content", "source") for k in p):
        problems.append("unknown claims")
    return problems


def provenance_made_with(payload):
    """What made the content ("Claude", "Microsoft 365", ...), or None."""
    source = get(payload, "source")
    kind = PROVENANCE_KINDS.get(get(source, "kind")) if isinstance(source, dict) and isinstance(get(source, "kind"), str) else None
    return kind.get("made") if kind else None


def verify_provenance(jws, *, jwks, issuer: str = DEFAULT_ISSUER, audience: str | None = None, sha256: str | None = None) -> dict:
    """Verify a provenance statement; returns {header, payload}. Raises VerificationError:
    invalid_format, wrong_type, unknown_kid, invalid_signature, wrong_issuer, invalid_claims,
    wrong_audience, wrong_content. Statements do not expire: verify once at publish and keep the
    result."""
    try:
        decoded = decode_jws(jws)
    except ValueError:
        raise VerificationError("invalid_format", "Provenance statement is not a compact JWS") from None
    header, payload = decoded["header"], decoded["payload"]
    if not _js.strict_eq(get(header, "typ"), PROVENANCE_TYP):
        raise VerificationError("wrong_type", f"Expected typ {PROVENANCE_TYP}")
    kid = get(header, "kid")
    keys = get(jwks, "keys")
    jwk = next((k for k in keys if _js.strict_eq(get(k, "kid"), kid)), None) if isinstance(keys, list) else None
    if jwk is None:
        raise VerificationError("unknown_kid", f"Unknown signing key {_js.to_string(kid)}")
    if not verify_jws(jws, jwk):
        raise VerificationError("invalid_signature", "Provenance signature does not verify")
    if not _js.strict_eq(get(payload, "iss"), issuer):
        raise VerificationError("wrong_issuer", f"Issuer is not {issuer}")
    problems = validate_provenance_payload(payload)
    if problems:
        raise VerificationError("invalid_claims", "; ".join(problems))
    if audience is not None and payload["aud"] != audience:
        raise VerificationError("wrong_audience", f"Statement is not for {audience}")
    if sha256 is not None and payload["content"]["sha256"] != sha256:
        raise VerificationError("wrong_content", "Statement is for other content")
    return {"header": header, "payload": payload}
