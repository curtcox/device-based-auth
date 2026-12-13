package dbaverify

import (
	"context"
	"net/url"
	"sync"
)

// The DNS source of net.client.addresses (port of packages/verify/src/dns.js): host names resolved
// over DNS-over-HTTPS (the JSON API of resolvers such as 1.1.1.1), cached for the answer's TTL
// bounded to 30–300 s. An answer is DNSSEC-validated only when the resolver set AD on both the A
// and AAAA answers. A name that cannot be resolved is "unresolved" and matches nothing.

// DefaultDoHEndpoint is Cloudflare's DNS-over-HTTPS JSON endpoint.
const DefaultDoHEndpoint = "https://cloudflare-dns.com/dns-query"

const (
	dnsMinTTL     = 30
	dnsMaxTTL     = 300
	dnsFailureTTL = 5
	dnsMaxNames   = 16
	dnsMaxEntries = 10_000
)

// DNSResolver resolves host names for Context.DNS: {name: {addrs, dnssec} | "unresolved"}.
type DNSResolver interface {
	ResolveAll(ctx context.Context, names []string) map[string]any
}

type dnsEntry struct {
	answer any
	until  int64
}

// DoHResolver resolves names over DNS-over-HTTPS through a Verifier's HTTP client and clock.
type DoHResolver struct {
	v        *Verifier
	endpoint string
	mu       sync.Mutex
	cache    map[string]dnsEntry
}

func (r *DoHResolver) query(ctx context.Context, name, kind string, typ float64) (addrs []any, dnssec bool, ttl int64, ok bool) {
	body, failure, err := r.v.get(ctx, r.endpoint+"?name="+url.QueryEscape(name)+"&type="+kind, "application/dns-json")
	if err != nil || failure != "" {
		return nil, false, 0, false
	}
	parsed, err := ParseJSON(body)
	if err != nil {
		return nil, false, 0, false
	}
	status, _ := get(parsed, "Status")
	// NOERROR (0) or NXDOMAIN (3, the name has no addresses); anything else is a failure.
	if !strictEqual(status, float64(0)) && !strictEqual(status, float64(3)) {
		return nil, false, 0, false
	}
	ad, _ := get(parsed, "AD")
	answers, _ := get(parsed, "Answer")
	list, _ := answers.([]any)
	addrs = []any{}
	ttl = -1
	for _, a := range list {
		t, _ := get(a, "type")
		data, _ := get(a, "data")
		s, isString := data.(string)
		if !strictEqual(t, typ) || !isString {
			continue
		}
		addrs = append(addrs, s)
		recordTTL := int64(dnsMinTTL)
		if v, _ := get(a, "TTL"); isFinite(v) {
			recordTTL = int64(v.(float64))
		}
		if ttl < 0 || recordTTL < ttl {
			ttl = recordTTL
		}
	}
	if ttl < 0 {
		ttl = dnsMinTTL
	}
	return addrs, ad == true, ttl, true
}

func (r *DoHResolver) resolve(ctx context.Context, name string) any {
	t := r.v.clock()
	r.mu.Lock()
	if e, ok := r.cache[name]; ok && e.until > t {
		r.mu.Unlock()
		return e.answer
	}
	r.mu.Unlock()
	var answer any = "unresolved"
	ttl := int64(dnsFailureTTL)
	a, aSec, aTTL, ok1 := r.query(ctx, name, "A", 1)
	aaaa, aaaaSec, aaaaTTL, ok2 := r.query(ctx, name, "AAAA", 28)
	if ok1 && ok2 {
		answer = map[string]any{"addrs": append(a, aaaa...), "dnssec": aSec && aaaaSec}
		ttl = min(dnsMaxTTL, max(dnsMinTTL, min(aTTL, aaaaTTL)))
	}
	r.mu.Lock()
	if len(r.cache) >= dnsMaxEntries {
		for k := range r.cache {
			delete(r.cache, k)
			break
		}
	}
	r.cache[name] = dnsEntry{answer: answer, until: t + ttl}
	r.mu.Unlock()
	return answer
}

// ResolveAll resolves up to 16 distinct names; any beyond that are left out (unresolved).
func (r *DoHResolver) ResolveAll(ctx context.Context, names []string) map[string]any {
	out := map[string]any{}
	for _, name := range names {
		if _, done := out[name]; done || len(out) >= dnsMaxNames {
			continue
		}
		out[name] = r.resolve(ctx, name)
	}
	return out
}

// GrantDNSNames returns every host name the grants name in net.client.addresses.dns.
func GrantDNSNames(grants any) []string {
	names := []string{}
	list, _ := grants.([]any)
	for _, g := range list {
		net, _ := get(g, "net")
		client, _ := get(net, "client")
		addresses, _ := get(client, "addresses")
		dns, _ := get(addresses, "dns")
		listed, _ := get(dns, "names")
		entries, _ := listed.([]any)
		for _, n := range entries {
			if s, ok := n.(string); ok {
				names = append(names, s)
			}
		}
	}
	return names
}
