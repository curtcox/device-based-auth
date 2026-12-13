package dbaverify

import (
	"context"
	"strings"
	"sync"
)

// The named-list source of net.client.addresses (port of packages/verify/src/address-lists.js):
// lists are published by the issuer as signed dba-addresses+jwt documents at the URI the grant
// names. A copy is used for at most MaxAge seconds; when a fetch fails the last good copy is
// served for StaleFor seconds more, then the list is "unavailable" and matches nothing. A copy
// with a lower ver than one already seen is ignored; a tombstone and an expired copy match nothing.

// AddressListTyp is the JWS typ of a published list.
const AddressListTyp = "dba-addresses+jwt"

const (
	addressListMaxAge     = 60
	addressListStaleFor   = 600
	addressListBackoff    = 5
	addressListMaxLists   = 8
	addressListMaxEntries = 10_000
	addressListMaxBytes   = 2 * 1024 * 1024
	addressListClockSkew  = 60
)

// ListRef names one list: its id and the URI it is published at.
type ListRef struct {
	ID  string `json:"id"`
	URI string `json:"uri"`
}

// GrantAddressLists returns every list the grants name in net.client.addresses.lists, once each.
func GrantAddressLists(grants any) []ListRef {
	out := []ListRef{}
	seen := map[string]bool{}
	list, _ := grants.([]any)
	for _, g := range list {
		net, _ := get(g, "net")
		client, _ := get(net, "client")
		addresses, _ := get(client, "addresses")
		lists, _ := get(addresses, "lists")
		entries, _ := lists.([]any)
		for _, e := range entries {
			id, _ := get(e, "id")
			uri, _ := get(e, "uri")
			ids, ok1 := id.(string)
			uris, ok2 := uri.(string)
			if ok1 && ok2 && !seen[ids] {
				seen[ids] = true
				out = append(out, ListRef{ID: ids, URI: uris})
			}
		}
	}
	return out
}

// VerifyAddressList checks one fetched list document against the issuer's keys; its payload, or
// nil when it is not a valid list for this id and URI at time now (Unix seconds).
func VerifyAddressList(jwt string, ref ListRef, issuer string, keys *JWKS, now int64) *Object {
	decoded, err := decodeJWSLimit(jwt, addressListMaxBytes)
	if err != nil {
		return nil
	}
	kid, kidPresent := decoded.Header.Get("kid")
	key, ok := keys.Find(kid, kidPresent)
	typ, _ := decoded.Header.Get("typ")
	if !ok || !strictEqual(typ, AddressListTyp) {
		return nil
	}
	verified, err := verifyJWSLimit(jwt, key, addressListMaxBytes)
	if err != nil {
		return nil
	}
	p := verified.Payload
	iss, _ := p.Get("iss")
	sub, _ := p.Get("sub")
	id, _ := p.Get("id")
	if !strictEqual(iss, issuer) || !strictEqual(sub, ref.URI) || !strictEqual(id, ref.ID) {
		return nil
	}
	ver, _ := p.Get("ver")
	exp, _ := p.Get("exp")
	if !isSafeInteger(ver) || !isSafeInteger(exp) || exp.(float64) < float64(now-addressListClockSkew) {
		return nil
	}
	cidrs, _ := p.Get("cidrs")
	list, isList := cidrs.([]any)
	if !isList {
		return nil
	}
	for _, c := range list {
		if _, isString := c.(string); !isString {
			return nil
		}
	}
	return p
}

type listEntry struct {
	uri                                     string
	ver                                     float64
	list                                    map[string]any // {cidrs, ver}, nil for a tombstone
	exp, freshUntil, goodUntil, failedUntil int64
}

// AddressListResolver fetches, verifies and caches named lists for a Verifier.
type AddressListResolver struct {
	v     *Verifier
	mu    sync.Mutex
	cache map[string]*listEntry
	order []string
}

func (r *AddressListResolver) fetch(ctx context.Context, ref ListRef, t int64) *Object {
	body, failure, err := r.v.get(ctx, ref.URI, "application/jwt")
	if err != nil || failure != "" || len(body) > addressListMaxBytes {
		return nil
	}
	text := strings.TrimSpace(string(body))
	keys, err := r.v.JWKS(ctx, false)
	if err != nil {
		return nil
	}
	if p := VerifyAddressList(text, ref, r.v.issuer, keys, t); p != nil {
		return p
	}
	// A key the cached JWKS does not hold yet: ask once more with a refreshed set.
	if keys, err = r.v.JWKS(ctx, true); err != nil {
		return nil
	}
	return VerifyAddressList(text, ref, r.v.issuer, keys, t)
}

func (r *AddressListResolver) resolve(ctx context.Context, ref ListRef) *listEntry {
	t := r.v.clock()
	r.mu.Lock()
	cached := r.cache[ref.ID]
	same := cached != nil && cached.uri == ref.URI
	if same && (cached.freshUntil > t || cached.failedUntil > t) {
		r.mu.Unlock()
		return cached
	}
	r.mu.Unlock()
	p := r.fetch(ctx, ref, t)
	r.mu.Lock()
	defer r.mu.Unlock()
	cached = r.cache[ref.ID]
	same = cached != nil && cached.uri == ref.URI
	if p != nil {
		ver, _ := p.Get("ver")
		if !same || ver.(float64) >= cached.ver {
			exp, _ := p.Get("exp")
			entry := &listEntry{uri: ref.URI, ver: ver.(float64), exp: int64(exp.(float64)), freshUntil: t + addressListMaxAge, goodUntil: t + addressListMaxAge + addressListStaleFor}
			if deleted, _ := p.Get("deleted"); !truthy(deleted) {
				cidrs, _ := p.Get("cidrs")
				entry.list = map[string]any{"cidrs": cidrs, "ver": ver}
			}
			if _, had := r.cache[ref.ID]; !had {
				if len(r.order) >= addressListMaxEntries {
					delete(r.cache, r.order[0])
					r.order = r.order[1:]
				}
				r.order = append(r.order, ref.ID)
			}
			r.cache[ref.ID] = entry
			return entry
		}
	}
	// A failed fetch or a rolled-back copy: keep serving what we had (until it goes stale).
	if same {
		cached.failedUntil = t + addressListBackoff
		if p != nil {
			cached.freshUntil = t + addressListMaxAge
		}
		return cached
	}
	return nil
}

// ResolveAll returns {list id: {cidrs, ver} | "unavailable"} for up to 8 lists, ready for
// Context.AddressLists.
func (r *AddressListResolver) ResolveAll(ctx context.Context, refs []ListRef) map[string]any {
	t := r.v.clock()
	out := map[string]any{}
	n := 0
	for _, ref := range refs {
		if _, done := out[ref.ID]; done || n >= addressListMaxLists {
			continue
		}
		n++
		e := r.resolve(ctx, ref)
		if e != nil && e.list != nil && e.goodUntil > t && e.exp >= t-addressListClockSkew {
			out[ref.ID] = e.list
		} else {
			out[ref.ID] = "unavailable"
		}
	}
	return out
}
