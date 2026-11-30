package dbaverify

import "strings"

// Subject claims (spec/credential.md §3b): a grant with require.subject: ["github", …] asks that
// the credential carry the owner's linked identity at that vendor as sub_<provider>; a credential
// carries such a claim if and only if a grant asks for it.

// SubjectProviders are the providers a grant may ask for, in the order claims are checked.
var SubjectProviders = []string{"github", "microsoft", "google", "anthropic", "openai"}

const (
	maxSubjectMember  = 255
	maxSubjectMembers = 8
)

func init() { requireKeys["subject"] = true }

func shortString(v any) bool {
	s, ok := v.(string)
	return ok && jsLength(s) >= 1 && jsLength(s) <= maxSubjectMember
}

// validateSubjectRequirement appends the errors of a grant's require.subject.
func validateSubjectRequirement(require any, path string, errs *[]string) {
	value, ok := get(require, "subject")
	if !ok {
		return
	}
	list, isList := value.([]any)
	valid := isList && len(list) >= 1
	seen := map[string]bool{}
	for _, p := range list {
		s, isString := p.(string)
		if !isString || !contains(SubjectProviders, s) || seen[s] {
			valid = false
			break
		}
		seen[s] = true
	}
	if !valid {
		*errs = append(*errs, path+".subject must list distinct providers from "+strings.Join(SubjectProviders, ", "))
	}
}

// RequestedSubjects lists the providers any of these grants ask for, in SubjectProviders order.
func RequestedSubjects(grants any) []string {
	asked := map[string]bool{}
	list, _ := normalizeGo(grants).([]any)
	for _, g := range list {
		require, _ := get(g, "require")
		subject, _ := get(require, "subject")
		names, _ := subject.([]any)
		for _, p := range names {
			if s, ok := p.(string); ok {
				asked[s] = true
			}
		}
	}
	out := []string{}
	for _, p := range SubjectProviders {
		if asked[p] {
			out = append(out, p)
		}
	}
	return out
}

// validateSubjectClaims appends structural errors of a payload's sub_<provider> claims.
func validateSubjectClaims(payload *Object, errs *[]string) {
	grants, _ := payload.Get("grants")
	asked := RequestedSubjects(grants)
	for _, provider := range SubjectProviders {
		key := "sub_" + provider
		claim, present := payload.Get(key)
		if !contains(asked, provider) {
			if present {
				*errs = append(*errs, key+" is present but no grant asks for it")
			}
			continue
		}
		obj, isObject := asObject(claim)
		valid := isObject && obj.Len() <= maxSubjectMembers
		if valid {
			instance, _ := obj.Get("instance")
			id, _ := obj.Get("id")
			valid = shortString(instance) && shortString(id)
			for _, k := range obj.Keys() {
				if v, _ := obj.Get(k); !shortString(v) {
					valid = false
				}
			}
		}
		if !valid {
			*errs = append(*errs, key+" is missing or malformed")
		}
	}
}

// SubjectClaims returns the sub_<provider> claims a verified payload's grants ask for, by provider.
func SubjectClaims(payload *Object) map[string]*Object {
	out := map[string]*Object{}
	if payload == nil {
		return out
	}
	grants, _ := payload.Get("grants")
	for _, p := range RequestedSubjects(grants) {
		if claim, ok := payload.Get("sub_" + p); ok {
			if obj, isObject := asObject(claim); isObject {
				out[p] = obj
			}
		}
	}
	return out
}
