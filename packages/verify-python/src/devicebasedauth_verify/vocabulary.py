"""The grant vocabulary's versions and gate bounds (port of packages/verify/src/vocabulary.js); grants.py re-exports them."""
from __future__ import annotations

from ._js import get, is_object, is_safe_integer, present

#: Vocabulary 1, or 2 when a grant uses ``net``, a polygon area or waits more than a day for a gate (spec/credential.md).
VOCABULARY_VERSION = 1
VOCABULARY_VERSIONS = (1, 2)
#: Bounds on gate entries (spec/evaluation.md §3.6); over a day only for webhook gates (the issuer checks kinds).
GATE_LIMITS = {"entries": 3, "gates": 5, "minTimeout": 10, "maxTimeout": 86400, "maxWebhookTimeout": 604800, "defaultTimeout": 300, "maxReuse": 3600}


def grants_use_net(grants) -> bool:
    """True when a grant uses ``net``."""
    return isinstance(grants, list) and any(is_object(g) and present(g, "net") for g in grants)


def grants_wait_long(grants) -> bool:
    """True when a gate entry waits longer than a day (only webhook gates may)."""
    def long_entry(e):
        t = get(e, "timeout_s")
        return is_object(e) and is_safe_integer(t) and t > GATE_LIMITS["maxTimeout"]
    return isinstance(grants, list) and any(
        is_object(g) and is_object(get(g, "require")) and isinstance(get(get(g, "require"), "gates"), list)
        and any(long_entry(e) for e in get(get(g, "require"), "gates")) for g in grants)


def grants_use_polygons(grants) -> bool:
    """True when a grant's ``where.areas`` holds a polygon."""
    def polygons(g):
        areas = get(get(g, "where"), "areas")
        return isinstance(areas, list) and any(is_object(a) and present(a, "polygon") for a in areas)
    return isinstance(grants, list) and any(is_object(g) and polygons(g) for g in grants)


def grants_need_version2(grants) -> bool:
    """True when any grant needs vocabulary 2 (it uses ``net``, a polygon area or waits over a day for a gate)."""
    return grants_use_net(grants) or grants_wait_long(grants) or grants_use_polygons(grants)
