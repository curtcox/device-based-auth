package dbaverify

// Web Bot Auth (RFC 9421 HTTP Message Signatures, the IETF web-bot-auth profile) verification, a
// port of packages/verify/src/web-bot-auth.js that passes spec/vectors/web-bot-auth.json.
//
// An agent browser signs "@authority" (and "signature-agent" when it sends that header) with
// Ed25519, tag "web-bot-auth", created/expires at most a day apart, and keyid the RFC 7638
// thumbprint of a key in its directory. Directories are passed in as data; fetching and caching
// them is the caller's job. Signature-Agent may be an item ("https://chatgpt.com", covered as
// "signature-agent") or a dictionary (g="https://agent.bot.goog", covered as
// "signature-agent";key="g"). A good signature proves which agent sent the request, not which
// person it acts for.

import (
	"crypto/ed25519"
	"crypto/sha256"
	"encoding/base64"
	"errors"
	"net/url"
	"regexp"
	"strconv"
	"strings"
)

const (
	WebBotAuthTag           = "web-bot-auth"
	WebBotAuthMaxValidityS  = 86400
	WebBotAuthSkewS         = 60
	WebBotAuthDirectoryPath = "/.well-known/http-message-signatures-directory"
)

// KnownAgent names an agent whose signatures are recognized.
type KnownAgent struct{ Name, Vendor string }

// KnownAgents are the recognized agents, by Signature-Agent origin.
var KnownAgents = map[string]KnownAgent{
	"https://chatgpt.com":    {Name: "ChatGPT agent", Vendor: "openai"},
	"https://agent.bot.goog": {Name: "Google agent", Vendor: "google"},
}

// Ed25519JWK is a public key from an agent's directory.
type Ed25519JWK struct{ Kty, Crv, X string }

// WebBotAuthResult is the outcome: OK with the agent, or a Reason from the JavaScript reference.
type WebBotAuthResult struct {
	OK                  bool
	Reason              string
	Agent, Name, Vendor string
	KeyID, Label        string
	Created, Expires    int64
	Nonce               string
}

var (
	sfKey      = regexp.MustCompile(`^[a-z*][a-z0-9_\-.*]*`)
	sfInt      = regexp.MustCompile(`^-?\d{1,15}`)
	sfToken    = regexp.MustCompile("^[A-Za-z*][!#$%&'*+\\-.^_`|~:/A-Za-z0-9]*")
	sfB64      = regexp.MustCompile(`^[A-Za-z0-9+/]*={0,2}$`)
	headerName = regexp.MustCompile("^[a-z0-9!#$%&'*+\\-.^_`|~]+$")
	errMalform = errors.New("malformed structured field")
	wbaDerived = map[string]bool{"@method": true, "@authority": true, "@scheme": true, "@path": true, "@query": true}
)

type sfToken_ string
type sfBytes string

type sfParam struct {
	key   string
	value any
}

type sfItem struct {
	value  any
	params []sfParam
}

type sfMember struct {
	label  string
	inner  []sfItem
	isList bool
	value  any
	params []sfParam
}

type sfReader struct {
	t string
	i int
}

func (r *sfReader) ch() byte {
	if r.i < len(r.t) {
		return r.t[r.i]
	}
	return 0
}

func (r *sfReader) ws() {
	for r.ch() == ' ' || r.ch() == '\t' {
		r.i++
	}
}

func (r *sfReader) match(re *regexp.Regexp) (string, bool) {
	m := re.FindString(r.t[r.i:])
	if m == "" {
		return "", false
	}
	r.i += len(m)
	return m, true
}

func (r *sfReader) str() (string, error) {
	if r.ch() != '"' {
		return "", errMalform
	}
	var b strings.Builder
	for r.i++; r.i < len(r.t); r.i++ {
		c := r.t[r.i]
		switch {
		case c == '\\':
			r.i++
			if n := r.ch(); n == '"' || n == '\\' {
				b.WriteByte(n)
			} else {
				return "", errMalform
			}
		case c == '"':
			r.i++
			return b.String(), nil
		case c < ' ' || c > '~':
			return "", errMalform
		default:
			b.WriteByte(c)
		}
	}
	return "", errMalform
}

