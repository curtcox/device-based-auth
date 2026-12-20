package dbaverify

import (
	"context"
	"crypto/ecdsa"
	"crypto/rand"
	"errors"
	"net/http"
	"regexp"
	"strings"
	"time"
)

// Peer authentication (spec/peers.md; port of packages/verify/src/peer.js): two devices, or a device
// and a server, prove to each other which device they are and what they may do.

// PeerTyp is the JWS typ of a peer proof; PeerMaxLength the largest accepted, in characters.
const (
	PeerTyp       = "dba-peer+jwt"
	PeerMaxLength = 4096
)

var challengePattern = regexp.MustCompile(`^[A-Za-z0-9_-]{22,128}$`)

// peerProblem says why a proof's claims are malformed, or "".
func peerProblem(p *Object) string {
	str := func(key string) (string, bool) { v, _ := p.Get(key); s, ok := v.(string); return s, ok }
	use, _ := str("use")
	if use != "answer" && use != "finish" && use != "server" {
		return "use must be answer, finish, server"
	}
	if to, _ := str("to"); !deviceName.MatchString(to) {
		return "to must be device:<dk_…>"
	}
	if c, ok := str("peer_chal"); !ok || jsLength(c) < 8 || jsLength(c) > 128 {
		return "peer_chal must have 8 to 128 characters"
	}
	if c, _ := str("chal"); (use == "answer") != challengePattern.MatchString(c) || (use != "answer" && p.Has("chal")) {
		return "chal must be a challenge of 22 to 128 characters in an answer, and absent otherwise"
	}
	if _, ok := str("htu"); (use == "server") != ok || (use != "server" && p.Has("htu")) {
		return "htu must be the URL in a server proof, and absent otherwise"
	}
	if cb, ok := str("cb"); p.Has("cb") && (!ok || cb == "" || jsLength(cb) > 128) {
		return "cb must be a string of at most 128 characters"
	}
	if iat, _ := p.Get("iat"); !isSafeInteger(iat) {
		return "iat must be a NumericDate"
	}
	return ""
}

// PeerProof is what a peer proof says, or must say. Use is "answer", "finish" or "server"; To is
// device:<dk_…>. Challenge is the signer's own (answers only); CB and HTU are "" when absent.
type PeerProof struct {
	Use, To, PeerChallenge, Challenge, CB, HTU string
	Now                                        int64 // Unix seconds; 0 means the current time
}

// CreatePeerProof signs a peer proof with the device key of a credential. Most callers want NewPeer
// or CreateServerProof. Its errors start with "invalid_peer_proof".
func CreatePeerProof(key *ecdsa.PrivateKey, credential Claims, p PeerProof) (string, error) {
	if credential.CredentialID == "" {
		return "", errors.New("invalid_peer_proof: a device credential is required")
	}
	claims := NewObject("use", p.Use, "to", p.To, "peer_chal", p.PeerChallenge)
	for _, optional := range [][2]string{{"chal", p.Challenge}, {"cb", p.CB}, {"htu", p.HTU}} {
		if optional[1] != "" {
			claims.Set(optional[0], optional[1])
		}
	}
	claims.Set("iat", float64(nowOr(p.Now)))
	if problem := peerProblem(claims); problem != "" {
		return "", errors.New("invalid_peer_proof: " + problem)
	}
	return SignJWS(NewObject("typ", PeerTyp, "cid", credential.CredentialID, "jwk", PublicJWKFromKey(&key.PublicKey)), claims, key)
}

