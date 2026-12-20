package dbaverify

import (
	"context"
	"fmt"
	"regexp"
	"strings"
)

// Roles (spec/roles.md; port of packages/verify/src/roles.js): named sets of devices, published signed.

// RoleTyp is the JWS type of a published role; RoleMaxMembers the most devices one may hold.
const (
	RoleTyp        = "dba-role+jwt"
	RoleMaxMembers = 1000
)

var (
	// RoleIDPattern is a role's id, named in grants and messages as role:<id>.
	RoleIDPattern = regexp.MustCompile(`^role_[A-Za-z0-9]{8,64}$`)
	listPath      = regexp.MustCompile(`/lists/[^/]+$`)
)

// RoleErrors returns the errors in a role's body (max_members, members); none for a valid one.
func RoleErrors(body any) []string {
	max, _ := get(body, "max_members")
	if !isSafeInteger(max) || max.(float64) < 1 || max.(float64) > RoleMaxMembers {
		return []string{fmt.Sprintf("max_members must be 1 to %d", RoleMaxMembers)}
	}
	raw, _ := get(body, "members")
	most := int64(max.(float64))
	members, ok := raw.([]any)
	if !ok {
		return []string{"members must list device key ids (dk_…)"}
	}
	seen := map[string]bool{}
	for _, m := range members {
		dk, isString := m.(string)
		if !isString || !deviceKeyID.MatchString(dk) {
			return []string{"members must list device key ids (dk_…)"}
		}
		seen[dk] = true
	}
	if len(seen) != len(members) {
		return []string{"members names a device twice"}
	}
	if int64(len(members)) > most {
		return []string{fmt.Sprintf("members lists %d devices; max_members is %d", len(members), most)}
	}
	return nil
}

// roleIDOf is the role id in role:<id>, or "".
func roleIDOf(name any) string {
	s, _ := name.(string)
	if id := strings.TrimPrefix(s, "role:"); id != s && RoleIDPattern.MatchString(id) {
		return id
	}
	return ""
}

// roleURI is where the issuer of a verified credential publishes a role: beside its status list.
func roleURI(payload *Object, id string) string {
	status, _ := payload.Get("status")
	list, _ := get(status, "status_list")
	raw, _ := get(list, "uri")
	uri, _ := raw.(string)
	at := listPath.FindStringIndex(uri)
	if at == nil {
		return ""
	}
	return uri[:at[0]] + "/roles/" + id
}

// GrantRoles returns the roles a credential's grants name in resources, at most 8.
func GrantRoles(payload *Object) []ListRef {
	raw, _ := payload.Get("grants")
	grants, _ := normalizeGo(raw).([]any)
	seen, out := map[string]bool{}, []ListRef{}
	for _, g := range grants {
		rs, _ := get(normalizeGo(g), "resources")
		resources, _ := rs.([]any)
		for _, r := range resources {
			id := roleIDOf(r)
			if id == "" || seen[id] || len(seen) == 8 {
				continue
			}
			seen[id] = true
			if uri := roleURI(payload, id); uri != "" {
				out = append(out, ListRef{ID: id, URI: uri})
			}
		}
	}
	return out
}

func heldRole(roles any, id string) any {
	return heldList(roles, id, func(v any) bool { return len(RoleErrors(v)) == 0 })
}

// roleCovers reports whether the pattern role:<id> covers this resource, a device holding the role.
func roleCovers(pattern, resource string, roles any) bool {
	id := roleIDOf(pattern)
	if id == "" || !strings.HasPrefix(resource, "device:") {
		return false
	}
	members, _ := get(heldRole(roles, id), "members")
	list, _ := members.([]any)
	for _, m := range list {
		if m == resource[len("device:"):] {
			return true
		}
	}
	return false
}

// unavailableRoles are the reasons for roles a device resource was checked against that could not be consulted.
func unavailableRoles(patterns []any, resource string, roles any) []string {
	out, seen := []string{}, map[string]bool{}
	for _, p := range patterns {
		id := roleIDOf(p)
		if id == "" || seen[id] || !strings.HasPrefix(resource, "device:") || heldRole(roles, id) != nil {
			continue
		}
		seen[id] = true
		out = append(out, "role_unavailable:"+id)
	}
	return out
}

func roleBody(p *Object) map[string]any {
	if len(RoleErrors(p)) > 0 {
		return nil
	}
	max, _ := p.Get("max_members")
	members, _ := p.Get("members")
	ver, _ := p.Get("ver")
	return map[string]any{"max_members": max, "members": members, "ver": ver}
}

// Role is the devices holding a role.
type Role struct {
	MaxMembers int64
	Members    []string // device key ids (dk_…)
}

// ReadRole returns the devices holding a role, or nil when it cannot be read. cred is any verified
// credential from the role's issuer.
func (v *Verifier) ReadRole(ctx context.Context, id string, cred *Credential) *Role {
	uri := ""
	if v.roles != nil && RoleIDPattern.MatchString(id) {
		uri = roleURI(cred.Payload, id)
	}
	if uri == "" {
		return nil
	}
	held := heldRole(normalizeDeep(v.roles.ResolveAll(ctx, []ListRef{{ID: id, URI: uri}})), id)
	if held == nil {
		return nil
	}
	max, _ := get(held, "max_members")
	raw, _ := get(held, "members")
	role := &Role{MaxMembers: int64(max.(float64)), Members: []string{}}
	for _, m := range raw.([]any) {
		role.Members = append(role.Members, m.(string))
	}
	return role
}
