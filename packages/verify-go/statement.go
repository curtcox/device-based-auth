package dbaverify

import (
	"context"
	"crypto/ecdsa"
	"errors"
	"time"
)

// StatementTyp is the JWS typ of a device statement (spec/credential.md §10): a payload chosen
// by a relying party and signed by a credential's device key, checkable offline.
const StatementTyp = "dba-statement+jwt"

const (
	// StatementMaxAge (seconds) is the default freshness window for a statement's iat, on top of ClockSkew.
	StatementMaxAge = 300
	// StatementMaxLength is the largest statement accepted, in characters of the compact JWS.
	StatementMaxLength = 16384
)

// Statement is a verified device statement.
type Statement struct {
	Header  *Object
	Payload *Object // the caller's members plus aud and iat
}

// StatementOptions configure VerifyStatement.
type StatementOptions struct {
	Credential *Credential // the already-verified (and unrevoked) credential that signed it
	Audience   string      // your audience name; "" only requires one of the credential's audiences
	MaxAge     int64       // seconds; 0 means StatementMaxAge
	Now        int64       // Unix seconds; 0 means the current time
}

// CreateStatement signs a statement with the device key of a credential, for one of its
// audiences. It sets aud and iat (now, or the current time when 0); a payload naming another
// aud is refused.
func CreateStatement(key *ecdsa.PrivateKey, credential Claims, aud string, payload *Object, now int64) (string, error) {
	if !listIncludes(stringsToAny(credential.Audience), aud) {
		return "", errors.New("audience_not_granted")
	}
	claims := NewObject()
	if payload != nil {
		for _, k := range payload.Keys() {
			v, _ := payload.Get(k)
			claims.Set(k, v)
		}
		if v, has := payload.Get("aud"); has && !strictEqual(v, aud) {
			return "", errors.New("invalid_payload")
		}
	}
	if now == 0 {
		now = time.Now().Unix()
	}
	claims.Set("aud", aud)
	claims.Set("iat", float64(now))
	jws, err := SignJWS(NewObject("typ", StatementTyp, "cid", credential.CredentialID, "jwk", PublicJWKFromKey(&key.PublicKey)), claims, key)
	if err != nil {
		return "", err
	}
	if jsLength(jws) > StatementMaxLength {
		return "", errors.New("invalid_payload")
	}
	return jws, nil
}

func stringsToAny(list []string) []any {
	out := make([]any, len(list))
	for i, s := range list {
		out[i] = s
	}
	return out
}

// VerifyStatement verifies a statement against an already-verified credential: verify the
// credential, revocation included, first (Verifier.VerifyStatement does both). Codes:
// invalid_format, wrong_type, invalid_statement, key_mismatch, invalid_signature,
// wrong_credential, wrong_audience, stale_statement.
func VerifyStatement(jws string, opts StatementOptions) (*Statement, error) {
	decoded, err := decodeJWSLimit(jws, StatementMaxLength)
	if err != nil {
		return nil, fail("invalid_format", "Statement is not a compact JWS")
	}
	h, p := decoded.Header, decoded.Payload
	typ, _ := h.Get("typ")
	alg, _ := h.Get("alg")
	if !strictEqual(typ, StatementTyp) || !strictEqual(alg, "ES256") {
		return nil, fail("wrong_type", "Expected typ "+StatementTyp+" and alg ES256")
	}
	jwk, _ := h.Get("jwk")
	thumbprint, err := JWKThumbprint(jwk)
	if err != nil {
		return nil, fail("invalid_statement", "Statement header jwk is not a P-256 key")
	}
	if opts.Credential == nil || opts.Credential.Claims.JKT == "" || thumbprint != opts.Credential.Claims.JKT {
		return nil, fail("key_mismatch", "Statement was not signed by the credential key")
	}
	if _, err := verifyJWSLimit(jws, jwk, StatementMaxLength); err != nil {
		return nil, fail("invalid_signature", "Statement signature does not verify")
	}
	if cid, _ := h.Get("cid"); !strictEqual(cid, opts.Credential.Claims.CredentialID) {
		return nil, fail("wrong_credential", "Statement names another credential")
	}
	aud, _ := p.Get("aud")
	iat, _ := p.Get("iat")
	audience, isString := aud.(string)
	if !isString || !isSafeInteger(iat) {
		return nil, fail("invalid_statement", "Statement needs aud (a string) and iat (a NumericDate)")
	}
	if !listIncludes(stringsToAny(opts.Credential.Claims.Audience), audience) || (opts.Audience != "" && audience != opts.Audience) {
		name := opts.Audience
		if name == "" {
			name = "this credential"
		}
		return nil, fail("wrong_audience", "Statement is not for "+name)
	}
	now, maxAge := opts.Now, opts.MaxAge
	if now == 0 {
		now = time.Now().Unix()
	}
	if maxAge == 0 {
		maxAge = StatementMaxAge
	}
	at := int64(iat.(float64))
	if at > now+ClockSkew || at < now-maxAge-ClockSkew {
		return nil, fail("stale_statement", "Statement iat is outside the allowed window")
	}
	return &Statement{Header: h, Payload: p}, nil
}

// VerifyStatement verifies a statement and the credential it came with: the credential's
// signature, claims and revocation for this verifier's audience, then the statement (maxAge in
// seconds; 0 means StatementMaxAge).
func (v *Verifier) VerifyStatement(ctx context.Context, statement, credential string, maxAge int64) (*Credential, *Statement, error) {
	cred, err := v.Verify(ctx, credential, "device")
	if err != nil {
		return nil, nil, err
	}
	s, err := VerifyStatement(statement, StatementOptions{Credential: cred, Audience: v.opts.Audience, MaxAge: maxAge, Now: v.clock()})
	if err != nil {
		return nil, nil, err
	}
	return cred, s, nil
}
