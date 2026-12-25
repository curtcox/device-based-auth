"""Time zones as JS Intl knows them, and the windows of a grant's `when` (spec/evaluation.md)."""

from __future__ import annotations

import functools
import math
import os
import re
from datetime import datetime, timedelta, timezone

import zoneinfo

from . import _js
from ._js import truthy

DAYS = ["sun", "mon", "tue", "wed", "thu", "fri", "sat"]
# ECMA-402 accepts UTC offsets as time zones ("+05:30", "-08", "+0530"; U+2212 too).
OFFSET_ZONE = re.compile("([+\\-−])([01][0-9]|2[0-3])(?::?([0-5][0-9]))?", re.ASCII)

# Files in a tz database directory that are not zones, and that ICU (hence JS Intl) rejects.
_NOT_ZONES = {"factory", "localtime", "posixrules"}


def _zone_links():
    """(alias, target) pairs from tzdata.zi, which also lists the "backward" links (US/Pacific,
    Asia/Calcutta, …). Some distributions ship those links only there, not as files, while ICU
    always accepts them."""
    sources = [os.path.join(path, "tzdata.zi") for path in zoneinfo.TZPATH]
    try:
        import importlib.resources
        sources.append(importlib.resources.files("tzdata").joinpath("zoneinfo", "tzdata.zi"))
    except Exception:
        pass
    for source in sources:
        try:
            with open(source, encoding="utf-8") as handle:
                for line in handle:
                    if line.startswith("L "):
                        parts = line.split()
                        if len(parts) >= 3:
                            yield parts[2], parts[1]
        except Exception:
            continue


@functools.lru_cache(maxsize=1)
def _zone_names() -> dict:
    """Lower-case name → loadable zone key. Intl matches IANA names case-insensitively."""
    names: dict = {}
    try:
        names.update((name.lower(), name) for name in zoneinfo.available_timezones())
    except Exception:  # pragma: no cover - no tz database at all
        pass
    for alias, target in _zone_links():
        names.setdefault(alias.lower(), target)
    for name in _NOT_ZONES:
        names.pop(name, None)
    return names


@functools.lru_cache(maxsize=512)
def _zone(tz: str):
    offset = OFFSET_ZONE.fullmatch(tz)
    if offset:
        sign = 1 if offset.group(1) == "+" else -1
        return timezone(sign * timedelta(hours=int(offset.group(2)), minutes=int(offset.group(3) or 0)))
    key = _zone_names().get(tz.lower())
    if key is None:
        raise ValueError(f"unknown time zone {tz!r}")
    return zoneinfo.ZoneInfo(key)


def valid_time_zone(tz) -> bool:
    """True when the IANA zone (or UTC offset) is known to this runtime."""
    if not isinstance(tz, str) or tz == "":
        return False
    try:
        _zone(tz)
        return True
    except Exception:
        return False


def local_time(now_seconds, tz: str) -> dict:
    """Local weekday (0 = Sunday) and minutes since midnight at an instant in a zone."""
    local = datetime.fromtimestamp(math.floor(now_seconds * 1000) / 1000, _zone(tz))
    return {"day": (local.weekday() + 1) % 7, "minutes": local.hour * 60 + local.minute}


def _minutes(time) -> float:
    # A non-string "HH:MM" can only get here through JS String() coercion; JS then computes NaN.
    if not isinstance(time, str):
        return math.nan
    return int(time[:2]) * 60 + int(time[3:])


def in_window(window: dict, local: dict) -> bool:
    """Is an instant inside a window? Overnight windows (from > to) belong to the day they start on."""
    days = window.get("days") if truthy(window.get("days")) else DAYS
    start = _minutes(window["from"])
    end = 1440 if _js.strict_eq(window["to"], "24:00") else _minutes(window["to"])
    today = DAYS[local["day"]]
    yesterday = DAYS[(local["day"] + 6) % 7]
    if start < end:
        return today in days and start <= local["minutes"] < end
    return (today in days and local["minutes"] >= start) or (yesterday in days and local["minutes"] < end)
