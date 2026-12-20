package dbaverify

// deviceJWS says what a JWS signed by a device's key must be (port of packages/verify/src/device-jws.js).
type deviceJWS struct {
	Typ, What, Invalid string // its typ, its name in messages, and the code for a malformed header
	MaxLength          int
}

// verify checks what every such JWS is checked for first: its type, that the key in its header is
// the (verified) credential's, the signature, and that it names the credential.
func (d deviceJWS) verify(jws string, credential *Credential) (*DecodedJWS, error) {
	decoded, err := decodeJWSLimit(jws, d.MaxLength)
	if err != nil {
		return nil, fail("invalid_format", d.What+" is not a compact JWS")
	}
	h := decoded.Header
	typ, _ := h.Get("typ")
	alg, _ := h.Get("alg")
	if !strictEqual(typ, d.Typ) || !strictEqual(alg, "ES256") {
		return nil, fail("wrong_type", d.What+" must have typ "+d.Typ+" and alg ES256")
	}
	jwk, _ := h.Get("jwk")
	thumbprint, err := JWKThumbprint(jwk)
	if err != nil {
		return nil, fail(d.Invalid, d.What+" header jwk is not a P-256 key")
	}
	if credential == nil || credential.Claims.JKT == "" || thumbprint != credential.Claims.JKT {
		return nil, fail("key_mismatch", d.What+" was not signed by the credential key")
	}
	if _, err := verifyJWSLimit(jws, jwk, d.MaxLength); err != nil {
		return nil, fail("invalid_signature", d.What+" signature does not verify")
	}
	if cid, _ := h.Get("cid"); !strictEqual(cid, credential.Claims.CredentialID) {
		return nil, fail("wrong_credential", d.What+" names another credential")
	}
	return decoded, nil
}
