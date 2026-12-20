package dbaverify

import (
	"bytes"
	"context"
	"crypto/ecdsa"
	"crypto/rand"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"regexp"
	"strings"
	"time"
)

// MessageTyp is the JWS typ of a device message (spec/messages.md): an authorization request
// signed by a device's key that may travel through relays and queues.
const MessageTyp = "dba-message+jwt"

const (
	// MessageMaxLife is the longest life (exp - iat) of a message, in seconds.
	MessageMaxLife = 600
	// MessageMaxLength is the largest message accepted, in characters of the compact JWS.
	MessageMaxLength = 16384
	// MessageReplayTTL is how long a message id must be remembered: from ClockSkew before iat to
	// ClockSkew after exp.
	MessageReplayTTL = MessageMaxLife + 2*ClockSkew + 5
)

var (
	audiencePattern = regexp.MustCompile(`^[a-z0-9]([a-z0-9.-]{0,251}[a-z0-9])?$`)
	deviceName      = regexp.MustCompile(`^device:dk_[A-Za-z0-9_-]{43}$`)
	roleName        = regexp.MustCompile(`^role:role_[A-Za-z0-9]{1,64}$`)
	sha256Pattern   = regexp.MustCompile(`^[A-Za-z0-9_-]{43}$`)
	deviceKeyID     = regexp.MustCompile(`^dk_[A-Za-z0-9_-]{43}$`)
)

// IsAddressee reports whether a message can be addressed to this: an audience, device:<dk_…> or
// role:<role_…>.
func IsAddressee(to string) bool {
	switch {
	case strings.HasPrefix(to, "device:"):
		return deviceName.MatchString(to)
	case strings.HasPrefix(to, "role:"):
		return roleName.MatchString(to)
	}
	return audiencePattern.MatchString(to)
}

// messageProblem says why a message's claims are malformed, or "".
func messageProblem(p *Object) string {
	str := func(key string) (string, bool) { v, _ := p.Get(key); s, ok := v.(string); return s, ok }
	if act, ok := str("act"); !ok || act == "" || jsLength(act) > 300 || strings.Contains(act, "*") {
		return "act must be one action, without wildcards"
	}
	if res, ok := str("res"); p.Has("res") && (!ok || jsLength(res) > 1024) {
		return "res must be a string of at most 1024 characters"
	}
	if to, ok := str("to"); !ok || !IsAddressee(to) {
		return "to must be an audience, device:<dk_…> or role:<role_…>"
	}
	iat, _ := p.Get("iat")
	exp, _ := p.Get("exp")
	if !isSafeInteger(iat) || !isSafeInteger(exp) {
		return "iat and exp must be NumericDates"
	}
	if life := exp.(float64) - iat.(float64); life <= 0 || life > MessageMaxLife {
		return fmt.Sprintf("exp must be 1 to %d seconds after iat", MessageMaxLife)
	}
	if jti, ok := str("jti"); !ok || jsLength(jti) < 8 || jsLength(jti) > 128 {
		return "jti must have 8 to 128 characters"
	}
	if digest, ok := str("body_sha256"); p.Has("body_sha256") && (p.Has("body") || !ok || !sha256Pattern.MatchString(digest)) {
		return "body_sha256 must be a base64url SHA-256, without body beside it"
	}
	return ""
}

// MessageParams describe a message to sign. Act and To are required.
type MessageParams struct {
	Act, Res, To string
	Body         any    // any JSON-shaped value, or nil for none
	BodySHA256   string // or the base64url SHA-256 of a body sent beside the message
	TTL          int64  // seconds, at most (and 0 means) MessageMaxLife
	Now          int64  // Unix seconds; 0 means the current time
	JTI          string // "" means a random one
}

