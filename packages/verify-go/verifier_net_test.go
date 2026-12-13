package dbaverify

import (
	"fmt"
	"net/http"
	"reflect"
	"strings"
	"testing"
)

// spec/vectors/net.json: RTT nonces and signed address lists, the same strings and answers as
// the JavaScript library.

func TestRttNonceVectors(t *testing.T) {
	rtt, _ := loadVectors(t, "net.json").Get("rtt")
	secret, _ := UnB64U(str(rtt, "secret"))
	at := func(ms int64) *RttChallenger {
		c, err := NewRttChallenger(secret, func() int64 { return ms })
		if err != nil {
			t.Fatal(err)
		}
		return c
	}
	issued := int64(*num(rtt, "issued_ms"))
	issues, _ := get(rtt, "issues")
	for _, item := range issues.([]any) {
		args, _ := get(item, "args")
		samples := 0
		if s := num(args, "samples"); s != nil {
			samples = int(*s)
		}
		if got := at(issued).Issue(str(args, "jkt"), str(args, "peer"), samples, num(args, "best_ms")); got != str(item, "nonce") {
			t.Errorf("issue %s: got %s, want %s", jsonStringify(args), got, str(item, "nonce"))
		}
	}
	checks, _ := get(rtt, "checks")
	for _, item := range checks.([]any) {
		input, _ := get(item, "input")
		got := at(int64(*num(input, "now_ms"))).Check(str(item, "nonce"), str(input, "jkt"), str(input, "peer"))
		want, _ := get(item, "expected")
		if want == nil {
			if got != nil {
				t.Errorf("%s: got %+v, want nil", str(item, "name"), got)
			}
			continue
		}
		if got == nil || got.RttMs != int64(*num(want, "rtt_ms")) || got.Samples != int(*num(want, "samples")) || got.IssuedAt != int64(*num(want, "issued_at")) {
			t.Errorf("%s: got %+v, want %s", str(item, "name"), got, jsonStringify(want))
		}
	}
}

func TestAddressListVectors(t *testing.T) {
	lists, _ := loadVectors(t, "net.json").Get("address_lists")
	jwks, _ := loadVectors(t, "credentials.json").Get("jwks")
	keys, err := ParseJWKS([]byte(jsonStringify(jwks)))
	if err != nil {
		t.Fatal(err)
	}
	for _, item := range lists.([]any) {
		input, _ := get(item, "input")
		got := VerifyAddressList(str(item, "jwt"), ListRef{ID: str(input, "id"), URI: str(input, "uri")}, str(input, "issuer"), keys, int64(*num(input, "now")))
		want, _ := get(item, "expected")
		var gotJSON any
		if got != nil {
			gotJSON = jsonStringify(got)
		}
		var wantJSON any
		if want != nil {
			wantJSON = jsonStringify(want)
		}
		if !reflect.DeepEqual(gotJSON, wantJSON) {
			t.Errorf("%s: got %v, want %v", str(item, "name"), gotJSON, wantJSON)
		}
	}
}

const (
	goListID  = "adl_GOLIST000001"
	goListURI = "https://status.devicebasedauth.org/v1/addresses/" + goListID
)

func netEnv(t *testing.T) *testEnv {
	env := newTestEnv(t)
	env.extra = NewObject("ver", 2)
	payload := NewObject("iss", DefaultIssuer, "sub", goListURI, "id", goListID, "ver", 1, "iat", env.now, "exp", env.now+86400, "cidrs", []string{"198.51.100.0/24"})
	jwt, err := SignJWS(NewObject("typ", AddressListTyp, "kid", env.signer.Kid), payload, env.signer.Key)
	if err != nil {
		t.Fatal(err)
	}
	env.fetcher.set(goListURI, 200, jwt)
	env.fetcher.set(DefaultDoHEndpoint+"?name=vpn.example.com&type=A", 200, `{"Status":0,"AD":false,"Answer":[{"type":1,"data":"192.0.2.44","TTL":60}]}`)
	env.fetcher.set(DefaultDoHEndpoint+"?name=vpn.example.com&type=AAAA", 200, `{"Status":0,"AD":false}`)
	return env
}

func netDecide(t *testing.T, env *testEnv, v *Verifier, grants, ip, nonce string) *Decision {
	t.Helper()
	cred := env.credential(grants, 5, CredentialTyp)
	p, err := CreateProof(ProofParams{Key: env.device, Method: "POST", URL: testURL + "?draft=1", Credential: cred, Now: env.now, Nonce: nonce})
	if err != nil {
		t.Fatal(err)
	}
	return mustDecide(t, v, deviceRequest(cred, p), Check{Action: "hashbin:content:write", Location: Location{Network: &NetworkLocation{IP: ip}}})
}

