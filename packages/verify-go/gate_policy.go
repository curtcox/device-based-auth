package dbaverify

// Audience gate policies, spec/evaluation.md §3.8 (port of packages/verify/src/gate-policy.js).

// policyRequirements is the most separate requirements a policy's "all" may have.
const policyRequirements = 3

var requirementKeys = map[string]bool{"kinds": true, "approvals": true, "people": true, "min_wait_s": true, "others_only": true}

// gateFact is what the context says about a gate id: its entry in Gates, else its kind in GateKinds.
func gateFact(ctx Context, id string) any {
	if id == "owner" {
		return map[string]any{"kind": "owner"}
	}
	if fact, ok := get(ctx.Gates, id); ok && fact != nil {
		return fact
	}
	kind, _ := get(ctx.GateKinds, id)
	return map[string]any{"kind": kind}
}

// gateCount is a number a gate has, or what a gate without one counts as.
func gateCount(gate any, key string, otherwise float64) float64 {
	if v, _ := get(gate, key); isSafeInteger(v) {
		return v.(float64)
	}
	return otherwise
}

func reaches(wanted any, key string, has float64) bool {
	v, given := get(wanted, key)
	return !given || (isSafeInteger(v) && has >= v.(float64))
}

// readableRequirement: one that cannot be read in full is met by nothing, since skipping an
// unknown member would weaken it.
func readableRequirement(wanted any) bool {
	o, ok := asObject(wanted)
	if !ok {
		return false
	}
	for _, key := range o.Keys() {
		if !requirementKeys[key] {
			return false
		}
	}
	kinds, _ := o.Get("kinds")
	if _, listed := kinds.([]any); !listed {
		return false
	}
	if others, given := o.Get("others_only"); given {
		_, ok = others.(bool)
	}
	return ok
}

func gateMeets(gate any, entry GateEntry, wanted any) bool {
	kind, _ := get(gate, "kind")
	kinds, _ := get(wanted, "kinds")
	if _, isString := kind.(string); !isString || !listIncludes(kinds, kind) {
		return false
	}
	wait := max(float64(entry.MinWaitS), gateCount(gate, "min_wait_s", 0))
	others, _ := get(wanted, "others_only")
	votes, _ := get(gate, "owner_votes")
	return reaches(wanted, "approvals", gateCount(gate, "approvals", 1)) && reaches(wanted, "people", gateCount(gate, "people", 0)) &&
		reaches(wanted, "min_wait_s", wait) && (!strictEqual(others, true) || strictEqual(votes, false))
}

// assignEntries finds an entry for each requirement, no two with a gate in common (used holds the
// gates taken), trying every choice. Every gate of an entry must do, since any of them may be the
// one that answers.
func assignEntries(required []any, entries []GateEntry, used map[string]bool, ctx Context) bool {
	if len(required) == 0 {
		return true
	}
	for _, entry := range entries {
		meets := readableRequirement(required[0])
		for _, id := range entry.Any {
			meets = meets && !used[id] && gateMeets(gateFact(ctx, id), entry, required[0])
		}
		if !meets {
			continue
		}
		for _, id := range entry.Any {
			used[id] = true
		}
		if assignEntries(required[1:], entries, used, ctx) {
			return true
		}
		for _, id := range entry.Any {
			delete(used, id)
		}
	}
	return false
}

// holdsToGatePolicy says whether gate entries meet a policy that requires gates.
func holdsToGatePolicy(entries []GateEntry, policy any, ctx Context) bool {
	if all, given := get(policy, "all"); given {
		required, _ := all.([]any)
		return len(required) >= 1 && len(required) <= policyRequirements && assignEntries(required, entries, map[string]bool{}, ctx)
	}
	kinds, _ := get(policy, "kinds")
	_, listed := kinds.([]any)
	for _, entry := range entries {
		ok := true
		for _, id := range entry.Any {
			kind, _ := get(gateFact(ctx, id), "kind")
			_, isString := kind.(string)
			ok = ok && isString && (!listed || listIncludes(kinds, kind))
		}
		if ok {
			return true
		}
	}
	return false
}