// CreateMessage signs a message with the device key of a credential. Its errors start with
// "invalid_message".
func CreateMessage(key *ecdsa.PrivateKey, credential Claims, m MessageParams) (string, error) {
	if credential.CredentialID == "" {
		return "", errors.New("invalid_message: a device credential is required")
	}
	if m.Now == 0 {
		m.Now = time.Now().Unix()
	}
	if m.TTL == 0 {
		m.TTL = MessageMaxLife
	}
	if m.JTI == "" {
		id := make([]byte, 16)
		if _, err := rand.Read(id); err != nil {
			return "", err
		}
		m.JTI = B64U(id)
	}
	claims := NewObject("act", m.Act)
	if m.Res != "" {
		claims.Set("res", m.Res)
	}
	claims.Set("to", m.To)
	claims.Set("iat", float64(m.Now))
	claims.Set("exp", float64(m.Now+m.TTL))
	claims.Set("jti", m.JTI)
	if m.Body != nil {
		claims.Set("body", m.Body)
	}
	if m.BodySHA256 != "" {
		claims.Set("body_sha256", m.BodySHA256)
	}
	if problem := messageProblem(claims); problem != "" {
		return "", errors.New("invalid_message: " + problem)
	}
	jws, err := SignJWS(NewObject("typ", MessageTyp, "cid", credential.CredentialID, "jwk", PublicJWKFromKey(&key.PublicKey)), claims, key)
	if err != nil {
		return "", err
	}
	if jsLength(jws) > MessageMaxLength {
		return "", fmt.Errorf("invalid_message: a message may be at most %d characters; send BodySHA256 and the body beside it", MessageMaxLength)
	}
	return jws, nil
}

// MessageOptions configure VerifyMessage.
type MessageOptions struct {
	Credential *Credential // the already-verified (and unrevoked) credential that signed it
	Names      []string    // what the receiver answers to: its audience, device:… and role:… names
	Now        int64       // Unix seconds; 0 means the current time
}

// VerifyMessage verifies a message against an already-verified credential: signature, shape,
// addressee and time. Not the grants, nor whether it was seen before: Verifier.VerifyMessage does
// all of it. Codes: invalid_format, wrong_type, invalid_message, key_mismatch, invalid_signature,
// wrong_credential, wrong_addressee, stale_message.
func VerifyMessage(jws string, opts MessageOptions) (*DecodedJWS, error) {
	decoded, err := decodeJWSLimit(jws, MessageMaxLength)
	if err != nil {
		return nil, fail("invalid_format", "Message is not a compact JWS")
	}
	h, p := decoded.Header, decoded.Payload
	typ, _ := h.Get("typ")
	alg, _ := h.Get("alg")
	if !strictEqual(typ, MessageTyp) || !strictEqual(alg, "ES256") {
		return nil, fail("wrong_type", "Expected typ "+MessageTyp+" and alg ES256")
	}
	jwk, _ := h.Get("jwk")
	thumbprint, err := JWKThumbprint(jwk)
	if err != nil {
		return nil, fail("invalid_message", "Message header jwk is not a P-256 key")
	}
	if opts.Credential == nil || opts.Credential.Claims.JKT == "" || thumbprint != opts.Credential.Claims.JKT {
		return nil, fail("key_mismatch", "Message was not signed by the credential key")
	}
	if _, err := verifyJWSLimit(jws, jwk, MessageMaxLength); err != nil {
		return nil, fail("invalid_signature", "Message signature does not verify")
	}
	if cid, _ := h.Get("cid"); !strictEqual(cid, opts.Credential.Claims.CredentialID) {
		return nil, fail("wrong_credential", "Message names another credential")
	}
	if problem := messageProblem(p); problem != "" {
		return nil, fail("invalid_message", problem)
	}
	to := memberString(p, "to")
	if !containsString(opts.Names, to) {
		return nil, fail("wrong_addressee", "Message is for "+to)
	}
	now := opts.Now
	if now == 0 {
		now = time.Now().Unix()
	}
	iat, _ := p.Get("iat")
	exp, _ := p.Get("exp")
	if int64(iat.(float64)) > now+ClockSkew || int64(exp.(float64)) < now-ClockSkew {
		return nil, fail("stale_message", "Message is not valid yet, or has expired")
	}
	return decoded, nil
}

func memberString(o *Object, key string) string { v, _ := o.Get(key); s, _ := v.(string); return s }

