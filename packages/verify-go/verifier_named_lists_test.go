package dbaverify

import (
	"fmt"
	"strings"
	"testing"
)

// Named area and hours lists (spec/lists.md §2): fetched, checked and cached as address lists are.

const (
	goAreaID  = "arl_GOAREAS0001"
	goAreaURI = "https://status.devicebasedauth.org/v1/areas/" + goAreaID
)

func serveAreaList(t *testing.T, env *testEnv, typ string, areas any) {
	t.Helper()
	payload := NewObject("iss", DefaultIssuer, "sub", goAreaURI, "id", goAreaID, "ver", 1, "iat", env.now, "exp", env.now+86400, "areas", areas)
	jwt, err := SignJWS(NewObject("typ", typ, "kid", env.signer.Kid), payload, env.signer.Key)
	if err != nil {
		t.Fatal(err)
	}
	env.fetcher.set(goAreaURI, 200, jwt)
}

func areaDecide(t *testing.T, env *testEnv, v *Verifier, lat, lon float64) *Decision {
	t.Helper()
	grants := fmt.Sprintf(`[{"actions":["hashbin:content:write"],"where":{"source":"network","lists":[{"id":%q,"uri":%q}]}}]`, goAreaID, goAreaURI)
	cred := env.credential(grants, 5, CredentialTyp)
	p, err := CreateProof(ProofParams{Key: env.device, Method: "POST", URL: testURL + "?draft=1", Credential: cred, Now: env.now})
	if err != nil {
		t.Fatal(err)
	}
	return mustDecide(t, v, deviceRequest(cred, p), Check{Action: "hashbin:content:write", Location: Location{Network: &NetworkLocation{Lat: &lat, Lon: &lon}}})
}

func TestVerifierFetchesNamedAreaLists(t *testing.T) {
	env := netEnv(t)
	serveAreaList(t, env, AreaListTyp, []any{map[string]any{"lat": 38.627, "lon": -90.199, "radius_m": 50000.0}})
	v := env.verifier(nil)
	if d := areaDecide(t, env, v, 38.7, -90.3); !d.Allow {
		t.Fatalf("inside the listed area denied: %+v", d.Reasons)
	}
	if d := areaDecide(t, env, v, 41.88, -87.63); d.Allow || strings.Join(d.Reasons[0], " ") != "outside_location:network" {
		t.Fatalf("outside: %+v", d.Reasons)
	}
	off := env.verifier(func(o *Options) { o.DisableNamedLists = true })
	if d := areaDecide(t, env, off, 38.7, -90.3); d.Allow || !strings.Contains(strings.Join(d.Reasons[0], " "), "area_list_unavailable:"+goAreaID) {
		t.Fatalf("named lists off: %+v", d.Reasons)
	}
}

func TestVerifierRefusesAnAreaListOfAnotherKind(t *testing.T) {
	env := netEnv(t)
	serveAreaList(t, env, AddressListTyp, []any{map[string]any{"lat": 38.627, "lon": -90.199, "radius_m": 50000.0}})
	if d := areaDecide(t, env, env.verifier(nil), 38.7, -90.3); d.Allow {
		t.Fatal("an address-list document was taken as an area list")
	}
	serveAreaList(t, env, AreaListTyp, []any{map[string]any{"lat": 38.627, "lon": -90.199, "radius_m": 1.0}})
	if d := areaDecide(t, env, env.verifier(nil), 38.627, -90.199); d.Allow {
		t.Fatal("an area list with an invalid body was used")
	}
}
