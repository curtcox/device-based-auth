package dbaverify

import (
	"strings"
	"testing"
)

// spec/vectors/web-bot-auth.json, checked exactly as packages/verify/src/web-bot-auth.test.js
// does for the JavaScript reference.

func TestWebBotAuthVectors(t *testing.T) {
	v := loadVectors(t, "web-bot-auth.json")
	dirValue, _ := get(v, "directories")
	dirObject, _ := asObject(dirValue)
	directories := map[string][]Ed25519JWK{}
	for _, agent := range dirObject.Keys() {
		keys, _ := get(dirObject, agent)
		keyList, _ := get(keys, "keys")
		for _, k := range keyList.([]any) {
			directories[agent] = append(directories[agent], Ed25519JWK{Kty: str(k, "kty"), Crv: str(k, "crv"), X: str(k, "x")})
		}
	}
	if tp, _ := Ed25519Thumbprint(directories["https://chatgpt.com"][0]); tp != str(mustGet(v, "keyids"), "chatgpt") {
		t.Errorf("thumbprint %s", tp)
	}
	cases, _ := get(v, "verify")
	if len(cases.([]any)) < 15 {
		t.Fatal("too few vectors")
	}
	for _, item := range cases.([]any) {
		request, _ := get(item, "request")
		headersValue, _ := get(request, "headers")
		headers, _ := asObject(headersValue)
		lookup := func(name string) (string, bool) {
			for _, k := range headers.Keys() {
				if strings.ToLower(k) == name {
					s, _ := get(headers, k)
					value, _ := s.(string)
					return value, true
				}
			}
			return "", false
		}
		result := VerifyWebBotAuth(str(request, "method"), str(request, "url"), lookup, directories, int64(*num(item, "now")), nil)
		expected, _ := get(item, "expected")
		wantOK, _ := get(expected, "ok")
		bad := result.OK != wantOK.(bool)
		if wantOK.(bool) {
			nonce, _ := get(expected, "nonce")
			wantNonce, _ := nonce.(string)
			bad = bad || result.Agent != str(expected, "agent") || result.KeyID != str(expected, "keyid") || result.Label != str(expected, "label") || result.Nonce != wantNonce
		} else {
			bad = bad || result.Reason != str(expected, "reason")
		}
		if bad {
			t.Errorf("%s: got %+v, want %v", str(item, "name"), result, expected)
		}
	}
}

func mustGet(v any, key string) any { x, _ := get(v, key); return x }
