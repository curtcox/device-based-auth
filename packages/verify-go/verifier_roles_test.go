package dbaverify

import (
	"context"
	"fmt"
	"reflect"
	"strings"
	"testing"
)

// Roles (spec/roles.md): fetched beside the credential's status list, checked and cached.

const goRoleID = "role_PORTALTEAM01"

var goLaptop, goPhone = "dk_" + strings.Repeat("L", 43), "dk_" + strings.Repeat("P", 43)

func serveRole(t *testing.T, env *testEnv, max int, members ...any) {
	t.Helper()
	uri := strings.Split(testStatusURI, "/lists/")[0] + "/roles/" + goRoleID
	payload := NewObject("iss", DefaultIssuer, "sub", uri, "id", goRoleID, "ver", 1, "iat", env.now, "exp", env.now+86400, "max_members", max, "members", members)
	jwt, err := SignJWS(NewObject("typ", RoleTyp, "kid", env.signer.Kid), payload, env.signer.Key)
	if err != nil {
		t.Fatal(err)
	}
	env.fetcher.set(uri, 200, jwt)
}

func TestVerifierFetchesRoles(t *testing.T) {
	env := newTestEnv(t)
	serveRole(t, env, 1, goLaptop)
	cred := env.credential(fmt.Sprintf(`[{"actions":["hashbin:content:write"],"resources":["role:%s"]}]`, goRoleID), 5, CredentialTyp)
	decide := func(v *Verifier, resource string) *Decision {
		p, err := CreateProof(ProofParams{Key: env.device, Method: "POST", URL: testURL + "?draft=1", Credential: cred, Now: env.now})
		if err != nil {
			t.Fatal(err)
		}
		return mustDecide(t, v, deviceRequest(cred, p), Check{Action: "hashbin:content:write", Resource: resource})
	}
	v := env.verifier(nil)
	if d := decide(v, "device:"+goLaptop); !d.Allow {
		t.Fatalf("a member was refused: %+v", d)
	}
	if d := decide(v, "device:"+goPhone); d.Allow || !reflect.DeepEqual(d.Reasons, [][]string{{"resource_not_granted"}}) {
		t.Fatalf("a device outside the role: %+v", d)
	}
	off := env.verifier(func(o *Options) { o.DisableNamedLists = true })
	if d := decide(off, "device:"+goLaptop); d.Allow || !reflect.DeepEqual(d.Reasons, [][]string{{"resource_not_granted", "role_unavailable:" + goRoleID}}) {
		t.Fatalf("an unread role: %+v", d)
	}
	c, err := v.Verify(context.Background(), cred, CredentialTyp)
	if err != nil {
		t.Fatal(err)
	}
	if r := v.ReadRole(context.Background(), goRoleID, c); r == nil || r.MaxMembers != 1 || !reflect.DeepEqual(r.Members, []string{goLaptop}) {
		t.Fatalf("ReadRole: %+v", r)
	}
	if r := v.ReadRole(context.Background(), "role_x", c); r != nil {
		t.Fatalf("a bad id: %+v", r)
	}
}