// VerifyPeerProof verifies a peer proof against its already-verified credential: signature, shape,
// and that it was made for this use, this device (want.To), the challenge this side sent
// (want.PeerChallenge) and this channel, just now (want.Now). want.Challenge is ignored.
func VerifyPeerProof(jws string, credential *Credential, want PeerProof) (*DecodedJWS, error) {
	decoded, err := deviceJWS{PeerTyp, "Peer proof", "invalid_peer_proof", PeerMaxLength}.verify(jws, credential)
	if err != nil {
		return nil, err
	}
	p := decoded.Payload
	if problem := peerProblem(p); problem != "" {
		return nil, fail("invalid_peer_proof", problem)
	}
	if use := memberString(p, "use"); use != want.Use {
		return nil, fail("invalid_peer_proof", "this proof is for \""+use+"\", not \""+want.Use+"\"")
	}
	if to := memberString(p, "to"); to != want.To {
		return nil, fail("wrong_addressee", "Peer proof is for "+to)
	}
	if memberString(p, "peer_chal") != want.PeerChallenge {
		return nil, fail("wrong_challenge", "Peer proof answers another challenge")
	}
	if memberString(p, "cb") != want.CB || memberString(p, "htu") != want.HTU {
		return nil, fail("wrong_channel", "Peer proof was made for another channel or URL")
	}
	raw, _ := p.Get("iat")
	now, iat := nowOr(want.Now), int64(raw.(float64))
	if iat > now+ClockSkew || iat < now-ProofMaxAge-ClockSkew {
		return nil, fail("stale_proof", "Peer proof iat is outside the allowed window")
	}
	return decoded, nil
}

// Expect says what a peer must be. At least one of Names and Action is required.
type Expect struct {
	Names    []string // device:<dk_…> and role:<role_…> names, any of which the peer may be
	Action   string   // what its grants must allow, offline
	Resource string
}

func (e Expect) check() error {
	if len(e.Names) == 0 && e.Action == "" {
		return errors.New("dbaverify: Expect must say who the peer may be (Names) or what it must be allowed to do (Action)")
	}
	for _, name := range e.Names {
		if !deviceName.MatchString(name) && roleIDOf(name) == "" {
			return errors.New("dbaverify: Expect.Names must list device:<dk_…> and role:<role_…> names")
		}
	}
	if strings.Contains(e.Action, "*") {
		return errors.New("dbaverify: Expect.Action must be one action")
	}
	return nil
}

// keyIDOf is the device key id (dk_…) of a credential.
func keyIDOf(payload *Object, jkt string) string {
	if dk := memberString(payload, "dk"); deviceKeyID.MatchString(dk) {
		return dk
	}
	return "dk_" + jkt
}

// judge decides whether a verified peer is who is expected, and may do what is needed.
func (v *Verifier) judge(ctx context.Context, cred *Credential, e Expect) (*Decision, error) {
	from := keyIDOf(cred.Payload, cred.Claims.JKT)
	if len(e.Names) > 0 && !containsString(e.Names, "device:"+from) {
		known, unread := false, false
		for _, name := range e.Names {
			if id := roleIDOf(name); id != "" && !known {
				role := v.ReadRole(ctx, id, cred)
				unread = unread || role == nil
				known = role != nil && containsString(role.Members, from)
			}
		}
		if !known && unread {
			return nil, fail("role_unavailable", "A role the peer might hold could not be read")
		}
		if !known {
			return nil, fail("wrong_peer", "The peer is "+from+", which is none of the expected names")
		}
	}
	if e.Action == "" {
		return &Decision{Allow: true, Status: 200, Code: "ok", Reasons: [][]string{}, Credential: cred, Kind: "peer", Device: cred.Claims.Subject, Account: cred.Claims.Account, CredentialID: cred.Claims.CredentialID}, nil
	}
	d := v.Decide(cred, Check{Action: e.Action, Resource: e.Resource, Net: v.ResolveNet(ctx, cred)}, nil, nil)
	d.Kind = "peer"
	return d, nil
}

// refusedPeer is the Decision for a peer that did not verify; other errors are not the peer's fault.
func refusedPeer(err error) (*Decision, error) {
	var ve *VerificationError
	if !errors.As(err, &ve) {
		return nil, err
	}
	status := ve.HTTPStatus()
	if strings.HasSuffix(ve.Code, "_unavailable") {
		status = 503
	}
	return &Decision{Status: status, Code: ve.Code, Message: ve.Message, Reasons: [][]string{}, Kind: "peer"}, nil
}

