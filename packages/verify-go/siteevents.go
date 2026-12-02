package dbaverify

// Bounded site-event+jwt envelopes (spec/site-events.md). No implicit HTTP or replay store.
import (
	"regexp"
	"strconv"
	"strings"
	"time"
)

const (
	SiteEventTyp       = "site-event+jwt"
	SiteEventMaxAge    = 600
	SiteEventMaxLength = 4096
)

var SiteEventTypes = []string{"balance.low", "balance.deposited", "transfer.completed", "account.frozen", "account.link_removed", "credential.revoked", "run.finished", "run.failed", "content.published", "content.expiring", "alias.expiring", "endpoint.failed",
	"anthropic.link_failed", "anthropic.link_limited", "openai.link_failed", "openai.link_limited", "microsoft.link_failed", "microsoft.link_limited", "google.link_failed", "google.link_limited",
	"github.event", "microsoft.event", "google.event"}
var siteEventID = regexp.MustCompile(`^[A-Za-z0-9_.:-]{1,128}$`)
var siteEventOrigin = regexp.MustCompile(`^(?:https://[a-z0-9](?:[a-z0-9.-]*[a-z0-9])?|http://(?:localhost|127\.0\.0\.1|\[::1\]))(?::[1-9][0-9]{0,4})?$`)
var siteEventPort = regexp.MustCompile(`:([0-9]+)$`)

func siteID(value any) bool { s, ok := value.(string); return ok && siteEventID.MatchString(s) }
func siteOrigin(value any) bool {
	s, ok := value.(string)
	if !ok || len(s) > 255 || !siteEventOrigin.MatchString(s) {
		return false
	}
	if port := siteEventPort.FindStringSubmatch(s); port != nil {
		n, err := strconv.Atoi(port[1])
		return err == nil && n <= 65535
	}
	return true
}

// ValidateSiteEventPayload checks shape; signed data remains untrusted application input.
func ValidateSiteEventPayload(p *Object) []string {
	if p == nil {
		return []string{"payload must be an object"}
	}
	var problems []string
	iss, _ := p.Get("iss")
	if !siteOrigin(iss) {
		problems = append(problems, "iss must be an HTTPS origin (or HTTP loopback)")
	}
	acct, _ := p.Get("acct")
	if !siteID(acct) {
		problems = append(problems, "acct must name the DBA account")
	}
	jti, _ := p.Get("jti")
	if !siteID(jti) {
		problems = append(problems, "jti must be an event identifier")
	}
	iat, _ := p.Get("iat")
	if !isSafeInteger(iat) || iat.(float64) < 0 {
		problems = append(problems, "iat must be a NumericDate")
	}
	kind, _ := p.Get("type")
	k, ok := kind.(string)
	if !ok || !listContains(SiteEventTypes, k) {
		problems = append(problems, "type must be a known site event")
	}
	data, _ := p.Get("data")
	if _, ok := asObject(data); !ok {
		problems = append(problems, "data must be an object")
	}
	return problems
}

// SiteEventOptions requires explicit trusted keys, emitting site and recipient DBA account.
// Now is seconds since the epoch; zero uses the current time, as other verifier options do.
type SiteEventOptions struct {
	JWKS            *JWKS
	Issuer, Account string
	Now             int64
}

// VerifySiteEvent verifies one bounded envelope, returning its payload. It never fetches keys.
func VerifySiteEvent(jws string, opts SiteEventOptions) (*Object, error) {
	if len(jws) > SiteEventMaxLength {
		return nil, fail("invalid_format", "Site event is not a bounded compact JWS")
	}
	decoded, err := DecodeJWS(jws)
	if err != nil {
		return nil, fail("invalid_format", "Site event is not a bounded compact JWS")
	}
	h, p := decoded.Header, decoded.Payload
	typ, _ := h.Get("typ")
	if typ != SiteEventTyp {
		return nil, fail("wrong_type", "Expected typ "+SiteEventTyp)
	}
	if h.Has("crit") || h.Has("b64") {
		return nil, fail("invalid_format", "Unsupported JWS extension")
	}
	kid, _ := h.Get("kid")
	ks, kidOK := kid.(string)
	matches := []any{}
	if opts.JWKS != nil && kidOK && len(ks) > 0 && len(ks) <= 128 {
		for _, key := range opts.JWKS.Keys {
			id, _ := get(key, "kid")
			if strictEqual(id, kid) {
				matches = append(matches, key)
			}
		}
	}
	if len(matches) != 1 {
		return nil, fail("unknown_kid", "Expected one trusted key for the event kid")
	}
	if _, err := VerifyJWS(jws, matches[0]); err != nil {
		return nil, fail("invalid_signature", "Site event signature does not verify")
	}
	iss, _ := p.Get("iss")
	if !siteOrigin(opts.Issuer) || iss != opts.Issuer {
		return nil, fail("wrong_issuer", "Site event is not from the configured issuer")
	}
	if problems := ValidateSiteEventPayload(p); len(problems) > 0 {
		return nil, fail("invalid_claims", strings.Join(problems, "; "))
	}
	account, _ := p.Get("acct")
	if !siteID(opts.Account) || account != opts.Account {
		return nil, fail("wrong_account", "Site event is not for the configured DBA account")
	}
	now := opts.Now
	if now == 0 {
		now = time.Now().Unix()
	}
	if now < 0 || now > 9007199254740991 {
		return nil, fail("invalid_options", "now must be a NumericDate")
	}
	iat, _ := p.Get("iat")
	at := int64(iat.(float64))
	if at > now+ClockSkew || at < now-SiteEventMaxAge {
		return nil, fail("stale_event", "Site event is too old or from the future")
	}
	return p, nil
}
