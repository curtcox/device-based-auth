package dbaverify

import (
	"context"
	"crypto/ecdsa"
	"crypto/elliptic"
	"crypto/rand"
	"fmt"
	"net/http"
	"reflect"
	"strings"
	"testing"
)

func TestPeerVectors(t *testing.T) {
	credentials := loadVectors(t, "credentials.json")
	issuer, _ := credentials.Get("issuer")
	list, _ := credentials.Get("credentials")
	var credential *Credential
	for _, c := range list.([]any) {
		if str(c, "name") == "valid credential" {
			var err error
			if credential, err = VerifyCredential(str(c, "jws"), CredentialOptions{JWKS: vectorJWKS(t, credentials), Issuer: issuer.(string), Now: int64(*num(c, "now"))}); err != nil {
				t.Fatal(err)
			}
		}
	}
	cases, _ := loadVectors(t, "peers.json").Get("cases")
	if len(cases.([]any)) < 30 {
		t.Fatal("too few peer vectors")
	}
	for _, c := range cases.([]any) {
		t.Run(str(c, "name"), func(t *testing.T) {
			e, _ := get(c, "expect")
			_, err := VerifyPeerProof(str(c, "proof"), credential, PeerProof{Use: str(e, "use"), To: str(e, "to"), PeerChallenge: str(e, "peer_chal"), CB: str(e, "cb"), HTU: str(e, "htu"), Now: int64(*num(c, "now"))})
			if got, want := outcome(err), expectedOutcome(c); !reflect.DeepEqual(got, want) {
				t.Errorf("got %v (%v), want %v", got, err, want)
			}
		})
	}
}

type peerDevice struct {
	key              *ecdsa.PrivateKey
	credential, name string
}

func newPeerDevice(t *testing.T, env *testEnv, idx int64, action string) peerDevice {
	t.Helper()
	key, err := ecdsa.GenerateKey(elliptic.P256(), rand.Reader)
	if err != nil {
		t.Fatal(err)
	}
	jkt, err := JWKThumbprint(PublicJWKFromKey(&key.PublicKey))
	if err != nil {
		t.Fatal(err)
	}
	cid := fmt.Sprintf("crd_GOPEER0000%d", idx)
	env.extra = NewObject("cnf", NewObject("jkt", jkt), "cid", cid, "jti", cid+".1")
	defer func() { env.extra = nil }()
	return peerDevice{key, env.credential(fmt.Sprintf(`[{"actions":[%q]}]`, action), idx, CredentialTyp), "device:dk_" + jkt}
}

func TestPeersThroughVerifier(t *testing.T) {
	env, ctx := newTestEnv(t), context.Background()
	portal, laptop := newPeerDevice(t, env, 5, "hashbin:content:read"), newPeerDevice(t, env, 6, "hashbin:content:write")
	serveRole(t, env, 1, strings.TrimPrefix(portal.name, "device:"))
	v := env.verifier(nil)
	isPortal, mayWrite := Expect{Names: []string{"role:" + goRoleID}}, Expect{Action: "hashbin:content:write"}
	side := func(d peerDevice, e Expect, binding string) *Peer {
		p, err := NewPeer(v, PeerOptions{Key: d.key, Credential: d.credential, Expect: e, Binding: binding, Now: func() int64 { return env.now }})
		if err != nil {
			t.Fatal(err)
		}
		return p
	}
	// run answers what A learned of B and B of A (nil when A stopped).
	run := func(a, b *Peer) (*Decision, *Decision) {
		t.Helper()
		hello, err := a.Hello()
		if err != nil {
			t.Fatal(err)
		}
		answer, err := b.Answer(*hello)
		if err != nil {
			t.Fatal(err)
		}
		seen, finish, err := a.Finish(ctx, *answer)
		if err != nil {
			t.Fatal(err)
		}
		if finish == nil {
			return seen, nil
		}
		accepted, err := b.Accept(ctx, *finish)
		if err != nil {
			t.Fatal(err)
		}
		return seen, accepted
	}
	if a, b := run(side(laptop, isPortal, ""), side(portal, mayWrite, "")); !a.Allow || b == nil || !b.Allow || a.CredentialID != "crd_GOPEER00005" || b.CredentialID != "crd_GOPEER00006" {
		t.Fatalf("handshake: %+v, %+v", a, b)
	}
	if a, b := run(side(portal, Expect{Names: []string{laptop.name}}, ""), side(laptop, mayWrite, "")); !a.Allow || b.Code != "forbidden" {
		t.Fatalf("a peer without the grant: %+v, %+v", a, b)
	}
	if a, b := run(side(portal, isPortal, ""), side(laptop, mayWrite, "")); a.Code != "wrong_peer" || b != nil {
		t.Fatalf("a peer without the role: %+v, %+v", a, b)
	}
	if a, _ := run(side(laptop, isPortal, "c1"), side(portal, mayWrite, "c2")); a.Code != "wrong_channel" {
		t.Fatalf("another channel: %+v", a)
	}
	hello, _ := side(portal, mayWrite, "").Hello()
	if _, err := side(portal, mayWrite, "").Answer(*hello); ErrorCode(err) != "own_device" {
		t.Fatalf("its own hello: %v", err)
	}
	for _, wrong := range []Expect{{}, {Names: []string{"hashbin.org"}}, {Action: "hashbin:*"}} {
		if _, err := NewPeer(v, PeerOptions{Key: laptop.key, Credential: laptop.credential, Expect: wrong}); err == nil {
			t.Errorf("accepted %+v", wrong)
		}
	}

	dpop, err := CreateProof(ProofParams{Key: laptop.key, Method: "POST", URL: testURL, Credential: laptop.credential, Now: env.now})
	if err != nil {
		t.Fatal(err)
	}
	auth, err := v.AuthenticateRequest(deviceRequest(laptop.credential, dpop))
	if err != nil || !auth.OK {
		t.Fatalf("%+v %v", auth, err)
	}
	h := http.Header{}
	if err := CreateServerProof(h, portal.key, portal.credential, auth, testURL, env.now); err != nil {
		t.Fatal(err)
	}
	for _, c := range []struct {
		h         http.Header
		url, code string
	}{{h, testURL, "ok"}, {h, "https://hashbin.org/other", "wrong_channel"}, {http.Header{}, testURL, "server_proof_required"}} {
		if d, err := v.VerifyServerProof(ctx, c.h, laptop.credential, dpop, c.url, isPortal); err != nil || d.Code != c.code {
			t.Errorf("server proof: %+v %v, want %s", d, err, c.code)
		}
	}
}
