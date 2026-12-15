package dbaverify

import (
	"context"
	"testing"
)

func TestStatementRoundTripThroughVerifier(t *testing.T) {
	env := newTestEnv(t)
	credential := env.credential(writeGrant, 1, CredentialTyp)
	decoded, err := DecodeJWS(credential)
	if err != nil {
		t.Fatal(err)
	}
	claims := claimsFrom(decoded.Payload)
	statement, err := CreateStatement(env.device, claims, "hashbin.org", NewObject("answer", "approve"), env.now)
	if err != nil {
		t.Fatal(err)
	}
	_, s, err := env.verifier(nil).VerifyStatement(context.Background(), statement, credential, 0)
	if err != nil {
		t.Fatal(err)
	}
	if answer, _ := s.Payload.Get("answer"); answer != "approve" {
		t.Errorf("answer = %v", answer)
	}
	if _, err := CreateStatement(env.device, claims, "cronly.org", nil, env.now); err == nil || err.Error() != "audience_not_granted" {
		t.Errorf("signing for another audience: %v", err)
	}
	if _, err := CreateStatement(env.device, claims, "hashbin.org", NewObject("aud", "cronly.org"), env.now); err == nil || err.Error() != "invalid_payload" {
		t.Errorf("conflicting aud: %v", err)
	}
	revoked := env.credential(writeGrant, 3, CredentialTyp)
	if _, _, err := env.verifier(nil).VerifyStatement(context.Background(), statement, revoked, 0); ErrorCode(err) != "revoked" {
		t.Errorf("revoked credential: %v", err)
	}
}
