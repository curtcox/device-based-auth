package dbaverify

import (
	"fmt"
	"regexp"
)

// Named area and hours lists (port of packages/verify/src/named-lists.js; done/named_area_lists.md).

var (
	// AreaListIDPattern and HoursListIDPattern are the ids grants name in where.lists and when.lists.
	AreaListIDPattern  = regexp.MustCompile(`^arl_[A-Za-z0-9]{8,64}$`)
	HoursListIDPattern = regexp.MustCompile(`^hrl_[A-Za-z0-9]{8,64}$`)
	refKeys            = keySet("id", "uri")
)

// AreaListTyp and HoursListTyp are the JWS types of published lists.
const (
	AreaListTyp  = "dba-areas+jwt"
	HoursListTyp = "dba-hours+jwt"
)

// NamedListLimits: a grant names 1–8 lists of each kind; an area list holds 1–256 areas with at
// most 2,048 polygon corners; an hours list holds 1–64 windows.
var NamedListLimits = struct{ Refs, Areas, ListCorners, Windows int }{8, 256, 2048, 64}

// validateListRefs checks where.lists (kind "area") or when.lists (kind "hours").
func validateListRefs(value any, kind string, path string, errs *[]string) {
	pattern, prefix := AreaListIDPattern, "arl_"
	if kind != "area" {
		pattern, prefix = HoursListIDPattern, "hrl_"
	}
	list, isList := value.([]any)
	if !isList || len(list) == 0 || len(list) > NamedListLimits.Refs {
		*errs = append(*errs, fmt.Sprintf("%s must be a list of 1–%d lists", path, NamedListLimits.Refs))
		return
	}
	ids := map[string]bool{}
	for i, ref := range list {
		o, isObj := asObject(ref)
		ok := isObj
		if isObj {
			for _, k := range o.Keys() {
				if !refKeys[k] {
					ok = false
				}
			}
		}
		id, _ := get(ref, "id")
		uri, _ := get(ref, "uri")
		idS, okID := id.(string)
		uriS, okURI := uri.(string)
		ok = ok && okID && pattern.MatchString(idS) && okURI && jsLength(uriS) <= NetLimits.URILength && listURIPattern.MatchString(uriS)
		if !ok {
			*errs = append(*errs, fmt.Sprintf(`%s[%d] must be { id: "%s…", uri: "https://…" }`, path, i, prefix))
			continue
		}
		if ids[idS] {
			*errs = append(*errs, fmt.Sprintf("%s names %s twice", path, idS))
		}
		ids[idS] = true
	}
}

// AreaListErrors lists what is wrong with an area list's body (areas); none for a valid one.
func AreaListErrors(body any) []string {
	errs := []string{}
	areas, _ := get(body, "areas")
	list, isList := areas.([]any)
	if !isList || len(list) == 0 || len(list) > NamedListLimits.Areas {
		return append(errs, fmt.Sprintf("areas must be a list of 1–%d areas", NamedListLimits.Areas))
	}
	validateAreas(list, "areas", &errs, NamedListLimits.ListCorners)
	return errs
}

// HoursListErrors lists what is wrong with an hours list's body (tz, windows); none for a valid one.
func HoursListErrors(body any) []string {
	errs := []string{}
	tz, _ := get(body, "tz")
	if _, valid := loadZone(tz); !valid {
		errs = append(errs, "tz must be an IANA time zone")
	}
	windows, _ := get(body, "windows")
	validateWindows(windows, "windows", &errs, NamedListLimits.Windows)
	return errs
}

func heldList(lists any, id any, valid func(any) bool) any {
	idS, ok := id.(string)
	if !ok {
		return nil
	}
	v, present := get(lists, idS)
	if _, isObj := asObject(v); !present || !isObj || !valid(v) {
		return nil
	}
	return v
}

func heldAreaList(ctx Context, id any) any {
	return heldList(ctx.AreaLists, id, func(v any) bool { return len(AreaListErrors(v)) == 0 })
}

