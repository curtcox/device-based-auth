package dbaverify

import (
	"context"
	"encoding/json"
	"net"
	"net/http"
	"strconv"
)

// CloudflareLocation reads Cloudflare's request headers into a network location. Use it only
// when every request reaches the server through Cloudflare: anyone can send these headers
// directly. Country comes from CF-IPCountry; region and coordinates need Cloudflare's
// "Add visitor location headers" managed transform.
func CloudflareLocation(r *http.Request) *NetworkLocation {
	loc := &NetworkLocation{IP: r.Header.Get("CF-Connecting-IP"), Country: r.Header.Get("CF-IPCountry")}
	if loc.Country == "XX" || loc.Country == "T1" { // unknown, Tor
		loc.Country = ""
	}
	if code := r.Header.Get("CF-Region-Code"); loc.Country != "" && code != "" {
		loc.Region = loc.Country + "-" + code
	}
	parse := func(name string) *float64 {
		if f, err := strconv.ParseFloat(r.Header.Get(name), 64); err == nil {
			return &f
		}
		return nil
	}
	loc.Lat, loc.Lon = parse("CF-IPLatitude"), parse("CF-IPLongitude")
	if loc.Country == "" && loc.IP == "" && loc.Lat == nil {
		return nil
	}
	return loc
}

// RemoteAddrLocation uses the TCP peer address. Use it only when clients connect directly;
// behind a proxy every request would appear to come from the proxy's network.
func RemoteAddrLocation(r *http.Request) *NetworkLocation {
	host, _, err := net.SplitHostPort(r.RemoteAddr)
	if err != nil || host == "" {
		return nil
	}
	return &NetworkLocation{IP: host}
}

type contextKey int

const (
	decisionKey contextKey = iota
	siteResultKey
)

// DecisionFromContext returns the Decision stored by Verifier.Middleware.
func DecisionFromContext(ctx context.Context) *Decision {
	d, _ := ctx.Value(decisionKey).(*Decision)
	return d
}

// writeError writes the repository's JSON error shape, { error, code, ... }.
func writeError(w http.ResponseWriter, status int, code, message string, extra map[string]any) {
	body := map[string]any{"error": message, "code": code}
	if message == "" {
		body["error"] = code
	}
	for k, v := range extra {
		body[k] = v
	}
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(body)
}

// Middleware returns HTTP middleware that lets a request through only when its credential
// allows the action check(r) names. Denials get a JSON error with the decision's status and
// code; the allowed Decision is available to handlers through DecisionFromContext.
func (v *Verifier) Middleware(check func(*http.Request) Check) func(http.Handler) http.Handler {
	return func(next http.Handler) http.Handler {
		return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			d, err := v.VerifyRequest(r, check(r))
			if err != nil {
				writeError(w, 500, "verifier_error", "Credential verification failed", nil)
				return
			}
			if !d.Allow {
				if d.DPoPNonce != "" {
					w.Header().Set("WWW-Authenticate", `DPoP error="use_dpop_nonce", algs="ES256"`)
					w.Header().Set("DPoP-Nonce", d.DPoPNonce)
				}
				writeError(w, d.Status, d.Code, d.Message, map[string]any{"reasons": d.Reasons})
				return
			}
			next.ServeHTTP(w, r.WithContext(context.WithValue(r.Context(), decisionKey, d)))
		})
	}
}
