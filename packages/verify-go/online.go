package dbaverify

import (
	"bytes"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
)

// OnlineDecision is devicebasedauth.org's answer from POST /api/v1/authorize.
type OnlineDecision struct {
	Allow           bool            `json:"allow"`
	Status          int             `json:"status"`
	Code            string          `json:"code"`
	Message         string          `json:"message,omitempty"`
	GrantIndex      *int            `json:"grant_index"`
	Reasons         []string        `json:"reasons"`
	PerGrantReasons [][]string      `json:"per_grant_reasons,omitempty"`
	Caveats         Caveats         `json:"caveats"`
	StepUp          json.RawMessage `json:"step_up,omitempty"` // present when owner approval is pending
	// GateRequest is what the caller waits for while gates decide: {id, retry_after, deadline}.
	GateRequest json.RawMessage `json:"gate_request,omitempty"`
	// GateRequests is every request still waiting, when Check.ExtraGates or an earlier use of it added some.
	GateRequests json.RawMessage `json:"gate_requests,omitempty"`
	// ExtraGates is the extra proof the issuer applied; Missing, those no gate of the account can give.
	ExtraGates []ExtraGate `json:"extra_gates,omitempty"`
	Missing    []int       `json:"missing,omitempty"`
	// GateRequirement is the first requirement of the audience's gate policy that the grant does not meet.
	GateRequirement *int `json:"gate_requirement,omitempty"`
	// Gates is how each gate entry of an allowed decision passed (spec/credential.md §8), as sent.
	Gates            json.RawMessage `json:"gates,omitempty"`
	ByTimeout        bool            `json:"by_timeout,omitempty"` // an entry passed because nobody answered
	DeviceID         string          `json:"device_id,omitempty"`
	Account          string          `json:"account,omitempty"`
	CredentialID     string          `json:"cid,omitempty"`
	ExpiresIn        int64           `json:"expires_in"` // seconds an allow may be cached
	CostMicrodollars int64           `json:"cost_microdollars"`
}

// VerifyOnline asks devicebasedauth.org (metered; billed to your audience account). It is needed
// for grants with usage limits, step-up or require.online, and for instant revocation.
func (v *Verifier) VerifyOnline(r *http.Request, check Check) (*OnlineDecision, error) {
	if v.opts.OnlineAPIKey == "" {
		return nil, errors.New("dbaverify: VerifyOnline needs Options.OnlineAPIKey")
	}
	found := CredentialFromRequest(r)
	if found == nil {
		return &OnlineDecision{Status: 401, Code: "credential_required", Reasons: []string{}}, nil
	}
	network := check.Location.Network
	if network == nil && v.opts.NetworkLocation != nil {
		network = v.opts.NetworkLocation(r)
	}
	type requestInfo struct {
		Method     string `json:"method"`
		URL        string `json:"url"`
		BodySHA256 string `json:"body_sha256,omitempty"`
	}
	body, err := json.Marshal(struct {
		Credential string         `json:"credential"`
		Proof      string         `json:"proof,omitempty"`
		Request    requestInfo    `json:"request"`
		Audience   string         `json:"audience"`
		Action     string         `json:"action"`
		Resource   string         `json:"resource,omitempty"`
		ExtraGates []ExtraGate    `json:"extra_gates,omitempty"`
		Context    map[string]any `json:"context"`
	}{found.Credential, found.Proof, requestInfo{r.Method, v.requestURL(r), check.BodySHA256}, v.opts.Audience, check.Action, check.Resource, check.ExtraGates, onlineContext(network)})
	if err != nil {
		return nil, err
	}
	req, err := http.NewRequestWithContext(r.Context(), http.MethodPost, v.issuer+"/api/v1/authorize", bytes.NewReader(body))
	if err != nil {
		return nil, err
	}
	d, err := v.askIssuer(req)
	if err == nil && d.Allow && len(d.ExtraGates) != len(check.ExtraGates) {
		// An issuer that does not know extra_gates would allow without asking for them.
		return &OnlineDecision{Status: 503, Code: "extra_gates_ignored", Message: "the issuer did not say that it applied extra_gates", Reasons: []string{}}, nil
	}
	return d, err
}

// askIssuer sends a question to POST /api/v1/authorize with the API key and reads the decision.
func (v *Verifier) askIssuer(req *http.Request) (*OnlineDecision, error) {
	req.Header.Set("Authorization", "ApiKey "+v.opts.OnlineAPIKey)
	req.Header.Set("Content-Type", "application/json")
	resp, err := v.client.Do(req)
	if err != nil {
		return nil, err
	}
	defer resp.Body.Close()
	raw, err := io.ReadAll(io.LimitReader(resp.Body, maxDocumentBytes))
	if err != nil {
		return nil, err
	}
	var out struct {
		OnlineDecision
		Error string `json:"error"`
	}
	if err := json.Unmarshal(raw, &out); err != nil {
		return nil, fmt.Errorf("dbaverify: authorize response is not JSON: %w", err)
	}
	d := out.OnlineDecision
	if resp.StatusCode < 200 || resp.StatusCode > 299 {
		// A 402 means the audience account ran out of credit: the site's problem, not the
		// client's, so report it as unavailable.
		status := resp.StatusCode
		if status == 402 {
			status = 503
		}
		return &OnlineDecision{Status: status, Code: d.Code, Message: out.Error, Reasons: []string{}}, nil
	}
	d.Status = 403
	if d.Allow {
		d.Status = 200
	}
	if d.Reasons == nil {
		d.Reasons = []string{}
	}
	return &d, nil
}

func onlineContext(network *NetworkLocation) map[string]any {
	if network == nil {
		return map[string]any{}
	}
	return map[string]any{"network": network}
}
