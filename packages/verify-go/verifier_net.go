package dbaverify

import (
	"context"
	"math"
	"net/http"
	"sync"
)

// NetResolved is what a Verifier looked up for the grants' net rules (spec/evaluation.md §3.10),
// as JSON-shaped data: AddressLists {list id: {cidrs, ver} | "unavailable"}, DNS {name: {addrs,
// dnssec} | "unresolved"}, Route (a verified relay route) and RouteError.
type NetResolved struct {
	AddressLists, DNS, Route, RouteError any
	// AreaLists and HoursLists are the named lists of where.lists and when.lists (spec/lists.md §2).
	AreaLists, HoursLists any
	// Roles are the roles named in resources (spec/roles.md).
	Roles any
}

type rttReuseEntry struct {
	rttMs float64
	until int64
}

var rttReuseMu sync.Mutex

func (v *Verifier) setUpNet() error {
	if !v.opts.DisableAddressLists {
		v.lists = newListResolver(v, AddressListTyp, addressBody, nil)
	}
	if !v.opts.DisableNamedLists {
		v.areaLists = newListResolver(v, AreaListTyp, areaBody, func(p *Object) bool { a, _ := p.Get("areas"); _, ok := a.([]any); return ok })
		v.hoursLists = newListResolver(v, HoursListTyp, hoursBody, func(p *Object) bool { w, _ := p.Get("windows"); _, ok := w.([]any); return ok })
		v.roles = newListResolver(v, RoleTyp, roleBody, func(p *Object) bool { m, _ := p.Get("members"); _, ok := m.([]any); return ok })
	}
	v.dns = v.opts.DNS
	if v.dns == nil && v.opts.ResolveDNS {
		v.dns = &DoHResolver{v: v, endpoint: DefaultDoHEndpoint, cache: map[string]dnsEntry{}}
	}
	if v.opts.RttSecret != nil {
		c, err := NewRttChallenger(v.opts.RttSecret, v.opts.RttNow)
		if err != nil {
			return err
		}
		v.rtt, v.rttReuse = c, map[string]rttReuseEntry{}
	}
	return nil
}

// ResolveNet fetches the named address, area and hours lists and resolves the DNS names a
// credential's grants need (each only when this verifier is set up for it).
func (v *Verifier) ResolveNet(ctx context.Context, cred *Credential) *NetResolved {
	out := &NetResolved{}
	grants, _ := cred.Payload.Get("grants")
	if v.lists != nil {
		if refs := GrantAddressLists(grants); len(refs) > 0 {
			out.AddressLists = v.lists.ResolveAll(ctx, refs)
		}
	}
	if v.areaLists != nil {
		if refs := GrantNamedLists(grants, "area"); len(refs) > 0 {
			out.AreaLists = v.areaLists.ResolveAll(ctx, refs)
		}
		if refs := GrantNamedLists(grants, "hours"); len(refs) > 0 {
			out.HoursLists = v.hoursLists.ResolveAll(ctx, refs)
		}
	}
	if v.roles != nil {
		if refs := GrantRoles(cred.Payload); len(refs) > 0 {
			out.Roles = v.roles.ResolveAll(ctx, refs)
		}
	}
	if v.dns != nil {
		if names := GrantDNSNames(grants); len(names) > 0 {
			out.DNS = v.dns.ResolveAll(ctx, names)
		}
	}
	return out
}

// decideTimed is Decide with the device's round trip measured by a timed DPoP nonce.
func (v *Verifier) decideTimed(auth *AuthResult, check Check, r *http.Request) *Decision {
	network := check.Location.Network
	if network == nil && v.opts.NetworkLocation != nil {
		network = v.opts.NetworkLocation(r)
	}
	if network == nil {
		network = &NetworkLocation{}
	}
	jkt, peer := auth.Credential.Claims.JKT, network.IP
	key, now := jkt+" "+peer, v.clock()
	nonce := ""
	if auth.Proof != nil {
		if n, ok := auth.Proof.Payload.Get("nonce"); ok {
			nonce, _ = n.(string)
		}
	}
	measured := v.rtt.Check(nonce, jkt, peer)
	samples, finite := 0, measured != nil
	var rtt *float64
	if measured != nil {
		f := float64(measured.RttMs)
		rtt, samples = &f, measured.Samples
	} else {
		rttReuseMu.Lock()
		if e, ok := v.rttReuse[key]; ok && e.until > now {
			f := e.rttMs
			rtt = &f
		} else if ok {
			delete(v.rttReuse, key)
		}
		rttReuseMu.Unlock()
	}
	if rtt != nil && network.RttMs == nil {
		copied := *network
		copied.RttMs = rtt
		check.Location.Network = &copied
	}
	d := v.Decide(auth.Credential, check, r, auth.Proof)
	if d.Allow {
		latency, _ := get(d.Grant, "net")
		latency, _ = get(latency, "client")
		latency, _ = get(latency, "latency")
		reuse, _ := get(latency, "reuse_s")
		if finite && isFinite(reuse) && reuse.(float64) > 0 {
			rttReuseMu.Lock()
			if len(v.rttReuse) >= 10_000 {
				for k := range v.rttReuse {
					delete(v.rttReuse, k)
					break
				}
			}
			v.rttReuse[key] = rttReuseEntry{rttMs: *rtt, until: now + int64(reuse.(float64))}
			rttReuseMu.Unlock()
		}
		return d
	}
	grants, _ := auth.Credential.Payload.Get("grants")
	taken := samples
	if !finite && rtt != nil {
		taken = 0
	}
	left := RttChallengeNeeded(grants, d.Reasons, taken)
	if left <= 0 {
		return d
	}
	var best *float64
	if rtt != nil {
		best = rtt
	} else {
		nan := math.NaN()
		best = &nan
	}
	d.Status, d.Code, d.RttSamplesLeft = 401, "use_dpop_nonce", left
	d.DPoPNonce = v.rtt.Issue(jkt, peer, taken, best)
	return d
}
