package dbaverify

import "testing"

func TestSiteEventVectors(t *testing.T) {
	v := loadVectors(t, "site-events.json")
	jwks := vectorJWKS(t, loadVectors(t, "credentials.json"))
	cases, _ := v.Get("cases")
	if len(cases.([]any)) < 47 {
		t.Fatal("too few site event vectors")
	}
	now, _ := v.Get("now")
	for _, item := range cases.([]any) {
		t.Run(str(item, "name"), func(t *testing.T) {
			options, _ := get(item, "options")
			opts := SiteEventOptions{JWKS: jwks, Issuer: str(v, "issuer"), Account: str(v, "account"), Now: int64(now.(float64))}
			if value, has := get(options, "issuer"); has {
				opts.Issuer, _ = value.(string)
			}
			if value, has := get(options, "account"); has {
				opts.Account, _ = value.(string)
			}
			if value, has := get(options, "now"); has {
				opts.Now = int64(value.(float64))
			}
			_, err := VerifySiteEvent(str(item, "event"), opts)
			expected, _ := get(item, "expected")
			valid, _ := get(expected, "valid")
			if valid == true {
				if err != nil {
					t.Fatal(err)
				}
			} else if ErrorCode(err) != str(expected, "code") {
				t.Fatalf("got %v; want %s", err, str(expected, "code"))
			}
		})
	}
}
func TestSiteEventTrustedKeys(t *testing.T) {
	v := loadVectors(t, "site-events.json")
	jwks := vectorJWKS(t, loadVectors(t, "credentials.json"))
	now, _ := v.Get("now")
	cases, _ := v.Get("cases")
	event := str(cases.([]any)[0], "event")
	opts := SiteEventOptions{Issuer: str(v, "issuer"), Account: str(v, "account"), Now: int64(now.(float64))}
	opts.JWKS = &JWKS{Keys: append(append([]any{}, jwks.Keys...), jwks.Keys...)}
	if _, err := VerifySiteEvent(event, opts); ErrorCode(err) != "unknown_kid" {
		t.Fatal(err)
	}
	kid, _ := get(jwks.Keys[0], "kid")
	opts.JWKS = &JWKS{Keys: []any{NewObject("kid", kid, "kty", "bad")}}
	if _, err := VerifySiteEvent(event, opts); ErrorCode(err) != "invalid_signature" {
		t.Fatal(err)
	}
	if len(ValidateSiteEventPayload(nil)) != 1 {
		t.Fatal("nil payload accepted")
	}
}