func TestVerifierFetchesNamedAddressLists(t *testing.T) {
	env := netEnv(t)
	grants := fmt.Sprintf(`[{"actions":["hashbin:content:write"],"net":{"client":{"addresses":{"lists":[{"id":%q,"uri":%q}]}}}}]`, goListID, goListURI)
	v := env.verifier(nil)
	if d := netDecide(t, env, v, grants, "198.51.100.7", ""); !d.Allow {
		t.Fatalf("listed address denied: %+v", d.Reasons)
	}
	if d := netDecide(t, env, v, grants, "203.0.113.1", ""); d.Allow || d.Reasons[0][0] != "address_not_allowed" {
		t.Fatalf("unlisted address: %+v", d.Reasons)
	}
	off := env.verifier(func(o *Options) { o.DisableAddressLists = true })
	if d := netDecide(t, env, off, grants, "198.51.100.7", ""); d.Allow || !strings.Contains(strings.Join(d.Reasons[0], " "), "address_list_unavailable:"+goListID) {
		t.Fatalf("lists off: %+v", d.Reasons)
	}
}

func TestVerifierResolvesDNSOnlyWhenAsked(t *testing.T) {
	env := netEnv(t)
	grants := `[{"actions":["hashbin:content:write"],"net":{"client":{"addresses":{"dns":{"names":["vpn.example.com"]}}}}}]`
	if d := netDecide(t, env, env.verifier(nil), grants, "192.0.2.44", ""); d.Allow || !strings.Contains(strings.Join(d.Reasons[0], " "), "dns_unresolved:vpn.example.com") {
		t.Fatalf("without DNS: %+v", d.Reasons)
	}
	v := env.verifier(func(o *Options) { o.ResolveDNS = true })
	for i := 0; i < 2; i++ {
		if d := netDecide(t, env, v, grants, "192.0.2.44", ""); !d.Allow {
			t.Fatalf("resolved address denied: %+v", d.Reasons)
		}
	}
	if n := env.fetcher.count(DefaultDoHEndpoint + "?name=vpn.example.com&type=A"); n != 1 {
		t.Fatalf("A queried %d times, want 1 (cached)", n)
	}
}

func TestVerifierTimesTheRoundTrip(t *testing.T) {
	env := netEnv(t)
	ms := int64(env.now) * 1000
	grants := `[{"actions":["hashbin:content:write"],"net":{"client":{"latency":{"max_rtt_ms":40}}}}]`
	v := env.verifier(func(o *Options) {
		o.RttSecret = []byte(strings.Repeat("k", 32))
		o.RttNow = func() int64 { return ms }
	})
	first := netDecide(t, env, v, grants, "203.0.113.7", "")
	if first.Status != 401 || first.Code != "use_dpop_nonce" || first.RttSamplesLeft != 1 || first.DPoPNonce == "" {
		t.Fatalf("first: %+v", first)
	}
	ms += 12
	if d := netDecide(t, env, v, grants, "203.0.113.7", first.DPoPNonce); !d.Allow {
		t.Fatalf("fast retry denied: %+v", d.Reasons)
	}
	slow := netDecide(t, env, v, grants, "203.0.113.7", "")
	ms += 55
	if d := netDecide(t, env, v, grants, "203.0.113.7", slow.DPoPNonce); d.Status != 403 || d.Reasons[0][0] != "rtt_exceeded" {
		t.Fatalf("slow retry: %+v", d)
	}
	ms++
	if d := netDecide(t, env, v, grants, "198.51.100.9", first.DPoPNonce); d.Code != "use_dpop_nonce" {
		t.Fatalf("nonce from another address: %+v", d)
	}
	// The middleware sends the nonce headers.
	rec := &headerRecorder{h: http.Header{}}
	cred := env.credential(grants, 5, CredentialTyp)
	p, _ := CreateProof(ProofParams{Key: env.device, Method: "POST", URL: testURL + "?draft=1", Credential: cred, Now: env.now})
	v.opts.NetworkLocation = func(*http.Request) *NetworkLocation { return &NetworkLocation{IP: "203.0.113.7"} }
	v.Middleware(func(*http.Request) Check { return Check{Action: "hashbin:content:write"} })(nil).ServeHTTP(rec, deviceRequest(cred, p))
	if rec.status != 401 || !strings.HasPrefix(rec.h.Get("DPoP-Nonce"), RttNoncePrefix) {
		t.Fatalf("middleware: %d %v", rec.status, rec.h)
	}
}

type headerRecorder struct {
	h      http.Header
	status int
}

func (r *headerRecorder) Header() http.Header         { return r.h }
func (r *headerRecorder) Write(b []byte) (int, error) { return len(b), nil }
func (r *headerRecorder) WriteHeader(s int)           { r.status = s }
