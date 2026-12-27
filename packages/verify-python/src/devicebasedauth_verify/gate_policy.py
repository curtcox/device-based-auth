"""Audience gate policies, spec/evaluation.md §3.8 (port of packages/verify/src/gate-policy.js)."""
from __future__ import annotations

from ._js import MISSING, get, includes, is_object, is_safe_integer

#: The most separate requirements a policy's ``all`` may have, and the gate entries a grant may.
POLICY_REQUIREMENTS = 3
REQUIREMENT_KEYS = {"kinds", "approvals", "people", "min_wait_s", "others_only"}


def gate_facts(context):
    """What the context says about a gate id: its entry in ``gates``, else its kind in ``gate_kinds``."""
    gates, kinds = get(context, "gates"), get(context, "gate_kinds")

    def gate_of(gate_id):
        if gate_id == "owner":
            return {"kind": "owner"}
        fact = gates.get(gate_id) if is_object(gates) else None
        if fact is not None:
            return fact
        return {"kind": kinds.get(gate_id) if is_object(kinds) else None}

    return gate_of


def _count(value, otherwise):
    return value if is_safe_integer(value) else otherwise


def _reaches(wanted, has) -> bool:
    return wanted is MISSING or (is_safe_integer(wanted) and has >= wanted)


def _readable(wanted) -> bool:
    # One that cannot be read in full is met by nothing: skipping an unknown member would weaken it.
    others = get(wanted, "others_only")
    return is_object(wanted) and isinstance(get(wanted, "kinds"), list) and set(wanted) <= REQUIREMENT_KEYS and (others is MISSING or isinstance(others, bool))


def _gate_meets(gate, entry, wanted) -> bool:
    kind = get(gate, "kind")
    return (isinstance(kind, str) and includes(wanted["kinds"], kind)
            and _reaches(get(wanted, "approvals"), _count(get(gate, "approvals"), 1))
            and _reaches(get(wanted, "people"), _count(get(gate, "people"), 0))
            and _reaches(get(wanted, "min_wait_s"), max(_count(get(entry, "min_wait_s"), 0), _count(get(gate, "min_wait_s"), 0)))
            and (get(wanted, "others_only") is not True or get(gate, "owner_votes") is False))


def _entry_meets(entry, wanted, gate_of) -> bool:
    # Every gate of an entry must do, since any of them may be the one that answers.
    return _readable(wanted) and all(_gate_meets(gate_of(gate_id), entry, wanted) for gate_id in entry["any"])


def _assign(requirements, entries, gate_of, used=()):
    """An entry for each requirement, no two with a gate in common, trying every choice."""
    if len(used) == len(requirements):
        return list(used)
    for i, entry in enumerate(entries):
        if any(set(entries[j]["any"]) & set(entry["any"]) for j in used) or not _entry_meets(entry, requirements[len(used)], gate_of):
            continue
        found = _assign(requirements, entries, gate_of, (*used, i))
        if found is not None:
            return found
    return None


def hold_to_gate_policy(entries, policy, gate_of):
    """The entry that meets each requirement of a policy that requires gates, or ``None``."""
    entries, required = entries or [], get(policy, "all")
    if required is MISSING:
        kinds = get(policy, "kinds")

        def accepted(gate_id):
            kind = get(gate_of(gate_id), "kind")
            return isinstance(kind, str) and (not isinstance(kinds, list) or includes(kinds, kind))

        return next(([i] for i, entry in enumerate(entries) if all(accepted(g) for g in entry["any"])), None)
    if not isinstance(required, list) or not 1 <= len(required) <= POLICY_REQUIREMENTS:
        return None
    return _assign(required, entries, gate_of)
