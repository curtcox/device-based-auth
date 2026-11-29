package dbaverify

import (
	"strings"
	"testing"
)

// spec/vectors/standard-webhooks.json, checked exactly as
// packages/verify/src/standard-webhooks.test.js does for the JavaScript reference.

func TestStandardWebhookVectors(t *testing.T) {
	v := loadVectors(t, "standard-webhooks.json")
	signs, _ := v.Get("sign")
	for _, item := range signs.([]any) {
		ts := num(item, "timestamp")
		got, err := SignStandardWebhook(str(item, "secret"), str(item, "id"), int64(*ts), str(item, "body"))
		if err != nil || got["webhook-signature"] != str(item, "signature") {
			t.Errorf("sign %s: got %v %v, want %s", str(item, "id"), got, err, str(item, "signature"))
		}
	}
	tolerance := int64(*num(v, "tolerance_s"))
	verifies, _ := v.Get("verify")
	for _, item := range verifies.([]any) {
		headersValue, _ := get(item, "headers")
		headers, _ := asObject(headersValue)
		lookup := func(name string) string {
			for _, k := range headers.Keys() {
				if strings.ToLower(k) == name {
					s, _ := get(headers, k)
					str, _ := s.(string)
					return str
				}
			}
			return ""
		}
		secretsValue, _ := get(item, "secrets")
		var secrets []string
		for _, s := range secretsValue.([]any) {
			secrets = append(secrets, s.(string))
		}
		result := VerifyStandardWebhook(lookup, str(item, "body"), secrets, int64(*num(item, "now")), tolerance)
		expected, _ := get(item, "expected")
		wantOK, _ := get(expected, "ok")
		if result.OK != wantOK.(bool) || (!result.OK && result.Reason != str(expected, "reason")) {
			t.Errorf("verify %s: got %+v, want %v", str(item, "name"), result, expected)
		}
	}
}

func TestStandardWebhookRoundTrip(t *testing.T) {
	secret := NewWebhookSecret()
	signed, err := SignStandardWebhook(secret, "evt_1", 100, "{}")
	if err != nil {
		t.Fatal(err)
	}
	if r := VerifyStandardWebhook(func(n string) string { return signed[n] }, "{}", []string{secret}, 100, 300); !r.OK {
		t.Fatalf("round trip failed: %+v", r)
	}
	if _, err := SignStandardWebhook("nope", "a", 1, ""); err == nil {
		t.Fatal("accepted a malformed secret")
	}
	if _, err := SignStandardWebhook(secret, "a.b", 1, ""); err == nil {
		t.Fatal("accepted an id with a dot")
	}
}
