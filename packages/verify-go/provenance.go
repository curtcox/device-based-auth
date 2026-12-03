package dbaverify

// Provenance statements (typ "dba-provenance+jwt", spec/provenance.md), a port of
// packages/verify/src/provenance.js that passes spec/vectors/provenance.json: devicebasedauth.org's
// signed record that a publisher put content with a given SHA-256 on a site, where it came from
// and how DBA knows that.

import (
	"errors"
	"fmt"
	"regexp"
	"strings"
)

// ProvenanceTyp is the JWS typ of a provenance statement.
const ProvenanceTyp = "dba-provenance+jwt"

// ProvenanceAssertedBy lists how DBA can know a source (spec/provenance.md §3).
var ProvenanceAssertedBy = []string{"publisher", "workload", "proxy"}

// ProvenanceKind is one source kind: its required and optional members and what made the content.
type ProvenanceKind struct {
	Required, Optional []string
	Made               string
}

var (
	githubRepo  = []string{"repository", "repository_id", "sha"}
	microsoft   = ProvenanceKind{Required: []string{"drive_id", "item_id", "version"}, Made: "Microsoft 365"}
	googleFile  = ProvenanceKind{Required: []string{"file_id", "revision"}, Made: "Google Workspace"}
	urlOnly     = func(made string) ProvenanceKind { return ProvenanceKind{Optional: []string{"url"}, Made: made} }
	provSHA256  = regexp.MustCompile(`^[0-9a-f]{64}$`)
	provMedia   = regexp.MustCompile(`^[a-z0-9][a-z0-9!#$&^_.+-]{0,126}/[a-z0-9][a-z0-9!#$&^_.+-]{0,126}$`)
	provHTTPS   = regexp.MustCompile(`^https://[^\s/?#]+(?:[/?#]\S*)?$`)
	provJTI     = regexp.MustCompile(`^prv_[0-9A-Z]{16}$`)
	provClaims  = map[string]bool{"iss": true, "aud": true, "sub": true, "jti": true, "iat": true, "content": true, "source": true}
	provContent = map[string]bool{"sha256": true, "size": true, "media_type": true}
)

// ProvenanceKinds are the source kinds of spec/provenance.md §2.
var ProvenanceKinds = map[string]ProvenanceKind{
	"upload":               {},
	"github.commit":        {Required: githubRepo, Optional: []string{"path", "ref"}},
	"github.release":       {Required: append(append([]string{}, githubRepo...), "tag"), Optional: []string{"asset"}},
	"github.gist":          {Required: []string{"gist_id", "revision"}, Optional: []string{"path"}},
	"github.actions":       {Required: append(append([]string{}, githubRepo...), "ref", "workflow_ref", "run_id"), Optional: []string{"github_host"}},
	"claude.artifact":      {Optional: []string{"url", "version_id"}, Made: "Claude"},
	"claude.file":          {Required: []string{"file_id"}, Made: "Claude"},
	"chatgpt.work":         urlOnly("ChatGPT"),
	"chatgpt.site":         urlOnly("ChatGPT"),
	"codex":                urlOnly("Codex"),
	"microsoft.onedrive":   microsoft,
	"microsoft.sharepoint": microsoft,
	"microsoft.word":       microsoft,
	"microsoft.excel":      {Required: microsoft.Required, Optional: []string{"worksheet"}, Made: microsoft.Made},
	"microsoft.powerpoint": microsoft,
	"google.drive":         googleFile,
	"google.docs":          googleFile,
	"google.sheets":        googleFile,
	"google.slides":        googleFile,
	"google.photos":        {Required: []string{"media_item_id"}, Made: "Google Photos"},
	"google.ai_studio":     urlOnly("Gemini"),
	"gemini.canvas":        urlOnly("Gemini"),
}

func provShort(v any) bool {
	s, ok := v.(string)
	return ok && jsLength(s) >= 1 && jsLength(s) <= 255
}

func provString(o *Object, key string, re *regexp.Regexp) bool {
	v, _ := o.Get(key)
	s, ok := v.(string)
	return ok && re.MatchString(s)
}