// Message is what a verified device message asks for.
type Message struct {
	Claims   *Object // every claim: act, res, to, iat, exp, jti, body or body_sha256
	Action   string  // act. Check it is one you mean to carry out: the sender chose it
	Resource string  // res, or ""
	From     string  // the sender's device key id (dk_…, spec/device-key-ids.md)
}

func (v *Verifier) checkMessage(ctx context.Context, message, credential string) (*Credential, *Message, error) {
	cred, err := v.Verify(ctx, credential, "device")
	if err != nil {
		return nil, nil, err
	}
	names := v.opts.Names
	if len(names) == 0 {
		names = []string{v.opts.Audience}
	}
	decoded, err := VerifyMessage(message, MessageOptions{Credential: cred, Names: names, Now: v.clock()})
	if err != nil {
		return nil, nil, err
	}
	from := memberString(cred.Payload, "dk")
	if !deviceKeyID.MatchString(from) {
		from = "dk_" + cred.Claims.JKT
	}
	return cred, &Message{Claims: decoded.Payload, Action: memberString(decoded.Payload, "act"), Resource: memberString(decoded.Payload, "res"), From: from}, nil
}

// VerifyMessage verifies a device message (spec/messages.md), its credential (revocation included)
// and that the sender's grants allow its act and res, offline. confirmation is the sender's
// DBA-Confirmation, or "". An allowed message is accepted once. The Message is nil when the message
// itself did not verify. A returned error is not the sender's fault; see AuthenticateRequest.
func (v *Verifier) VerifyMessage(ctx context.Context, message, credential, confirmation string) (*Decision, *Message, error) {
	refuse := func(err error) (*Decision, *Message, error) {
		var ve *VerificationError
		if errors.As(err, &ve) {
			return &Decision{Status: ve.HTTPStatus(), Code: ve.Code, Message: ve.Message, Reasons: [][]string{}}, nil, nil
		}
		return nil, nil, err
	}
	cred, m, err := v.checkMessage(ctx, message, credential)
	if err != nil {
		return refuse(err)
	}
	check := Check{Action: m.Action, Resource: m.Resource, Net: v.ResolveNet(ctx, cred)}
	if confirmation != "" {
		if check.Confirmation, err = v.confirm(ctx, confirmation, cred); err != nil {
			return refuse(err)
		}
	}
	d := v.Decide(cred, check, nil, nil)
	d.Kind = "message"
	// Last, so a refused message can go on to VerifyMessageOnline.
	if d.Allow && v.messages != nil && !v.messages.Check("m:"+cred.Claims.JKT+":"+memberString(m.Claims, "jti"), v.clock()) {
		return refuse(fail("replayed_message", "Message was already used"))
	}
	return d, m, nil
}

// VerifyMessageOnline is VerifyMessage decided by devicebasedauth.org (metered; billed to your
// audience account): for grants with usage limits, gates or require.online.
func (v *Verifier) VerifyMessageOnline(ctx context.Context, message, credential string) (*OnlineDecision, *Message, error) {
	if v.opts.OnlineAPIKey == "" {
		return nil, nil, errors.New("dbaverify: VerifyMessageOnline needs Options.OnlineAPIKey")
	}
	_, m, err := v.checkMessage(ctx, message, credential)
	var ve *VerificationError
	if errors.As(err, &ve) {
		return &OnlineDecision{Status: ve.HTTPStatus(), Code: ve.Code, Message: ve.Message, Reasons: []string{}}, nil, nil
	}
	if err != nil {
		return nil, nil, err
	}
	body, err := json.Marshal(struct {
		Credential string `json:"credential"`
		Message    string `json:"message"`
		Audience   string `json:"audience"`
		Action     string `json:"action"`
		Resource   string `json:"resource,omitempty"`
	}{credential, message, v.opts.Audience, m.Action, m.Resource})
	if err != nil {
		return nil, nil, err
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, v.issuer+"/api/v1/authorize", bytes.NewReader(body))
	if err != nil {
		return nil, nil, err
	}
	d, err := v.askIssuer(req)
	return d, m, err
}
