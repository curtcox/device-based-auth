package dbaverify

// IsWorkload reports whether a verified credential is a workload's (spec/credential.md §6c): it
// carries the issuer's "wl" claim, or names its device kind "workload". Sites that reserve actions
// for people refuse these (Options.RefuseWorkloads).
func IsWorkload(payload *Object) bool {
	if payload == nil {
		return false
	}
	if wl, has := payload.Get("wl"); has {
		if _, ok := asObject(wl); ok {
			return true
		}
	}
	device, _ := payload.Get("device")
	kind, _ := get(device, "kind")
	return kind == "workload"
}