// ValidateProvenancePayload lists the problems with a statement payload (none when valid).
func ValidateProvenancePayload(p *Object) []string {
	if p == nil {
		return []string{"payload must be an object"}
	}
	var problems []string
	add := func(s string) { problems = append(problems, s) }
	if iss, _ := p.Get("iss"); func() bool { _, ok := iss.(string); return !ok }() {
		add("iss is required")
	}
	if aud, _ := p.Get("aud"); !provShort(aud) {
		add("aud must name the site")
	}
	if sub, _ := p.Get("sub"); !provShort(sub) {
		add("sub must name the publisher")
	}
	if !provString(p, "jti", provJTI) {
		add("jti must be prv_ and 16 characters")
	}
	if iat, _ := p.Get("iat"); !isSafeInteger(iat) || iat.(float64) < 0 {
		add("iat must be a NumericDate")
	}
	contentValue, _ := p.Get("content")
	if c, ok := asObject(contentValue); !ok || !provString(c, "sha256", provSHA256) {
		add("content.sha256 must be 64 lower-case hex digits")
	} else {
		if size, has := c.Get("size"); has && (!isSafeInteger(size) || size.(float64) < 0) {
			add("content.size must be a whole number of bytes")
		}
		if c.Has("media_type") && !provString(c, "media_type", provMedia) {
			add("content.media_type must be a media type")
		}
		for _, k := range c.Keys() {
			if !provContent[k] {
				add("content has unknown members")
				break
			}
		}
	}
	sourceValue, _ := p.Get("source")
	s, isObj := asObject(sourceValue)
	var kind ProvenanceKind
	known := false
	if isObj {
		if name, ok := get(s, "kind"); ok {
			if n, isStr := name.(string); isStr {
				kind, known = ProvenanceKinds[n]
			}
		}
	}
	if !known {
		add("source.kind must be a known kind")
	} else {
		by, _ := s.Get("asserted_by")
		if b, ok := by.(string); !ok || !listContains(ProvenanceAssertedBy, b) {
			add("source.asserted_by must be publisher, workload or proxy")
		}
		allowed := map[string]bool{"kind": true, "asserted_by": true}
		for _, k := range kind.Required {
			allowed[k] = true
			if !s.Has(k) {
				add("source." + k + " is required")
			}
		}
		for _, k := range kind.Optional {
			allowed[k] = true
		}
		for _, k := range s.Keys() {
			v, _ := s.Get(k)
			switch {
			case !allowed[k]:
				add("source." + k + " is not allowed")
			case k == "url":
				if u, ok := v.(string); !ok || jsLength(u) > 2048 || !provHTTPS.MatchString(u) {
					add("source.url must be an https URL")
				}
			case k != "kind" && k != "asserted_by" && !provShort(v):
				add("source." + k + " must be a string of 1-255 characters")
			}
		}
	}
	for _, k := range p.Keys() {
		if !provClaims[k] {
			add("unknown claims")
			break
		}
	}
	return problems
}

func listContains(list []string, s string) bool {
	for _, x := range list {
		if x == s {
			return true
		}
	}
	return false
}

// ProvenanceMadeWith is what made the content ("Claude", "Microsoft 365", …), or "".
func ProvenanceMadeWith(p *Object) string {
	source, _ := p.Get("source")
	name, _ := get(source, "kind")
	n, _ := name.(string)
	return ProvenanceKinds[n].Made
}

// ProvenanceOptions configure VerifyProvenance.
type ProvenanceOptions struct {
	JWKS     *JWKS
	Issuer   string // default DefaultIssuer
	Audience string // your site; "" skips the check
	SHA256   string // the content's hash (lower-case hex); "" skips the check
}

// VerifyProvenance verifies a provenance statement and returns its payload. Errors carry the codes
// invalid_format, wrong_type, unknown_kid, invalid_signature, wrong_issuer, invalid_claims,
// wrong_audience and wrong_content. Statements do not expire: verify once at publish and keep the
// result.
func VerifyProvenance(jws string, opts ProvenanceOptions) (*Object, error) {
	issuer := opts.Issuer
	if issuer == "" {
		issuer = DefaultIssuer
	}
	decoded, err := DecodeJWS(jws)
	if err != nil {
		return nil, fail("invalid_format", "Provenance statement is not a compact JWS")
	}
	if typ, _ := decoded.Header.Get("typ"); !strictEqual(typ, ProvenanceTyp) {
		return nil, fail("wrong_type", "Expected typ "+ProvenanceTyp)
	}
	kid, kidPresent := decoded.Header.Get("kid")
	jwk, ok := opts.JWKS.Find(kid, kidPresent)
	if !ok {
		return nil, fail("unknown_kid", "Unknown signing key "+jsToString(kid))
	}
	if _, err := VerifyJWS(jws, jwk); err != nil {
		if errors.Is(err, ErrInvalidSignature) {
			return nil, fail("invalid_signature", "Provenance signature does not verify")
		}
		return nil, fmt.Errorf("dbaverify: issuer key %s: %w", jsToString(kid), err)
	}
	p := decoded.Payload
	if iss, _ := p.Get("iss"); !strictEqual(iss, issuer) {
		return nil, fail("wrong_issuer", "Issuer is not "+issuer)
	}
	if problems := ValidateProvenancePayload(p); len(problems) > 0 {
		return nil, fail("invalid_claims", strings.Join(problems, "; "))
	}
	if aud, _ := p.Get("aud"); opts.Audience != "" && aud != opts.Audience {
		return nil, fail("wrong_audience", "Statement is not for "+opts.Audience)
	}
	content, _ := p.Get("content")
	if sha, _ := get(content, "sha256"); opts.SHA256 != "" && sha != opts.SHA256 {
		return nil, fail("wrong_content", "Statement is for other content")
	}
	return p, nil
}
