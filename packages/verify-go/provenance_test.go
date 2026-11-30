package dbaverify

import (
	"errors"
	"testing"
)

// spec/vectors/provenance.json, checked exactly as packages/verify/src/provenance.test.js does for
// the JavaScript reference.

func TestProvenanceVectors(t *testing.T) {
	jwks := vectorJWKS(t, loadVectors(t, "credentials.json"))
	v := loadVectors(t, "provenance.json")
	cases, _ := get(v, "verify")
	if len(cases.([]any)) < 20 {
		t.Fatal("too few vectors")
	}
	for _, item := range cases.([]any) {
		options, _ := get(item, "options")
		payload, err := VerifyProvenance(str(item, "statement"), ProvenanceOptions{JWKS: jwks, Issuer: str(v, "issuer"), Audience: str(options, "audience"), SHA256: str(options, "sha256")})
		expected, _ := get(item, "expected")
		wantOK, _ := get(expected, "ok")
		if wantOK.(bool) {
			source, _ := get(payload, "source")
			made, _ := get(expected, "made_with")
			wantMade, _ := made.(string)
			if err != nil || str(source, "kind") != str(expected, "kind") || ProvenanceMadeWith(payload) != wantMade {
				t.Errorf("%s: got %v %v, want %v", str(item, "name"), payload, err, expected)
			}
			continue
		}
		var verr *VerificationError
		if !errors.As(err, &verr) || verr.Code != str(expected, "code") {
			t.Errorf("%s: got %v, want %s", str(item, "name"), err, str(expected, "code"))
		}
	}
	if problems := ValidateProvenancePayload(nil); len(problems) != 1 {
		t.Errorf("nil payload: %v", problems)
	}
}