func heldHoursList(ctx Context, id any) any {
	return heldList(ctx.HoursLists, id, func(v any) bool { return len(HoursListErrors(v)) == 0 })
}

func refIDs(refs any) []any {
	list, _ := refs.([]any)
	ids := make([]any, 0, len(list))
	for _, r := range list {
		id, _ := get(r, "id")
		ids = append(ids, id)
	}
	return ids
}

// areaListsMatch reports whether the location matches an area of an available listed area list.
func areaListsMatch(refs any, ctx Context, lat, lon, slack float64) bool {
	for _, id := range refIDs(refs) {
		if held := heldAreaList(ctx, id); held != nil {
			areas, _ := get(held, "areas")
			for _, a := range areas.([]any) {
				if areaMatches(a, lat, lon, slack) {
					return true
				}
			}
		}
	}
	return false
}

// hoursListsMatch reports whether now is inside a window of an available listed hours list.
func hoursListsMatch(refs any, ctx Context, now int64) bool {
	for _, id := range refIDs(refs) {
		if held := heldHoursList(ctx, id); held != nil {
			tz, _ := get(held, "tz")
			zone, _ := loadZone(tz)
			local := LocalTimeAt(now, zone)
			windows, _ := get(held, "windows")
			for _, w := range windows.([]any) {
				if inWindow(w, local) {
					return true
				}
			}
		}
	}
	return false
}

func unavailableAreaLists(refs any, ctx Context) []string {
	out := []string{}
	for _, id := range refIDs(refs) {
		if heldAreaList(ctx, id) == nil {
			out = append(out, fmt.Sprintf("area_list_unavailable:%v", id))
		}
	}
	return out
}

func unavailableHoursLists(refs any, ctx Context) []string {
	out := []string{}
	for _, id := range refIDs(refs) {
		if heldHoursList(ctx, id) == nil {
			out = append(out, fmt.Sprintf("hours_list_unavailable:%v", id))
		}
	}
	return out
}

// GrantNamedLists returns every list of a kind ("area" or "hours") the grants name, once each.
func GrantNamedLists(grants any, kind string) []ListRef {
	member := "where"
	if kind != "area" {
		member = "when"
	}
	seen := map[string]bool{}
	out := []ListRef{}
	list, _ := normalizeGo(grants).([]any)
	for _, g := range list {
		parent, _ := get(normalizeGo(g), member)
		lists, _ := get(parent, "lists")
		refs, _ := lists.([]any)
		for _, r := range refs {
			id, _ := get(r, "id")
			uri, _ := get(r, "uri")
			idS, okID := id.(string)
			uriS, okURI := uri.(string)
			if okID && okURI && !seen[idS] {
				seen[idS] = true
				out = append(out, ListRef{ID: idS, URI: uriS})
			}
		}
	}
	return out
}

// GrantsUseNamedLists reports whether a grant has where.lists or when.lists (vocabulary 2).
func GrantsUseNamedLists(grants any) bool {
	list, _ := normalizeGo(grants).([]any)
	for _, g := range list {
		for _, member := range []string{"where", "when"} {
			parent, _ := get(normalizeGo(g), member)
			if _, isObj := asObject(parent); isObj {
				if _, ok := get(parent, "lists"); ok {
					return true
				}
			}
		}
	}
	return false
}

// areaBody is what a verifier keeps of a live area list ({areas, ver}), or nil when not valid.
func areaBody(p *Object) map[string]any {
	if len(AreaListErrors(p)) > 0 {
		return nil
	}
	areas, _ := p.Get("areas")
	ver, _ := p.Get("ver")
	return map[string]any{"areas": areas, "ver": ver}
}

// hoursBody is what a verifier keeps of a live hours list ({tz, windows, ver}), or nil.
func hoursBody(p *Object) map[string]any {
	if len(HoursListErrors(p)) > 0 {
		return nil
	}
	tz, _ := p.Get("tz")
	windows, _ := p.Get("windows")
	ver, _ := p.Get("ver")
	return map[string]any{"tz": tz, "windows": windows, "ver": ver}
}
