"""Named area and hours lists (port of packages/verify/src/named-lists.js; todo/named_area_lists.md)."""
from __future__ import annotations

import re

from . import _js
from . import grants as _grants  # local_time, in_window, valid_time_zone, validate_windows (used at call time)
from ._js import get, is_object, present
from .net import _LIST_URI  # the JavaScript LIST_URI, with JavaScript's whitespace
from .address_lists import PublishedListResolver
from .places import area_matches, validate_areas

AREA_LIST_ID = re.compile(r"arl_[A-Za-z0-9]{8,64}", re.ASCII)
HOURS_LIST_ID = re.compile(r"hrl_[A-Za-z0-9]{8,64}", re.ASCII)
AREA_LIST_TYP = "dba-areas+jwt"
HOURS_LIST_TYP = "dba-hours+jwt"
#: A grant names 1–8 lists of each kind; an area list holds 1–256 areas with at most 2,048 polygon corners; an hours list 1–64 windows.
NAMED_LIST_LIMITS = {"refs": 8, "areas": 256, "listCorners": 2048, "windows": 64, "uriLength": 512}
_REF_KEYS = {"id", "uri"}


def validate_list_refs(value, kind: str, path: str, errors: list) -> None:
    """Validate ``where.lists`` (kind "area") or ``when.lists`` (kind "hours")."""
    pattern, prefix = (AREA_LIST_ID, "arl_") if kind == "area" else (HOURS_LIST_ID, "hrl_")
    if not isinstance(value, list) or len(value) == 0 or len(value) > NAMED_LIST_LIMITS["refs"]:
        errors.append(f"{path} must be a list of 1–{NAMED_LIST_LIMITS['refs']} lists")
        return
    ids = set()
    for i, ref in enumerate(value):
        rid, uri = get(ref, "id"), get(ref, "uri")
        ok = (is_object(ref) and all(k in _REF_KEYS for k in ref) and isinstance(rid, str) and bool(pattern.fullmatch(rid))
              and isinstance(uri, str) and _js.js_len(uri) <= NAMED_LIST_LIMITS["uriLength"] and bool(_LIST_URI.fullmatch(uri)))
        if not ok:
            errors.append(f'{path}[{i}] must be {{ id: "{prefix}…", uri: "https://…" }}')
            continue
        if rid in ids:
            errors.append(f"{path} names {rid} twice")
        ids.add(rid)


def area_list_errors(body) -> list:
    """Errors in an area list's body (``areas``); none for a valid one."""
    errors: list = []
    areas = get(body, "areas")
    if not isinstance(areas, list) or len(areas) == 0 or len(areas) > NAMED_LIST_LIMITS["areas"]:
        errors.append(f"areas must be a list of 1–{NAMED_LIST_LIMITS['areas']} areas")
    else:
        validate_areas(areas, "areas", errors, NAMED_LIST_LIMITS["listCorners"])
    return errors


def hours_list_errors(body) -> list:
    """Errors in an hours list's body (``tz``, ``windows``); none for a valid one."""
    errors: list = []
    if not _grants.valid_time_zone(get(body, "tz")):
        errors.append("tz must be an IANA time zone")
    _grants.validate_windows(get(body, "windows"), "windows", errors, NAMED_LIST_LIMITS["windows"])
    return errors


def _held(lists, rid, valid):
    if not is_object(lists) or not present(lists, rid):
        return None
    copy = lists[rid]
    return copy if is_object(copy) and valid(copy) else None


def held_area_list(context, rid):
    return _held(get(context, "area_lists"), rid, lambda c: not area_list_errors(c))


def held_hours_list(context, rid):
    return _held(get(context, "hours_lists"), rid, lambda c: not hours_list_errors(c))


def _refs(refs) -> list:
    return refs if isinstance(refs, list) else []


def area_lists_match(refs, context, lat, lon, slack) -> bool:
    """Does the location match an area of an available listed area list?"""
    for ref in _refs(refs):
        held = held_area_list(context, ref["id"])
        if held and any(area_matches(a, lat, lon, slack) for a in held["areas"]):
            return True
    return False


def hours_lists_match(refs, context, now) -> bool:
    """Is ``now`` inside a window of an available listed hours list (each in its own zone)?"""
    for ref in _refs(refs):
        held = held_hours_list(context, ref["id"])
        if held:
            local = _grants.local_time(now, held["tz"])
            if any(_grants.in_window(w, local) for w in held["windows"]):
                return True
    return False


def unavailable_area_lists(refs, context) -> list:
    return [f"area_list_unavailable:{r['id']}" for r in _refs(refs) if not held_area_list(context, r["id"])]


def unavailable_hours_lists(refs, context) -> list:
    return [f"hours_list_unavailable:{r['id']}" for r in _refs(refs) if not held_hours_list(context, r["id"])]


def grant_named_lists(grants, kind: str) -> list:
    """Every list of a kind the grants name, once each: [{"id", "uri"}]."""
    seen: dict = {}
    for grant in grants if isinstance(grants, list) else []:
        lists = get(get(grant, "where" if kind == "area" else "when"), "lists")
        if isinstance(lists, list):
            for ref in lists:
                rid, uri = get(ref, "id"), get(ref, "uri")
                if isinstance(rid, str) and isinstance(uri, str) and rid not in seen:
                    seen[rid] = {"id": rid, "uri": uri}
    return list(seen.values())


def _area_body(payload):
    return None if area_list_errors(payload) else {"areas": payload["areas"], "ver": payload["ver"]}


def _hours_body(payload):
    return None if hours_list_errors(payload) else {"tz": payload["tz"], "windows": payload["windows"], "ver": payload["ver"]}


class AreaListResolver(PublishedListResolver):
    """resolve_all(refs) -> {id: {"areas", "ver"} | "unavailable"} for area lists (spec/lists.md §2)."""

    def __init__(self, **options):
        super().__init__(typ=AREA_LIST_TYP, body=_area_body, tombstone=lambda p: isinstance(p.get("areas"), list), **options)


class HoursListResolver(PublishedListResolver):
    """resolve_all(refs) -> {id: {"tz", "windows", "ver"} | "unavailable"} for hours lists (spec/lists.md §2)."""

    def __init__(self, **options):
        super().__init__(typ=HOURS_LIST_TYP, body=_hours_body, tombstone=lambda p: isinstance(p.get("windows"), list), **options)
