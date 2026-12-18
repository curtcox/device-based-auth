"""``where.areas``: circles and polygons (port of packages/verify/src/places.js, spec/evaluation.md §3.4)."""
from __future__ import annotations

import math

from . import _js
from ._js import get, is_finite, is_object, present

R = 6371008.8
CIRCLE_KEYS = {"lat", "lon", "radius_m"}
POLYGON_KEYS = {"polygon"}
CORNER_KEYS = {"lat", "lon"}
#: A polygon has 3–64 corners; a grant's polygons have at most 256 corners in all.
AREA_LIMITS = {"corners": 64, "grantCorners": 256}


def distance_meters(a, b) -> float:
    """Great-circle (haversine) distance in meters on the mean Earth radius."""
    rad = math.radians
    d_lat = rad(b["lat"] - a["lat"])
    d_lon = rad(b["lon"] - a["lon"])
    h = math.sin(d_lat / 2) ** 2 + math.cos(rad(a["lat"])) * math.cos(rad(b["lat"])) * math.sin(d_lon / 2) ** 2
    return 2 * R * math.asin(min(1, math.sqrt(h)))


def is_polygon(area) -> bool:
    """True when an area entry is a polygon (it is then validated as one)."""
    return is_object(area) and present(area, "polygon")


def _unwrap(lon, ref):
    """A longitude moved by whole turns into [ref − 180, ref + 180), so polygons may cross the antimeridian."""
    return lon - 360 * math.floor((lon - ref + 180) / 360)


def _known_keys(value, allowed, path, errors) -> bool:
    if not is_object(value):
        errors.append(f"{path} must be an object")
        return False
    for key in _js.keys(value):
        if key not in allowed:
            errors.append(f"{path}.{key} is not a known constraint")
    return True


def _check_lat_lon(p, path, errors) -> None:
    lat, lon = get(p, "lat"), get(p, "lon")
    if not (is_finite(lat) and -90 <= lat <= 90):
        errors.append(f"{path}.lat must be between -90 and 90")
    if not (is_finite(lon) and -180 <= lon <= 180):
        errors.append(f"{path}.lon must be between -180 and 180")


def validate_areas(areas: list, path: str, errors: list, max_corners: int = AREA_LIMITS["grantCorners"]) -> None:
    """Validate ``where.areas`` or an area list's ``areas`` (the caller checks it is a list of the right length)."""
    corners = 0
    for i, a in enumerate(areas):
        ap = f"{path}[{i}]"
        if not is_polygon(a):
            if not _known_keys(a, CIRCLE_KEYS, ap, errors):
                continue
            _check_lat_lon(a, ap, errors)
            radius = get(a, "radius_m")
            if not (is_finite(radius) and 10 <= radius <= 20037508):
                errors.append(f"{ap}.radius_m must be between 10 and 20,037,508")
            continue
        if not _known_keys(a, POLYGON_KEYS, ap, errors):
            continue
        poly = a["polygon"]
        if not isinstance(poly, list) or len(poly) < 3 or len(poly) > AREA_LIMITS["corners"]:
            errors.append(f"{ap}.polygon must be a list of 3–{AREA_LIMITS['corners']} corners")
            continue
        corners += len(poly)
        valid = True
        for j, p in enumerate(poly):
            before = len(errors)
            if _known_keys(p, CORNER_KEYS, f"{ap}.polygon[{j}]", errors):
                _check_lat_lon(p, f"{ap}.polygon[{j}]", errors)
            if len(errors) != before:
                valid = False
        if not valid:
            continue
        lons = [_unwrap(p["lon"], poly[0]["lon"]) for p in poly]
        if max(lons) - min(lons) >= 180:
            errors.append(f"{ap}.polygon must span less than 180° of longitude")
    if corners > max_corners:
        errors.append(f"{path} may have at most {max_corners} polygon corners in all")


def _inside_polygon(poly, lat, lon) -> bool:
    """Even-odd test on the plate carrée plane, longitudes unwrapped around the first corner."""
    ref = poly[0]["lon"]
    x, y = _unwrap(lon, ref), lat
    inside = False
    j = len(poly) - 1
    for i in range(len(poly)):
        ax, ay = _unwrap(poly[i]["lon"], ref), poly[i]["lat"]
        bx, by = _unwrap(poly[j]["lon"], ref), poly[j]["lat"]
        if (ay > y) != (by > y) and x < ax + ((y - ay) * (bx - ax)) / (by - ay):
            inside = not inside
        j = i
    return inside


def _edge_distance(poly, lat, lon) -> float:
    """Meters to the nearest edge on a flat map centred on the location (x scaled by cos(lat))."""
    ref = poly[0]["lon"]
    kx = math.radians(1) * R * math.cos(math.radians(lat))
    ky = math.radians(1) * R
    px, py = _unwrap(lon, ref) * kx, lat * ky
    best = math.inf
    j = len(poly) - 1
    for i in range(len(poly)):
        ax, ay = _unwrap(poly[i]["lon"], ref) * kx - px, poly[i]["lat"] * ky - py
        bx, by = _unwrap(poly[j]["lon"], ref) * kx - px, poly[j]["lat"] * ky - py
        dx, dy = bx - ax, by - ay
        length = dx * dx + dy * dy
        t = 0 if length == 0 else max(0, min(1, -(ax * dx + ay * dy) / length))
        best = min(best, math.hypot(ax + t * dx, ay + t * dy))
        j = i
    return best


def area_matches(area, lat, lon, slack) -> bool:
    """Circle: distance + slack ≤ radius. Polygon: inside and at least ``slack`` meters from every edge."""
    if not is_polygon(area):
        return distance_meters(area, {"lat": lat, "lon": lon}) + slack <= area["radius_m"]
    if not _inside_polygon(area["polygon"], lat, lon):
        return False
    return slack == 0 or _edge_distance(area["polygon"], lat, lon) >= slack
