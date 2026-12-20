"""Roles (spec/roles.md; port of packages/verify/src/roles.js): named sets of devices, published signed."""
from __future__ import annotations

import re

from ._js import get, is_object, is_safe_integer, present
from .address_lists import PublishedListResolver

ROLE_ID = re.compile(r"role_[A-Za-z0-9]{8,64}", re.ASCII)
ROLE_TYP = "dba-role+jwt"
#: The most devices a role may hold.
ROLE_MAX_MEMBERS = 1000
_DEVICE_KEY_ID = re.compile(r"dk_[A-Za-z0-9_-]{43}")
_LIST_PATH = re.compile(r"/lists/[^/]+\Z")


def role_errors(body) -> list:
    """Errors in a role's body (``max_members``, ``members``); none for a valid one. A role may be empty."""
    most, members = get(body, "max_members"), get(body, "members")
    if not is_safe_integer(most) or most < 1 or most > ROLE_MAX_MEMBERS:
        return [f"max_members must be 1 to {ROLE_MAX_MEMBERS}"]
    if not isinstance(members, list) or not all(isinstance(m, str) and _DEVICE_KEY_ID.fullmatch(m) for m in members):
        return ["members must list device key ids (dk_…)"]
    if len(set(members)) != len(members):
        return ["members names a device twice"]
    return [f"members lists {len(members)} devices; max_members is {int(most)}"] if len(members) > most else []


def role_id_of(name):
    """The role id in ``role:<id>``, or None."""
    return name[5:] if isinstance(name, str) and name.startswith("role:") and ROLE_ID.fullmatch(name[5:]) else None


def role_uri(payload, rid):
    """Where the issuer of this verified credential publishes a role: beside the credential's status list."""
    uri = get(get(get(payload, "status"), "status_list"), "uri")
    return _LIST_PATH.sub(lambda _: f"/roles/{rid}", uri) if isinstance(uri, str) and _LIST_PATH.search(uri) else None


def grant_roles(payload) -> list:
    """The roles a credential's grants name in ``resources``, at most 8: [{"id", "uri"}]."""
    ids: dict = {}
    grants = get(payload, "grants")
    for grant in grants if isinstance(grants, list) else []:
        resources = get(grant, "resources")
        for resource in resources if isinstance(resources, list) else []:
            rid = role_id_of(resource)
            if rid:
                ids[rid] = True
    refs = [{"id": rid, "uri": role_uri(payload, rid)} for rid in list(ids)[:8]]
    return [ref for ref in refs if ref["uri"]]


def _held(roles, rid):
    copy = roles[rid] if is_object(roles) and present(roles, rid) else None
    return copy if is_object(copy) and not role_errors(copy) else None


def _is_device(resource) -> bool:
    return isinstance(resource, str) and resource.startswith("device:")


def role_covers(pattern, resource, roles) -> bool:
    """Does the resource pattern ``role:<id>`` cover this resource, a device (``device:dk_…``) holding the role?"""
    rid = role_id_of(pattern)
    held = _held(roles, rid) if rid and _is_device(resource) else None
    return held is not None and resource[7:] in held["members"]


def unavailable_roles(patterns, resource, roles) -> list:
    """The reasons for roles a device resource was checked against that could not be consulted."""
    if not _is_device(resource):
        return []
    ids = dict.fromkeys(rid for rid in map(role_id_of, patterns or []) if rid and _held(roles, rid) is None)
    return [f"role_unavailable:{rid}" for rid in ids]


def _body(payload):
    return None if role_errors(payload) else {"max_members": payload["max_members"], "members": payload["members"], "ver": payload["ver"]}


class RoleResolver(PublishedListResolver):
    """resolve_all(refs) -> {id: {"max_members", "members", "ver"} | "unavailable"} for roles (spec/roles.md)."""

    def __init__(self, **options):
        super().__init__(typ=ROLE_TYP, body=_body, tombstone=lambda p: isinstance(p.get("members"), list), **options)