func (r *sfReader) bare() (any, error) {
	switch c := r.ch(); {
	case c == '"':
		return r.str()
	case c == ':':
		end := strings.IndexByte(r.t[r.i+1:], ':')
		if end < 0 {
			return nil, errMalform
		}
		v := r.t[r.i+1 : r.i+1+end]
		r.i += end + 2
		if !sfB64.MatchString(v) {
			return nil, errMalform
		}
		return sfBytes(v), nil
	}
	if m := sfInt.FindString(r.t[r.i:]); m != "" {
		next := r.i + len(m)
		if next >= len(r.t) || (r.t[next] != '.' && (r.t[next] < '0' || r.t[next] > '9')) {
			r.i = next
			n, _ := strconv.ParseInt(m, 10, 64)
			return n, nil
		}
	}
	if m, ok := r.match(sfToken); ok {
		return sfToken_(m), nil
	}
	if r.ch() == '?' && r.i+1 < len(r.t) && (r.t[r.i+1] == '0' || r.t[r.i+1] == '1') {
		r.i += 2
		return r.t[r.i-1] == '1', nil
	}
	return nil, errMalform
}

func (r *sfReader) params() ([]sfParam, error) {
	var out []sfParam
	for r.ch() == ';' {
		r.i++
		r.ws()
		k, ok := r.match(sfKey)
		if !ok {
			return nil, errMalform
		}
		var v any = true
		if r.ch() == '=' {
			r.i++
			var err error
			if v, err = r.bare(); err != nil {
				return nil, err
			}
		}
		replaced := false
		for j := range out {
			if out[j].key == k {
				out[j].value, replaced = v, true
			}
		}
		if !replaced {
			out = append(out, sfParam{k, v})
		}
	}
	return out, nil
}

func (r *sfReader) member(m *sfMember) error {
	var err error
	if r.ch() != '(' {
		if m.value, err = r.bare(); err != nil {
			return err
		}
		m.params, err = r.params()
		return err
	}
	r.i++
	m.isList = true
	for {
		r.ws()
		if r.ch() == ')' {
			r.i++
			break
		}
		var it sfItem
		if it.value, err = r.bare(); err != nil {
			return err
		}
		if it.params, err = r.params(); err != nil {
			return err
		}
		m.inner = append(m.inner, it)
		if c := r.ch(); c != ' ' && c != ')' {
			return errMalform
		}
	}
	m.params, err = r.params()
	return err
}

func (r *sfReader) dictionary() ([]*sfMember, error) {
	var out []*sfMember
	set := func(m *sfMember) {
		for j, old := range out {
			if old.label == m.label {
				out[j] = m
				return
			}
		}
		out = append(out, m)
	}
	r.ws()
	for r.i < len(r.t) {
		k, ok := r.match(sfKey)
		if !ok {
			return nil, errMalform
		}
		m := &sfMember{label: k, value: true}
		if r.ch() == '=' {
			r.i++
			if err := r.member(m); err != nil {
				return nil, err
			}
		} else {
			var err error
			if m.params, err = r.params(); err != nil {
				return nil, err
			}
		}
		set(m)
		r.ws()
		if r.i >= len(r.t) {
			break
		}
		if r.ch() != ',' {
			return nil, errMalform
		}
		r.i++
		r.ws()
		if r.i >= len(r.t) {
			return nil, errMalform
		}
	}
	return out, nil
}

