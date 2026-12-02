package dbaverify

import "regexp"

// Organisation requirements (spec/evaluation.md §3.6a): require.github, require.entra,
// require.google, require.claude_org and require.openai_org. Only devicebasedauth.org knows
// memberships, so online it passes them as Context.Memberships; offline a grant with one is
// online-only unless the presented confirmation carries "orgs": true.

type orgMember struct {
	key     string
	pattern *regexp.Regexp
	what    string
}

type orgSpec struct{ org, group, role *orgMember }

var (
	orgDigits            = regexp.MustCompile(`^[1-9][0-9]{0,19}$`)
	orgUUID              = regexp.MustCompile(`^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$`)
	chatgptWorkspaceID   = regexp.MustCompile(`^[A-Za-z0-9._-]{4,128}$`)
	// OrgRequireKeys are the require members that name an organisation, in evaluation order.
	OrgRequireKeys = []string{"github", "entra", "google", "claude_org", "openai_org"}
	orgSpecs       = map[string]orgSpec{
		"github":     {&orgMember{"org_id", orgDigits, "the numeric organisation id, as a string"}, &orgMember{"team_id", orgDigits, "the numeric team id, as a string"}, &orgMember{"role", regexp.MustCompile(`^admin$`), `"admin"`}},
		"entra":      {&orgMember{"tenant_id", orgUUID, "the tenant id (a lowercase GUID)"}, &orgMember{"group_id", orgUUID, "the group object id (a lowercase GUID)"}, &orgMember{"role", regexp.MustCompile(`^[A-Za-z0-9._-]{1,100}$`), "an app role value"}},
		"google":     {&orgMember{"customer_id", regexp.MustCompile(`^C[0-9a-z]{5,20}$`), "the Workspace customer id (C…)"}, &orgMember{"group_id", regexp.MustCompile(`^[0-9a-z]{6,40}$`), "the group id"}, nil},
		"claude_org": {&orgMember{"org_id", orgUUID, "the Claude organisation id (a lowercase UUID)"}, nil, nil},
		"openai_org": {&orgMember{"org_id", regexp.MustCompile(`^org-[A-Za-z0-9]{8,64}$`), "the OpenAI organisation id (org-…)"}, nil, nil},
	}
)

func init() {
	for _, k := range OrgRequireKeys {
		requireKeys[k] = true
	}
	requireKeys["chatgpt_workspace"] = true
}

// OrgRequirement is one organisation requirement of a grant, normalised.
type OrgRequirement struct {
	Provider string `json:"provider"`
	Org      string `json:"org"`
	Group    string `json:"group,omitempty"`
	Role     string `json:"role,omitempty"`
}

func (s orgSpec) members() []*orgMember {
	out := []*orgMember{s.org}
	for _, m := range []*orgMember{s.group, s.role} {
		if m != nil {
			out = append(out, m)
		}
	}
	return out
}

// validateOrgRequirements appends the errors of a require object's organisation requirements.
func validateOrgRequirements(require any, path string, errs *[]string) {
	for _, provider := range OrgRequireKeys {
		value, ok := get(require, provider)
		if !ok {
			continue
		}
		where := path + "." + provider
		obj, isObj := asObject(value)
		if !isObj {
			*errs = append(*errs, where+" must be an object")
			continue
		}
		spec := orgSpecs[provider]
		for _, key := range obj.Keys() {
			known := false
			for _, m := range spec.members() {
				known = known || m.key == key
			}
			if !known {
				*errs = append(*errs, where+"."+key+" is not a known member")
			}
		}
		if _, has := obj.Get(spec.org.key); !has {
			*errs = append(*errs, where+"."+spec.org.key+" is required")
		}
		for _, m := range spec.members() {
			if v, has := obj.Get(m.key); has {
				if s, isString := v.(string); !isString || !m.pattern.MatchString(s) {
					*errs = append(*errs, where+"."+m.key+" must be "+m.what)
				}
			}
		}
	}
}

// OrgRequirements lists a valid grant's organisation requirements.
func OrgRequirements(require any) []OrgRequirement {
	out := []OrgRequirement{}
	for _, provider := range OrgRequireKeys {
		value, _ := get(require, provider)
		if _, isObj := asObject(value); !isObj {
			continue
		}
		spec := orgSpecs[provider]
		r := OrgRequirement{Provider: provider, Org: strMember(value, spec.org.key)}
		if spec.group != nil {
			r.Group = strMember(value, spec.group.key)
		}
		if spec.role != nil {
			r.Role = strMember(value, spec.role.key)
		}
		out = append(out, r)
	}
	return out
}

func strMember(v any, key string) string { x, _ := get(v, key); s, _ := x.(string); return s }

// MembershipSatisfies reports whether a membership record ({provider, org, group?, role?, member})
// satisfies a requirement.
func MembershipSatisfies(record any, r OrgRequirement) bool {
	member, _ := get(record, "member")
	group, hasGroup := get(record, "group")
	if !strictEqual(member, true) || strMember(record, "provider") != r.Provider || strMember(record, "org") != r.Org {
		return false
	}
	if r.Group == "" {
		if hasGroup && group != nil {
			return false
		}
	} else if !strictEqual(group, r.Group) {
		return false
	}
	return r.Role == "" || strMember(record, "role") == r.Role
}

// checkOrgRequirements adds org_membership_required (online) and returns the requirements left
// for devicebasedauth.org to check (none when an orgs confirmation covers them).
func checkOrgRequirements(require any, ctx Context, reasons *[]string) []OrgRequirement {
	required := OrgRequirements(require)
	if len(required) == 0 {
		return nil
	}
	c := ctx.Confirmation
	orgs, _ := get(c, "orgs")
	iat, _ := get(c, "iat")
	exp, _ := get(c, "exp")
	if strictEqual(orgs, true) && isSafeInteger(iat) && isSafeInteger(exp) && float64(ctx.Now+confirmationSkew) >= iat.(float64) && float64(ctx.Now-confirmationSkew) < exp.(float64) {
		return nil
	}
	if ctx.Online {
		list, _ := ctx.Memberships.([]any)
		for _, r := range required {
			found := false
			for _, m := range list {
				found = found || MembershipSatisfies(m, r)
			}
			if !found {
				*reasons = append(*reasons, "org_membership_required")
				break
			}
		}
	}
	return required
}

// validateWorkspaceRequirement validates require.chatgpt_workspace (OA10 §13.2).
func validateWorkspaceRequirement(require any, path string, errs *[]string) {
	v, ok := get(require, "chatgpt_workspace")
	if !ok {
		return
	}
	if s, isString := v.(string); !isString || !chatgptWorkspaceID.MatchString(s) {
		*errs = append(*errs, path+".chatgpt_workspace must be a ChatGPT workspace id (4–128 characters)")
	}
}

// checkWorkspaceRequirement checks require.chatgpt_workspace offline against ctx.ChatgptWorkspace.
func checkWorkspaceRequirement(require any, ctx Context, reasons *[]string) {
	want, ok := get(require, "chatgpt_workspace")
	if !ok {
		return
	}
	if !strictEqual(ctx.ChatgptWorkspace, want) {
		*reasons = append(*reasons, "chatgpt_workspace_required")
	}
}