// PeerHello starts a handshake. PeerMessage is each of the two messages that follow it.
type PeerHello struct {
	From      string `json:"from"`
	Challenge string `json:"chal"`
}

// PeerMessage carries a device's credential and its proof.
type PeerMessage struct {
	Credential string `json:"credential"`
	Proof      string `json:"proof"`
}

// PeerOptions configure NewPeer.
type PeerOptions struct {
	Key        *ecdsa.PrivateKey
	Credential string // this device's compact JWS
	Expect     Expect
	Binding    string       // the same string on both sides of one channel, such as a TLS exporter; or ""
	Now        func() int64 // Unix seconds; nil means the current time
}

// Peer is one side of one handshake (make a new one each time):
//
//	A: Hello()         → send it to B
//	B: Answer(hello)   → send it to A
//	A: Finish(answer)  → if Allow, A knows B; send the message to B
//	B: Accept(finish)  → if Allow, B knows A
type Peer struct {
	v               *Verifier
	o               PeerOptions
	claims          Claims
	me, chal, other string
	state           string
}

// NewPeer makes one side of a handshake. v is the verifier for the site the peer's credential is for.
func NewPeer(v *Verifier, o PeerOptions) (*Peer, error) {
	if err := o.Expect.check(); err != nil {
		return nil, err
	}
	decoded, err := DecodeJWS(o.Credential)
	if err != nil {
		return nil, err
	}
	if o.Now == nil {
		o.Now = func() int64 { return time.Now().Unix() }
	}
	chal := make([]byte, 32)
	if _, err := rand.Read(chal); err != nil {
		return nil, err
	}
	claims := claimsFrom(decoded.Payload)
	return &Peer{v: v, o: o, claims: claims, me: "device:" + keyIDOf(decoded.Payload, claims.JKT), chal: B64U(chal), state: "new"}, nil
}

func (p *Peer) step(before, after string) error {
	if p.state != before {
		return errors.New("dbaverify: this side of the handshake is " + p.state + "; make a new Peer for each handshake")
	}
	p.state = after
	return nil
}

func (p *Peer) prove(use, to, peerChallenge, challenge string) (*PeerMessage, error) {
	proof, err := CreatePeerProof(p.o.Key, p.claims, PeerProof{Use: use, To: to, PeerChallenge: peerChallenge, Challenge: challenge, CB: p.o.Binding, Now: p.o.Now()})
	if err != nil {
		return nil, err
	}
	return &PeerMessage{Credential: p.o.Credential, Proof: proof}, nil
}

func (p *Peer) check(ctx context.Context, sent PeerMessage, use string) (*Credential, string, *Object, error) {
	cred, err := p.v.Verify(ctx, sent.Credential, "device")
	if err != nil {
		return nil, "", nil, err
	}
	from := "device:" + keyIDOf(cred.Payload, cred.Claims.JKT)
	if from == p.me {
		return nil, "", nil, fail("own_device", "The peer is this same device")
	}
	if p.other != "" && from != p.other {
		return nil, "", nil, fail("wrong_peer", "The device that finished the handshake is not the one that started it")
	}
	proof, err := VerifyPeerProof(sent.Proof, cred, PeerProof{Use: use, To: p.me, PeerChallenge: p.chal, CB: p.o.Binding, Now: p.o.Now()})
	if err != nil {
		return nil, "", nil, err
	}
	return cred, from, proof.Payload, nil
}

// Hello starts the handshake.
func (p *Peer) Hello() (*PeerHello, error) {
	if err := p.step("new", "waiting for an answer"); err != nil {
		return nil, err
	}
	return &PeerHello{From: p.me, Challenge: p.chal}, nil
}

// Answer identifies this device to whoever said hello. A malformed hello, or one from this same
// device, is a VerificationError.
func (p *Peer) Answer(hello PeerHello) (*PeerMessage, error) {
	if err := p.step("new", "waiting for the finish"); err != nil {
		return nil, err
	}
	if !deviceName.MatchString(hello.From) || !challengePattern.MatchString(hello.Challenge) {
		return nil, fail("invalid_peer_proof", `Expected a hello: { from: "device:dk_…", chal }`)
	}
	if hello.From == p.me {
		return nil, fail("own_device", "The peer is this same device")
	}
	p.other = hello.From
	return p.prove("answer", hello.From, hello.Challenge, p.chal)
}

