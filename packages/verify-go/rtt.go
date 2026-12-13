package dbaverify

import (
	"crypto/hmac"
	"crypto/sha256"
	"encoding/binary"
	"errors"
	"math"
	"strings"
	"time"
)

// Round-trip-time challenges for net.client.latency (port of packages/verify/src/rtt.js). The
// verifier answers a request it cannot yet allow with a DPoP nonce sealing its own clock reading;
// the device re-sends at once with a proof carrying it, and the verifier subtracts. The nonce is
// HMAC-sealed and bound to the key (jkt) and peer address, and carries the best round trip and the
// samples taken, so no state is kept. Nonces are byte-for-byte those of the JavaScript library.

// RttNoncePrefix starts every timed nonce.
const RttNoncePrefix = "rtt1."

// RttNonceMaxAgeMs: a nonce older than this is not a measurement.
const RttNonceMaxAgeMs = 10_000

const rttNoSample = 0xffff

// RttMeasure is a checked timed nonce: the best round trip so far (this one included), the
// samples taken (this one included) and when the nonce was issued (Unix ms).
type RttMeasure struct {
	RttMs    int64 `json:"rtt_ms"`
	Samples  int   `json:"samples"`
	IssuedAt int64 `json:"issued_at"`
}

// RttChallenger issues and checks timed nonces. Safe for concurrent use.
type RttChallenger struct {
	key      []byte
	now      func() int64
	maxAgeMs int64
}

// NewRttChallenger needs a secret of at least 32 bytes, the same for every verifier that may see
// the retry. now is a clock in Unix milliseconds (default time.Now).
func NewRttChallenger(secret []byte, now func() int64) (*RttChallenger, error) {
	if len(secret) < 32 {
		return nil, errors.New("dbaverify: NewRttChallenger needs a secret of at least 32 bytes")
	}
	if now == nil {
		now = func() int64 { return time.Now().UnixMilli() }
	}
	return &RttChallenger{key: append([]byte(nil), secret...), now: now, maxAgeMs: RttNonceMaxAgeMs}, nil
}

func digest8(text string) []byte {
	sum := sha256.Sum256([]byte(text))
	return sum[:8]
}

func (c *RttChallenger) mac(body []byte) []byte {
	m := hmac.New(sha256.New, c.key)
	m.Write(body)
	return m.Sum(nil)[:16]
}

// Layout: issued at (6 bytes, ms) ‖ samples taken (1) ‖ best ms so far (2) ‖ jkt hash (8) ‖ peer hash (8).
func rttBody(t int64, samples int, best int, jkt, peer string) []byte {
	b := make([]byte, 25)
	var ts [8]byte
	binary.BigEndian.PutUint64(ts[:], uint64(t))
	copy(b[0:6], ts[2:8])
	b[6] = byte(samples)
	binary.BigEndian.PutUint16(b[7:9], uint16(best))
	copy(b[9:17], digest8("jkt:"+jkt))
	copy(b[17:25], digest8("peer:"+peer))
	return b
}

// Issue a timed nonce for this key and peer address. samples is the number taken so far; bestMs
// the best round trip so far, or nil for none.
func (c *RttChallenger) Issue(jkt, peer string, samples int, bestMs *float64) string {
	best := rttNoSample
	if bestMs != nil && !math.IsNaN(*bestMs) && !math.IsInf(*bestMs, 0) {
		best = int(math.Min(math.Max(0, math.Ceil(*bestMs)), rttNoSample-1))
	}
	if samples > 255 {
		samples = 255
	}
	body := rttBody(c.now(), samples, best, jkt, peer)
	return RttNoncePrefix + B64U(append(body, c.mac(body)...))
}

// Check a nonce a device's proof carried: nil when it is not one of ours, not for this key and
// address, or too old.
func (c *RttChallenger) Check(nonce, jkt, peer string) *RttMeasure {
	if !strings.HasPrefix(nonce, RttNoncePrefix) {
		return nil
	}
	sealed, err := UnB64U(nonce[len(RttNoncePrefix):])
	if err != nil || len(sealed) != 41 {
		return nil
	}
	body := sealed[:25]
	if !hmac.Equal(c.mac(body), sealed[25:]) || !hmac.Equal(body[9:17], digest8("jkt:"+jkt)) || !hmac.Equal(body[17:25], digest8("peer:"+peer)) {
		return nil
	}
	var ts [8]byte
	copy(ts[2:8], body[0:6])
	issued := int64(binary.BigEndian.Uint64(ts[:]))
	rtt := c.now() - issued
	if rtt < 0 || rtt > c.maxAgeMs {
		return nil
	}
	best := int64(binary.BigEndian.Uint16(body[7:9]))
	if best != rttNoSample && best < rtt {
		rtt = best
	}
	return &RttMeasure{RttMs: rtt, Samples: int(body[6]) + 1, IssuedAt: issued}
}

// RttChallengeNeeded: when no grant allows and some grant failed only for rtt_required or
// rtt_exceeded, the samples that grant still allows (0 when a challenge cannot help). measured
// is the number of samples already taken (0 for none).
func RttChallengeNeeded(grants any, reasons [][]string, measured int) int {
	list, _ := grants.([]any)
	left := 0
	for i, found := range reasons {
		if len(found) == 0 {
			continue
		}
		only := true
		for _, r := range found {
			if r != "rtt_required" && r != "rtt_exceeded" {
				only = false
			}
		}
		if !only {
			continue
		}
		want := 1
		if i < len(list) {
			net, _ := get(list[i], "net")
			client, _ := get(net, "client")
			latency, _ := get(client, "latency")
			if s, ok := get(latency, "samples"); ok && isSafeInteger(s) {
				want = int(s.(float64))
			}
		}
		if want-measured > left {
			left = want - measured
		}
	}
	return left
}
