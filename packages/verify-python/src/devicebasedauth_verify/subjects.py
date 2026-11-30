"""Subject claims (spec/credential.md §3b), ported from packages/verify/src/subjects.js.

A grant with ``require.subject: ["github", …]`` asks that the credential carry the owner's linked
identity at that vendor as ``sub_<provider>``; a credential carries such a claim if and only if a
grant asks for it.
"""
from __future__ import annotations

from . import _js
from ._js import MISSING, get, is_object

#: Providers a grant may ask for, in the order claims are checked.
SUBJECT_PROVIDERS = ("github", "microsoft", "google", "anthropic", "openai")
_MAX_MEMBER = 255
_MAX_MEMBERS = 8


def _short_string(value) -> bool:
    return isinstance(value, str) and 1 <= _js.js_len(value) <= _MAX_MEMBER


def validate_subject_requirement(require, path, errors) -> None:
    """Append validation errors for a grant's ``require.subject``."""
    value = get(require, "subject")
    if value is MISSING:
        return
    ok = (isinstance(value, list) and len(value) >= 1
          and all(isinstance(p, str) and p in SUBJECT_PROVIDERS for p in value)
          and len(set(value)) == len(value))
    if not ok:
        errors.append(f"{path}.subject must list distinct providers from {', '.join(SUBJECT_PROVIDERS)}")


def requested_subjects(grants) -> list:
    """The providers any of these grants ask for, in SUBJECT_PROVIDERS order."""
    asked = set()
    if isinstance(grants, list):
        for grant in grants:
            subject = get(get(grant, "require"), "subject")
            if isinstance(subject, list):
                asked.update(p for p in subject if isinstance(p, str))
    return [p for p in SUBJECT_PROVIDERS if p in asked]


def validate_subject_claims(payload, errors) -> None:
    """Structural checks of a payload's ``sub_<provider>`` claims against its grants."""
    asked = requested_subjects(get(payload, "grants"))
    for provider in SUBJECT_PROVIDERS:
        key = f"sub_{provider}"
        claim = get(payload, key)
        if provider not in asked:
            if claim is not MISSING:
                errors.append(f"{key} is present but no grant asks for it")
            continue
        members = list(claim.values()) if is_object(claim) else []
        if (not is_object(claim) or not _short_string(get(claim, "instance")) or not _short_string(get(claim, "id"))
                or len(members) > _MAX_MEMBERS or not all(_short_string(m) for m in members)):
            errors.append(f"{key} is missing or malformed")


def subject_claims(payload) -> dict:
    """The ``sub_<provider>`` claims a verified credential's grants ask for: {provider: claim}."""
    return {p: payload[f"sub_{p}"] for p in requested_subjects(get(payload, "grants")) if is_object(get(payload, f"sub_{p}"))}
