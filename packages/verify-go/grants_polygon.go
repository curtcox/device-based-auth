package dbaverify

import (
	"fmt"
	"math"
)

// Polygon areas in where.areas (port of packages/verify/src/places.js, spec/evaluation.md §3.4).

// AreaLimits bounds polygons: 3–64 corners each, at most 256 corners across a grant's polygons.
var AreaLimits = struct{ Corners, GrantCorners int }{64, 256}

var (
	polygonKeys = keySet("polygon")
	cornerKeys  = keySet("lat", "lon")
)

const earthRadius = 6371008.8

// isPolygon reports whether an area entry is a polygon (it is then validated as one).
func isPolygon(area any) bool {
	if _, isObj := asObject(area); !isObj {
		return false
	}
	_, ok := get(area, "polygon")
	return ok
}

// unwrap moves a longitude by whole turns into [ref − 180, ref + 180), so polygons may cross the
// antimeridian.
func unwrap(lon, ref float64) float64 { return lon - 360*math.Floor((lon-ref+180)/360) }

func checkLatLon(p any, path string, errs *[]string) {
	lat, _ := get(p, "lat")
	lon, _ := get(p, "lon")
	if !(isFinite(lat) && lat.(float64) >= -90 && lat.(float64) <= 90) {
		*errs = append(*errs, path+".lat must be between -90 and 90")
	}
	if !(isFinite(lon) && lon.(float64) >= -180 && lon.(float64) <= 180) {
		*errs = append(*errs, path+".lon must be between -180 and 180")
	}
}

// validateAreas checks where.areas, already known to be a list of the right length.
func validateAreas(list []any, path string, errs *[]string) {
	corners := 0
	for i, a := range list {
		ap := fmt.Sprintf("%s[%d]", path, i)
		if !isPolygon(a) {
			if !checkKeys(a, areaKeys, ap, errs) {
				continue
			}
			checkLatLon(a, ap, errs)
			radius, _ := get(a, "radius_m")
			if !(isFinite(radius) && radius.(float64) >= 10 && radius.(float64) <= 20037508) {
				*errs = append(*errs, ap+".radius_m must be between 10 and 20,037,508")
			}
			continue
		}
		if !checkKeys(a, polygonKeys, ap, errs) {
			continue
		}
		raw, _ := get(a, "polygon")
		poly, isList := raw.([]any)
		if !isList || len(poly) < 3 || len(poly) > AreaLimits.Corners {
			*errs = append(*errs, fmt.Sprintf("%s.polygon must be a list of 3–%d corners", ap, AreaLimits.Corners))
			continue
		}
		corners += len(poly)
		valid := true
		for j, p := range poly {
			before := len(*errs)
			cp := fmt.Sprintf("%s.polygon[%d]", ap, j)
			if checkKeys(p, cornerKeys, cp, errs) {
				checkLatLon(p, cp, errs)
			}
			if len(*errs) != before {
				valid = false
			}
		}
		if !valid {
			continue
		}
		pts := corners2(poly)
		lo, hi := math.Inf(1), math.Inf(-1)
		for _, p := range pts {
			x := unwrap(p[1], pts[0][1])
			lo, hi = math.Min(lo, x), math.Max(hi, x)
		}
		if hi-lo >= 180 {
			*errs = append(*errs, ap+".polygon must span less than 180° of longitude")
		}
	}
	if corners > AreaLimits.GrantCorners {
		*errs = append(*errs, fmt.Sprintf("%s may have at most %d polygon corners in all", path, AreaLimits.GrantCorners))
	}
}

// corners2 reads a validated polygon as [lat, lon] pairs.
func corners2(poly []any) [][2]float64 {
	out := make([][2]float64, len(poly))
	for i, p := range poly {
		lat, _ := get(p, "lat")
		lon, _ := get(p, "lon")
		out[i] = [2]float64{lat.(float64), lon.(float64)}
	}
	return out
}

// insidePolygon is the even-odd test on the plate carrée plane, longitudes unwrapped around the
// first corner.
func insidePolygon(poly [][2]float64, lat, lon float64) bool {
	ref := poly[0][1]
	x, y := unwrap(lon, ref), lat
	inside := false
	for i, j := 0, len(poly)-1; i < len(poly); j, i = i, i+1 {
		ax, ay := unwrap(poly[i][1], ref), poly[i][0]
		bx, by := unwrap(poly[j][1], ref), poly[j][0]
		if (ay > y) != (by > y) && x < ax+((y-ay)*(bx-ax))/(by-ay) {
			inside = !inside
		}
	}
	return inside
}

// edgeDistance is the distance in meters to the nearest edge on a flat map centred on the
// location (x scaled by the cosine of its latitude).
func edgeDistance(poly [][2]float64, lat, lon float64) float64 {
	rad := func(d float64) float64 { return d * math.Pi / 180 }
	ref := poly[0][1]
	kx := rad(1) * earthRadius * math.Cos(rad(lat))
	ky := rad(1) * earthRadius
	px, py := unwrap(lon, ref)*kx, lat*ky
	best := math.Inf(1)
	for i, j := 0, len(poly)-1; i < len(poly); j, i = i, i+1 {
		ax, ay := unwrap(poly[i][1], ref)*kx-px, poly[i][0]*ky-py
		bx, by := unwrap(poly[j][1], ref)*kx-px, poly[j][0]*ky-py
		dx, dy := bx-ax, by-ay
		length := dx*dx + dy*dy
		t := 0.0
		if length != 0 {
			t = math.Max(0, math.Min(1, -(ax*dx+ay*dy)/length))
		}
		best = math.Min(best, math.Hypot(ax+t*dx, ay+t*dy))
	}
	return best
}

// areaMatches checks one area of a valid grant. A circle needs distance + slack ≤ radius; a
// polygon needs the location inside and at least slack meters from every edge.
func areaMatches(area any, lat, lon, slack float64) bool {
	if !isPolygon(area) {
		alat, _ := get(area, "lat")
		alon, _ := get(area, "lon")
		radius, _ := get(area, "radius_m")
		return DistanceMeters(alat.(float64), alon.(float64), lat, lon)+slack <= radius.(float64)
	}
	raw, _ := get(area, "polygon")
	poly := corners2(raw.([]any))
	if !insidePolygon(poly, lat, lon) {
		return false
	}
	return slack == 0 || edgeDistance(poly, lat, lon) >= slack
}

// GrantsUsePolygons reports whether a grant's where.areas holds a polygon.
func GrantsUsePolygons(grants any) bool {
	list, _ := normalizeGo(grants).([]any)
	for _, g := range list {
		where, _ := get(normalizeGo(g), "where")
		areas, _ := get(where, "areas")
		entries, _ := areas.([]any)
		for _, a := range entries {
			if isPolygon(a) {
				return true
			}
		}
	}
	return false
}