// Finish checks the peer's answer. The message to send back is nil unless the peer is allowed: only
// then does it learn who this device is.
func (p *Peer) Finish(ctx context.Context, answer PeerMessage) (*Decision, *PeerMessage, error) {
	if err := p.step("waiting for an answer", "finished"); err != nil {
		return nil, nil, err
	}
	cred, from, claims, err := p.check(ctx, answer, "answer")
	var d *Decision
	if err == nil {
		d, err = p.v.judge(ctx, cred, p.o.Expect)
	}
	if err != nil {
		d, err = refusedPeer(err)
		return d, nil, err
	}
	if !d.Allow {
		return d, nil, nil
	}
	finish, err := p.prove("finish", from, memberString(claims, "chal"), "")
	return d, finish, err
}

// Accept checks the peer's finish.
func (p *Peer) Accept(ctx context.Context, finish PeerMessage) (*Decision, error) {
	if err := p.step("waiting for the finish", "finished"); err != nil {
		return nil, err
	}
	cred, _, _, err := p.check(ctx, finish, "finish")
	if err != nil {
		return refusedPeer(err)
	}
	d, err := p.v.judge(ctx, cred, p.o.Expect)
	if err != nil {
		return refusedPeer(err)
	}
	return d, nil
}

// CreateServerProof is the server's half over HTTP: it adds to h the headers that tell the client
// which device answered a request whose DPoP proof was verified (auth, from AuthenticateRequest).
func CreateServerProof(h http.Header, key *ecdsa.PrivateKey, credential string, auth *AuthResult, url string, now int64) error {
	decoded, err := DecodeJWS(credential)
	if err != nil {
		return err
	}
	if auth.Proof == nil {
		return errors.New("dbaverify: CreateServerProof needs a request with a DPoP proof")
	}
	at, err := Htu(url)
	if err != nil {
		return err
	}
	proof, err := CreatePeerProof(key, claimsFrom(decoded.Payload), PeerProof{Use: "server", To: "device:" + keyIDOf(auth.Credential.Payload, auth.Credential.Claims.JKT), PeerChallenge: auth.Proof.JTI, HTU: at, Now: now})
	if err != nil {
		return err
	}
	h.Set("DBA-Server-Credential", credential)
	h.Set("DBA-Server-Proof", proof)
	return nil
}

// VerifyServerProof is the client's check of those headers. credential is its own, dpop the DPoP
// proof it sent and url the address it asked. It proves which device took part, not that the body is
// unchanged: TLS does that.
func (v *Verifier) VerifyServerProof(ctx context.Context, h http.Header, credential, dpop, url string, expect Expect) (*Decision, error) {
	if err := expect.check(); err != nil {
		return nil, err
	}
	mine, err := DecodeJWS(credential)
	if err != nil {
		return nil, err
	}
	sent, err := DecodeJWS(dpop)
	if err != nil {
		return nil, err
	}
	at, err := Htu(url)
	if err != nil {
		return nil, err
	}
	theirs, proof := h.Get("DBA-Server-Credential"), h.Get("DBA-Server-Proof")
	if theirs == "" || proof == "" {
		return refusedPeer(fail("server_proof_required", "The server did not prove which device it is"))
	}
	cred, err := v.Verify(ctx, theirs, "device")
	if err != nil {
		return refusedPeer(err)
	}
	me := "device:" + keyIDOf(mine.Payload, claimsFrom(mine.Payload).JKT)
	if _, err := VerifyPeerProof(proof, cred, PeerProof{Use: "server", To: me, PeerChallenge: memberString(sent.Payload, "jti"), HTU: at, Now: v.clock()}); err != nil {
		return refusedPeer(err)
	}
	d, err := v.judge(ctx, cred, expect)
	if err != nil {
		return refusedPeer(err)
	}
	return d, nil
}