func sfQuote(s string) string {
	return `"` + strings.ReplaceAll(strings.ReplaceAll(s, `\`, `\\`), `"`, `\"`) + `"`
}

func sfSerialize(v any) string {
	switch t := v.(type) {
	case string:
		return sfQuote(t)
	case int64:
		return strconv.FormatInt(t, 10)
	case bool:
		if t {
			return "?1"
		}
		return "?0"
	case sfToken_:
		return string(t)
	case sfBytes:
		return ":" + string(t) + ":"
	}
	return ""
}

func paramOf(ps []sfParam, key string) (any, bool) {
	for _, p := range ps {
		if p.key == key {
			return p.value, true
		}
	}
	return nil, false
}

// Ed25519Thumbprint is the RFC 7638 thumbprint of an Ed25519 public JWK, the keyid Web Bot Auth uses.
func Ed25519Thumbprint(jwk Ed25519JWK) (string, error) {
	if jwk.Kty != "OKP" || jwk.Crv != "Ed25519" || jwk.X == "" {
		return "", errors.New("expected an Ed25519 public JWK")
	}
	sum := sha256.Sum256([]byte(`{"crv":"Ed25519","kty":"OKP","x":` + sfQuote(jwk.X) + `}`))
	return B64U(sum[:]), nil
}

type wbaComp struct {
	name, key string
	keyed     bool
}

func (c wbaComp) id() string {
	if c.keyed {
		return sfQuote(c.name) + ";key=" + sfQuote(c.key)
	}
	return sfQuote(c.name)
}

func serializeParams(ps []sfParam) string {
	var b strings.Builder
	for _, p := range ps {
		if p.value == true {
			b.WriteString(";" + p.key)
		} else {
			b.WriteString(";" + p.key + "=" + sfSerialize(p.value))
		}
	}
	return b.String()
}

func wbaComponent(c wbaComp, method string, u *url.URL, header func(string) (string, bool)) (string, bool) {
	if c.keyed { // "signature-agent";key="<k>": that dictionary member, serialized
		raw, _ := header("signature-agent")
		dict, err := (&sfReader{t: raw}).dictionary()
		if err != nil {
			return "", false
		}
		for _, m := range dict {
			if m.label == c.key && !m.isList {
				return sfSerialize(m.value) + serializeParams(m.params), true
			}
		}
		return "", false
	}
	name := c.name
	switch name {
	case "@method":
		return strings.ToUpper(method), true
	case "@authority":
		host := strings.ToLower(u.Host)
		if def := map[string]string{"https": ":443", "http": ":80"}[strings.ToLower(u.Scheme)]; def != "" {
			host = strings.TrimSuffix(host, def)
		}
		return host, true
	case "@scheme":
		return strings.ToLower(u.Scheme), true
	case "@path":
		if p := u.EscapedPath(); p != "" {
			return p, true
		}
		return "/", true
	case "@query":
		return "?" + u.RawQuery, true
	}
	v, ok := header(name)
	return strings.TrimSpace(v), ok
}

// VerifyWebBotAuth verifies a request's Web Bot Auth signature. header looks up a request header
// by lower-case name (ok false when absent); directories maps an agent origin to its keys; agents
// is the known-agent list (nil means KnownAgents).
func VerifyWebBotAuth(method, rawURL string, header func(string) (string, bool), directories map[string][]Ed25519JWK, now int64, agents map[string]KnownAgent) WebBotAuthResult {
	refuse := func(reason string) WebBotAuthResult { return WebBotAuthResult{Reason: reason} }
	if agents == nil {
		agents = KnownAgents
	}
	rawInput, okInput := header("signature-input")
	rawSigs, okSigs := header("signature")
	if !okInput || !okSigs || rawInput == "" || rawSigs == "" {
		return refuse("missing_headers")
	}
	inputs, err := (&sfReader{t: rawInput}).dictionary()
	if err != nil {
		return refuse("malformed")
	}
	sigs, err := (&sfReader{t: rawSigs}).dictionary()
	if err != nil {
		return refuse("malformed")
	}
	agentItem, hasItem := "", false
	var agentDict []*sfMember
	if raw, ok := header("signature-agent"); ok {
		r := &sfReader{t: raw}
		r.ws()
		var m sfMember
		err := r.member(&m)
		r.ws()
		if err != nil || r.i != len(r.t) {
			if agentDict, err = (&sfReader{t: raw}).dictionary(); err != nil {
				return refuse("malformed")
			}
			if agentDict == nil {
				agentDict = []*sfMember{}
			}
		} else {
			s, isStr := m.value.(string)
			if m.isList || !isStr {
				return refuse("malformed")
			}
			agentItem, hasItem = s, true
		}
	}
	var chosen *sfMember
	for _, m := range inputs {
		if tag, _ := paramOf(m.params, "tag"); tag == WebBotAuthTag {
			chosen = m
			break
		}
	}
	if chosen == nil {
		return refuse("not_web_bot_auth")
	}
	var signature sfBytes
	for _, m := range sigs {
		if m.label == chosen.label {
			signature, _ = m.value.(sfBytes)
		}
	}
	if !chosen.isList || signature == "" {
		return refuse("malformed")
	}
	components := make([]wbaComp, 0, len(chosen.inner))
	seen := map[string]bool{}
	for _, it := range chosen.inner {
		c, ok := it.value.(string)
		if !ok || strings.HasPrefix(c, "@") && !wbaDerived[c] || !strings.HasPrefix(c, "@") && !headerName.MatchString(c) {
			return refuse("malformed")
		}
		comp := wbaComp{name: c}
		if len(it.params) > 0 {
			k, isStr := it.params[0].value.(string)
			if c != "signature-agent" || len(it.params) != 1 || it.params[0].key != "key" || !isStr {
				return refuse("malformed")
			}
			comp = wbaComp{name: c, key: k, keyed: true}
		}
		if seen[comp.id()] {
			return refuse("malformed")
		}
		seen[comp.id()] = true
		components = append(components, comp)
	}
	if alg, ok := paramOf(chosen.params, "alg"); ok && alg != "ed25519" {
		return refuse("unsupported_alg")
	}
	createdV, _ := paramOf(chosen.params, "created")
	expiresV, _ := paramOf(chosen.params, "expires")
	keyidV, _ := paramOf(chosen.params, "keyid")
	created, ok1 := createdV.(int64)
	expires, ok2 := expiresV.(int64)
	keyid, ok3 := keyidV.(string)
	if !ok1 || !ok2 || !ok3 {
		return refuse("missing_param")
	}
	if expires <= created || expires-created > WebBotAuthMaxValidityS {
		return refuse("validity_too_long")
	}
	if now >= expires {
		return refuse("expired")
	}
	if created > now+WebBotAuthSkewS {
		return refuse("not_yet_valid")
	}
	// The agent is the Signature-Agent value the signature covers: the item, or the dictionary
	// member named by the first covered "signature-agent";key=.
	agent, hasAgent, uncovered := "", false, false
	if hasItem {
		agent, hasAgent, uncovered = agentItem, seen[`"signature-agent"`], !seen[`"signature-agent"`]
	} else if agentDict != nil {
		uncovered = true
		for _, c := range components {
			if c.keyed {
				for _, m := range agentDict {
					if s, isStr := m.value.(string); m.label == c.key && !m.isList && isStr {
						agent, hasAgent, uncovered = s, true, false
					}
				}
				break
			}
		}
	}
	if !seen[`"@authority"`] || uncovered {
		return refuse("missing_component")
	}
	info, known := agents[agent]
	if !hasAgent || !known {
		return refuse("unknown_agent")
	}
	var key []byte
	for _, jwk := range directories[agent] {
		if tp, err := Ed25519Thumbprint(jwk); err == nil && tp == keyid {
			key, _ = UnB64U(jwk.X)
			break
		}
	}
	if key == nil {
		return refuse("unknown_key")
	}
	u, err := url.Parse(rawURL)
	if err != nil {
		return refuse("malformed")
	}
	lines := make([]string, 0, len(components)+1)
	quoted := make([]string, len(components))
	for i, c := range components {
		v, ok := wbaComponent(c, method, u, header)
		if !ok {
			return refuse("missing_component")
		}
		lines = append(lines, c.id()+": "+v)
		quoted[i] = c.id()
	}
	lines = append(lines, `"@signature-params": (`+strings.Join(quoted, " ")+")"+serializeParams(chosen.params))
	sig, err := base64.StdEncoding.DecodeString(string(signature))
	if err != nil || len(key) != ed25519.PublicKeySize || !ed25519.Verify(ed25519.PublicKey(key), []byte(strings.Join(lines, "\n")), sig) {
		return refuse("bad_signature")
	}
	nonce, _ := paramOf(chosen.params, "nonce")
	nonceStr, _ := nonce.(string)
	return WebBotAuthResult{OK: true, Agent: agent, Name: info.Name, Vendor: info.Vendor, KeyID: keyid, Label: chosen.label, Created: created, Expires: expires, Nonce: nonceStr}
}
