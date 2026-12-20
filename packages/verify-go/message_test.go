package dbaverify

import (
	"context"
	"reflect"
	"strings"
	"testing"
)

func TestMessageVectors(t *testing.T) {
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
	cases, _ := loadVectors(t, "messages.json").Get("cases")
	if len(cases.([]any)) < 30 {
		t.Fatal("too few message vectors")
	}
	for _, c := range cases.([]any) {
		t.Run(str(c, "name"), func(t *testing.T) {
			var names []string
			given, _ := get(c, "names")
			for _, n := range given.([]any) {
				names = append(names, n.(string))
			}
			_, err := VerifyMessage(str(c, "message"), MessageOptions{Credential: credential, Names: names, Now: int64(*num(c, "now"))})
			if got, want := outcome(err), expectedOutcome(c); !reflect.DeepEqual(got, want) {
				t.Errorf("got %v (%v), want %v", got, err, want)
			}
		})
	}
}

func TestMessagesThroughVerifier(t *testing.T) {
	env := newTestEnv(t)
	ctx := context.Background()
	credential := env.credential(writeGrant, 1, CredentialTyp)
	decoded, err := DecodeJWS(credential)
	if err != nil {
		t.Fatal(err)
	}
	const role = "role:role_PortalMonitors1"
	say := func(m MessageParams) string {
		t.Helper()
		if m.Act == "" {
			m.Act = "hashbin:content:write"
		}
		if m.To == "" {
			m.To = role
		}
		m.Now = env.now
		jws, err := CreateMessage(env.device, claimsFrom(decoded.Payload), m)
		if err != nil {
			t.Fatal(err)
		}
		return jws
	}
	v := env.verifier(func(o *Options) { o.Names = []string{role} })
	code := func(v *Verifier, message, credential string) string {
		t.Helper()
		d, _, err := v.VerifyMessage(ctx, message, credential, "")
		if err != nil {
			t.Fatal(err)
		}
		return d.Code
	}
	message := say(MessageParams{Body: NewObject("n", 1.0)})
	d, m, err := v.VerifyMessage(ctx, message, credential, "")
	if err != nil || !d.Allow || m.Action != "hashbin:content:write" || m.From != "dk_"+env.jkt {
		t.Fatalf("decision %+v, message %+v, err %v", d, m, err)
	}
	if got := code(v, say(MessageParams{Act: "hashbin:content:delete"}), credential); got != "forbidden" {
		t.Errorf("not granted: %s", got)
	}
	if got := code(env.verifier(nil), say(MessageParams{}), credential); got != "wrong_addressee" {
		t.Errorf("another addressee: %s", got)
	}
	if got := code(v, message, env.credential(writeGrant, 3, CredentialTyp)); got != "revoked" {
		t.Errorf("revoked: %s", got)
	}
	// Remembered for as long as it can be accepted, which is longer than a proof.
	for _, step := range []struct {
		after int64
		want  string
	}{{0, "replayed_message"}, {660, "replayed_message"}, {1, "stale_message"}} {
		env.now += step.after
		if got := code(v, message, credential); got != step.want {
			t.Errorf("after %d more seconds: %s, want %s", step.after, got, step.want)
		}
	}
	if _, err := NewVerifier(Options{Audience: "hashbin.org", Names: []string{"laptop"}}); err == nil {
		t.Error("accepted a name that is neither a device nor a role")
	}
	for _, wrong := range []MessageParams{{Act: "hashbin:*", To: role}, {Act: "a:b", To: "device:x"}, {Act: "a:b", To: role, TTL: 601}, {Act: "a:b", To: role, Body: strings.Repeat("x", 20000)}} {
		if _, err := CreateMessage(env.device, claimsFrom(decoded.Payload), wrong); err == nil || !strings.HasPrefix(err.Error(), "invalid_message") {
			t.Errorf("%+v: %v", wrong.Act, err)
		}
	}
}
