"""Model-broker grant caveats (port of packages/verify/src/model-limits.js)."""
from __future__ import annotations

import re

from ._js import MISSING, get, is_object, is_safe_integer

BROKER_PAYERS = ("linked", "link", "balance")
BROKER_SERVER_TOOLS = ("web_search", "web_fetch", "code_execution", "file_search", "image_generation")
MAX_OUTPUT_TOKENS = 64000
MAX_GRANT_LINKS = 16
MAX_GRANT_TOOLS = 64
GRANT_LINK_ID = re.compile(r"lnk_[0-9A-Z]{16}", re.ASCII)
GRANT_TOOL_FUNCTION = re.compile(r"function:[A-Za-z0-9_.-]{1,128}", re.ASCII)
MODEL_LIMIT_KEYS = ("max_output_tokens", "payers", "links", "tools")
CAVEAT_KEYS = ("spend_usd_per_month", *MODEL_LIMIT_KEYS)


def _distinct_strings(value, maximum: int, test) -> bool:
    return (
        isinstance(value, list)
        and 1 <= len(value) <= maximum
        and all(isinstance(item, str) and test(item) for item in value)
        and len(set(value)) == len(value)
    )


def valid_grant_tool(entry: str) -> bool:
    return entry == "function" or entry in BROKER_SERVER_TOOLS or GRANT_TOOL_FUNCTION.fullmatch(entry) is not None


def validate_model_limits(limits, path: str, errors: list[str]) -> None:
    """Append validation errors for model-broker members of ``grant.limits``."""
    output = get(limits, "max_output_tokens")
    if output is not MISSING and not (is_safe_integer(output) and 1 <= output <= MAX_OUTPUT_TOKENS):
        errors.append(f"{path}.max_output_tokens must be an integer from 1 to 64,000")
    payers = get(limits, "payers")
    if payers is not MISSING and not _distinct_strings(payers, len(BROKER_PAYERS), lambda p: p in BROKER_PAYERS):
        errors.append(f"{path}.payers must list 1–{len(BROKER_PAYERS)} distinct payers from {', '.join(BROKER_PAYERS)}")
    links = get(limits, "links")
    if links is not MISSING and not _distinct_strings(links, MAX_GRANT_LINKS, lambda l: GRANT_LINK_ID.fullmatch(l) is not None):
        errors.append(f'{path}.links must list 1–{MAX_GRANT_LINKS} distinct link ids like "lnk_…"')
    tools = get(limits, "tools")
    if tools is not MISSING and not _distinct_strings(tools, MAX_GRANT_TOOLS, valid_grant_tool):
        errors.append(f'{path}.tools must list 1–{MAX_GRANT_TOOLS} distinct tools ("function", "function:<name>", or from {", ".join(BROKER_SERVER_TOOLS)})')


def grant_caveats(grant) -> dict:
    """Audience-enforced caveats carried by a grant's ``limits``."""
    limits = get(grant, "limits")
    if not is_object(limits):
        return {}
    out = {}
    for key in CAVEAT_KEYS:
        value = get(limits, key)
        if value is not MISSING:
            out[key] = list(value) if isinstance(value, list) else value
    return out
