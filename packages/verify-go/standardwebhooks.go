package dbaverify

// Standard Webhooks (https://www.standardwebhooks.com) signing and verification, a port of
// packages/verify/src/standard-webhooks.js that passes spec/vectors/standard-webhooks.json:
// HMAC-SHA256 over "<id>.<timestamp>.<body>" with the base64-decoded secret after "whsec_", sent
// as webhook-id, webhook-timestamp and webhook-signature "v1,<base64>" (several, space-separated,
// during a secret rotation).

import (
	"crypto/hmac"
	"crypto/rand"
	"crypto/sha256"
	"encoding/base64"
	"errors"
	"regexp"
	"strconv"
	"strings"
)

// StandardWebhookTolerance is how far, in seconds, a delivery's timestamp may be from now.
const StandardWebhookTolerance = 300

var webhookID = regexp.MustCompile(`^[\x21-\x7e]{1,256}$`)
var webhookTimestamp = regexp.MustCompile(`^\d{1,12}$`)

func webhookSecret(secret string) ([]byte, error) {
	if !strings.HasPrefix(secret, "whsec_") {
		return nil, errors.New("secret must start with whsec_")
	}
	raw, err := base64.StdEncoding.DecodeString(secret[len("whsec_"):])
	if err != nil {
		return nil, errors.New("secret is not base64")
	}
	if len(raw) < 24 || len(raw) > 64 {
		return nil, errors.New("secret must be 24 to 64 bytes")
	}
	return raw, nil
}

func webhookMAC(secret, content string) ([]byte, error) {
	key, err := webhookSecret(secret)
	if err != nil {
		return nil, err
	}
	mac := hmac.New(sha256.New, key)
	mac.Write([]byte(content))
	return mac.Sum(nil), nil
}

// NewWebhookSecret returns a new random secret: whsec_ + base64 of 32 bytes.
func NewWebhookSecret() string {
	b := make([]byte, 32)
	if _, err := rand.Read(b); err != nil {
		panic(err)
	}
	return "whsec_" + base64.StdEncoding.EncodeToString(b)
}

// SignStandardWebhook signs one delivery and returns the three headers to send.
func SignStandardWebhook(secret, id string, timestamp int64, body string) (map[string]string, error) {
	if !webhookID.MatchString(id) || strings.Contains(id, ".") {
		return nil, errors.New(`id must be 1-256 printable characters without "."`)
	}
	if timestamp < 0 {
		return nil, errors.New("timestamp must be whole seconds")
	}
	ts := strconv.FormatInt(timestamp, 10)
	mac, err := webhookMAC(secret, id+"."+ts+"."+body)
	if err != nil {
		return nil, err
	}
	return map[string]string{"webhook-id": id, "webhook-timestamp": ts, "webhook-signature": "v1," + base64.StdEncoding.EncodeToString(mac)}, nil
}

// WebhookResult is the outcome of VerifyStandardWebhook. Reason is missing_headers, stale or
// bad_signature when OK is false.
type WebhookResult struct {
	OK        bool
	Reason    string
	ID        string
	Timestamp int64
}

// VerifyStandardWebhook verifies one delivery against any of secrets (old and new during a
// rotation). header looks a header up by its lower-case name; now and tolerance are seconds.
func VerifyStandardWebhook(header func(string) string, body string, secrets []string, now, tolerance int64) WebhookResult {
	id, ts, sig := header("webhook-id"), header("webhook-timestamp"), header("webhook-signature")
	if id == "" || ts == "" || sig == "" {
		return WebhookResult{Reason: "missing_headers"}
	}
	if !webhookTimestamp.MatchString(ts) {
		return WebhookResult{Reason: "stale"}
	}
	t, _ := strconv.ParseInt(ts, 10, 64)
	if d := now - t; d > tolerance || -d > tolerance {
		return WebhookResult{Reason: "stale"}
	}
	var offered [][]byte
	for _, part := range strings.Split(sig, " ") {
		version, value, ok := strings.Cut(part, ",")
		if !ok || version != "v1" || value == "" {
			continue
		}
		if b, err := base64.StdEncoding.DecodeString(value); err == nil {
			offered = append(offered, b)
		}
	}
	for _, secret := range secrets {
		expected, err := webhookMAC(secret, id+"."+strconv.FormatInt(t, 10)+"."+body)
		if err != nil {
			continue
		}
		for _, candidate := range offered {
			if hmac.Equal(candidate, expected) {
				return WebhookResult{OK: true, ID: id, Timestamp: t}
			}
		}
	}
	return WebhookResult{Reason: "bad_signature"}
}
