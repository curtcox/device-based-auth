"""Organisation requirements in grants (spec/evaluation.md §3.6a), ported from
packages/verify/src/org-requirements.js: require.github, require.entra, require.google,
require.claude_org and require.openai_org.

Only devicebasedauth.org knows memberships, so online it passes them as ``context["memberships"]``;
offline a grant with one is online-only unless the presented confirmation carries ``"orgs": true``.
"""
from __future__ import annotations

import re

from . import _js
from ._js import MISSING, get, is_object, is_safe_integer

_DIGITS = re.compile(r"[1-9][0-9]{0,19}")
_UUID = re.compile(r"[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}")
_CHATGPT_WORKSPACE = re.compile(r"[A-Za-z0-9._-]{4,128}", re.ASCII)

#: provider -> {"org"|"group"|"role": (member name, pattern, what it must be)}
ORG_REQUIREMENTS = {
    "github": {"org": ("org_id", _DIGITS, "the numeric organisation id, as a string"), "group": ("team_id", _DIGITS, "the numeric team id, as a string"), "role": ("role", re.compile(r"admin"), '"admin"')},
    "entra": {"org": ("tenant_id", _UUID, "the tenant id (a lowercase GUID)"), "group": ("group_id", _UUID, "the group object id (a lowercase GUID)"), "role": ("role", re.compile(r"[A-Za-z0-9._-]{1,100}"), "an app role value")},
    "google": {"org": ("customer_id", re.compile(r"C[0-9a-z]{5,20}"), "the Workspace customer id (C…)"), "group": ("group_id", re.compile(r"[0-9a-z]{6,40}"), "the group id")},
    "claude_org": {"org": ("org_id", _UUID, "the Claude organisation id (a lowercase UUID)")},
    "openai_org": {"org": ("org_id", re.compile(r"org-[A-Za-z0-9]{8,64}"), "the OpenAI organisation id (org-…)")},
}
ORG_REQUIRE_KEYS = tuple(ORG_REQUIREMENTS)
_SKEW = 60


def validate_org_requirements(require, path, errors) -> None:
    """Append validation errors for the organisation requirements of a ``require`` object."""
    for provider, spec in ORG_REQUIREMENTS.items():
        value = get(require, provider)
        if value is MISSING:
            continue
        where = f"{path}.{provider}"
        if not is_object(value):
            errors.append(f"{where} must be an object")
            continue
        members = list(spec.values())
        for key in _js.keys(value):
            if not any(m[0] == key for m in members):
                errors.append(f"{where}.{key} is not a known member")
        if get(value, spec["org"][0]) is MISSING:
            errors.append(f"{where}.{spec['org'][0]} is required")
        for key, pattern, what in members:
            v = get(value, key)
            if v is not MISSING and not (isinstance(v, str) and pattern.fullmatch(v)):
                errors.append(f"{where}.{key} must be {what}")


def org_requirements(require) -> list:
    """A valid grant's organisation requirements as {provider, org, group?, role?}."""
    out = []
    for provider, spec in ORG_REQUIREMENTS.items():
        value = get(require, provider)
        if not is_object(value):
            continue
        r = {"provider": provider, "org": value[spec["org"][0]]}
        for part in ("group", "role"):
            if part in spec and get(value, spec[part][0]) is not MISSING:
                r[part] = value[spec[part][0]]
        out.append(r)
    return out


def membership_satisfies(record, requirement) -> bool:
    """Does one membership record satisfy one requirement?"""
    if not is_object(record) or not _js.strict_eq(get(record, "member"), True):
        return False
    group = get(record, "group")
    group = None if group is MISSING else group
    return (_js.strict_eq(get(record, "provider"), requirement["provider"]) and _js.strict_eq(get(record, "org"), requirement["org"])
            and group == requirement.get("group") and ("role" not in requirement or _js.strict_eq(get(record, "role"), requirement["role"])))


def check_org_requirements(require, context, reasons, online) -> None:
    """Add ``org_membership_required`` online when a requirement has no satisfying membership, and
    ``online["orgs"]`` unless a confirmation with ``orgs: true`` covers them."""
    required = org_requirements(require)
    if not required:
        return
    c, now = get(context, "confirmation"), context["now"]
    iat, exp = get(c, "iat"), get(c, "exp")
    if is_object(c) and _js.strict_eq(get(c, "orgs"), True) and is_safe_integer(iat) and is_safe_integer(exp) and now + _SKEW >= iat and now - _SKEW < exp:
        return
    online["orgs"] = required
    if not _js.truthy(get(context, "online")):
        return
    memberships = get(context, "memberships")
    memberships = memberships if isinstance(memberships, list) else []
    if not all(any(membership_satisfies(m, r) for m in memberships) for r in required):
        reasons.append("org_membership_required")


def validate_workspace_requirement(require, path, errors) -> None:
    """Validate ``require.chatgpt_workspace`` (OA10 §13.2)."""
    value = get(require, "chatgpt_workspace")
    if value is MISSING:
        return
    if not (isinstance(value, str) and _CHATGPT_WORKSPACE.fullmatch(value)):
        errors.append(f"{path}.chatgpt_workspace must be a ChatGPT workspace id (4–128 characters)")


def check_workspace_requirement(require, context, reasons) -> None:
    """Check ``require.chatgpt_workspace`` offline against mTLS-verified ``context['chatgpt_workspace']``."""
    want = get(require, "chatgpt_workspace")
    if want is MISSING:
        return
    if not _js.strict_eq(get(context, "chatgpt_workspace"), want):
        reasons.append("chatgpt_workspace_required")
