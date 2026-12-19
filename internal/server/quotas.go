// SPDX-License-Identifier: AGPL-3.0-only
package server

import (
	"crypto/rand"
	"crypto/rsa"
	"net/http"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/mandipnotroot/anonce-platform/internal/protocol"
)

// Organization and account limits. Each is enforced inside the mutating
// transaction; org-scoped ones run under the organization lock taken by
// transactionAuthorization, except the pending-membership limit, which is
// approximate because acceptInvite takes no organization lock.
const (
	accountOrgLimit  = 20
	orgReviewLimit   = 1000
	orgDraftLimit    = 50
	orgInviteLimit   = 100
	orgPendingLimit  = 1000
	orgMemberLimit   = 100000
	inviteTokenBytes = 32
)

// checkQuota runs a single-count query and returns 409 with code when the
// count has reached limit.
func checkQuota(r *http.Request, tx pgx.Tx, query string, limit int64, code string, args ...any) error {
	var n int64
	if e := tx.QueryRow(r.Context(), query, args...).Scan(&n); e != nil {
		return e
	}
	if n >= limit {
		return problem{409, code}
	}
	return nil
}

// inviteToken derives the bearer token of an invitation from the server master
// key, the request identity and the expiry. The operation cache therefore never
// stores it and a replay reproduces it. A request ID reused after its cached
// operation was deleted (30 days, longer than any invite lifetime) names an
// already expired expiry and is rejected, so no expired link is revived.
func (s *Server) inviteToken(account, request, org string, expiry int64) ([]byte, error) {
	a, e := protocol.Decode(account, 16)
	if e != nil {
		return nil, bad("invalid_account")
	}
	q, e := protocol.Decode(request, 16)
	if e != nil {
		return nil, bad("invalid_request_id")
	}
	o, e := protocol.Decode(org, 16)
	if e != nil {
		return nil, bad("invalid_org")
	}
	return s.deriveSecret(protocol.E("invite-token-v1", a, q, o, protocol.U64(uint64(expiry))), inviteTokenBytes)
}

// issuerKeySlots bounds concurrent RSA-3072 key generations per process.
var issuerKeySlots = make(chan struct{}, 2)

const issuerKeyWait = 2 * time.Second

// generateIssuerKey is a variable so tests can count generations.
var generateIssuerKey = func() (*rsa.PrivateKey, error) { return rsa.GenerateKey(rand.Reader, 3072) }

// newIssuerKey generates an issuer key under the process-wide concurrency
// bound and answers 503 server_busy when no slot frees up in time.
func newIssuerKey(r *http.Request) (*rsa.PrivateKey, error) {
	timer := time.NewTimer(issuerKeyWait)
	defer timer.Stop()
	select {
	case issuerKeySlots <- struct{}{}:
		defer func() { <-issuerKeySlots }()
	case <-timer.C:
		return nil, problem{503, "server_busy"}
	case <-r.Context().Done():
		return nil, r.Context().Err()
	}
	return generateIssuerKey()
}
