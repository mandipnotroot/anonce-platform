// SPDX-License-Identifier: AGPL-3.0-only
package server

import (
	"crypto/ed25519"
	"crypto/x509"
	"encoding/json"
	"github.com/cloudflare/circl/blindsign/blindrsa"
	"github.com/jackc/pgx/v5"
	"github.com/mandipnotroot/anonce-platform/internal/protocol"
	"net/http"
	"time"
)

// submissionPageBytes bounds the ciphertext in one submissions page.
const submissionPageBytes = 4 << 20

type encryptedContent struct {
	V          int    `json:"v"`
	Nonce      string `json:"nonce"`
	Ciphertext string `json:"ciphertext"`
}

func (c encryptedContent) valid() bool {
	return c.validWithLimits(protocol.Defaults())
}

func (c encryptedContent) validWithLimits(l protocol.Limits) bool {
	_, ne := protocol.Decode(c.Nonce, 12)
	b, ce := protocol.Decode(c.Ciphertext, -1)
	return c.V == 1 && ne == nil && ce == nil && len(b) >= 16 && len(b) <= l.Effective().MaxReviewBytes+16
}

type review struct {
	Envelope                                    *contentKeyEnvelope
	ID, Org, Account, Membership, Issuer, State string
	Content                                     encryptedContent
	Revision, Max, Issued, Accepted             int64
	Opens, Closes                               *int64
	Private, Public, Descriptor, Signature      []byte
}

const reviewColumns = "r.id,r.org_id,r.account_id,r.membership_id,r.issuer_key_id,r.state,r.encrypted_content,r.revision,r.max_responses,r.opens_at,r.closes_at,r.issued_count,r.issuer_private,r.issuer_public,r.descriptor,r.descriptor_signature,COALESCE((SELECT accepted_count FROM anon.reviews a WHERE a.id=r.id),0)"

func scanReview(row pgx.Row) (*review, error) {
	v := new(review)
	e := row.Scan(&v.ID, &v.Org, &v.Account, &v.Membership, &v.Issuer, &v.State, &v.Content, &v.Revision, &v.Max, &v.Opens, &v.Closes, &v.Issued, &v.Private, &v.Public, &v.Descriptor, &v.Signature, &v.Accepted)
	return v, e
}
func (v *review) view(account string) map[string]any {
	creator := v.Account == account
	result := map[string]any{"id": v.ID, "org_id": v.Org, "is_creator": creator, "encrypted_content": v.Content, "state": v.State, "issuer_public_key": protocol.B64(v.Public), "issuer_key_id": v.Issuer}
	result["content_key_envelope"] = nil
	if v.Envelope != nil {
		result["content_key_envelope"] = v.Envelope
	}
	// The submission window is visible to every member so clients can bound the
	// delay between issuance and anonymous submission.
	result["opens_at"] = nullableFormat(v.Opens)
	result["closes_at"] = nullableFormat(v.Closes)
	if creator {
		result["revision"] = format(v.Revision)
		result["max_responses"] = v.Max
		result["issued_count"] = format(v.Issued)
		result["accepted_count"] = format(v.Accepted)
	}
	return result
}
func (s *Server) reviewRoutes(m *http.ServeMux) {
	m.HandleFunc("GET /api/member/orgs/{org}/reviews", s.listReviews)
	m.HandleFunc("POST /api/member/orgs/{org}/reviews", s.createReview)
	m.HandleFunc("GET /api/member/reviews/{id}", s.getReview)
	m.HandleFunc("GET /api/member/reviews/{id}/content-recipients", s.contentRecipients)
	m.HandleFunc("PUT /api/member/reviews/{id}", s.updateReview)
	m.HandleFunc("DELETE /api/member/reviews/{id}", s.deleteReview)
	m.HandleFunc("POST /api/member/reviews/{id}/publish", s.publish)
	m.HandleFunc("POST /api/member/reviews/{id}/publication", s.startPublication)
	m.HandleFunc("POST /api/member/reviews/{id}/publication/envelopes", s.publicationEnvelopes)
	m.HandleFunc("POST /api/member/reviews/{id}/close", s.closeReview)
	m.HandleFunc("POST /api/member/reviews/{id}/issuances", s.issue)
	m.HandleFunc("GET /api/member/reviews/{id}/issuances/{request}", s.getIssuance)
	m.HandleFunc("GET /api/member/reviews/{id}/submissions", s.submissions)
}
func (s *Server) loadReview(r *http.Request, a *session, creator bool) (*review, error) {
	v, e := scanReview(s.member.QueryRow(r.Context(), "SELECT "+reviewColumns+" FROM member.reviews r WHERE r.id=$1", r.PathValue("id")))
	if e != nil {
		return nil, problem{404, "not_found"}
	}
	if _, e = s.membership(r, a, v.Org, false); e != nil {
		return nil, e
	}
	if (creator || v.State == "draft") && v.Account != a.Account {
		return nil, problem{403, "forbidden"}
	}
	return v, nil
}
func (s *Server) getReview(w http.ResponseWriter, r *http.Request) {
	a, e := s.session(r)
	if e != nil {
		fail(w, e)
		return
	}
	v, e := s.loadReview(r, a, false)
	if e != nil {
		fail(w, e)
		return
	}
	view, e := s.reviewView(r, v, a.Account)
	if e != nil {
		fail(w, e)
		return
	}
	write(w, 200, view)
}
func (s *Server) listReviews(w http.ResponseWriter, r *http.Request) {
	a, e := s.session(r)
	if e != nil {
		fail(w, e)
		return
	}
	if _, e = s.membership(r, a, r.PathValue("org"), false); e != nil {
		fail(w, e)
		return
	}
	rows, e := s.member.Query(r.Context(), "SELECT "+reviewColumns+" FROM member.reviews r WHERE r.org_id=$1 AND (r.state<>'draft' OR r.account_id=$2) AND r.id>$3 ORDER BY r.id LIMIT 51", r.PathValue("org"), a.Account, r.URL.Query().Get("after"))
	if e != nil {
		fail(w, e)
		return
	}
	defer rows.Close()
	items := []map[string]any{}
	reviews := []*review{}
	var next any
	for rows.Next() {
		v, e := scanReview(rows)
		if e != nil {
			fail(w, e)
			return
		}
		if len(items) == 50 {
			next = items[49]["id"]
			break
		}
		reviews = append(reviews, v)
		items = append(items, v.view(a.Account))
	}
	if e = rows.Err(); e != nil {
		fail(w, e)
		return
	}
	rows.Close()
	for i, v := range reviews {
		view, err := s.reviewView(r, v, a.Account)
		if err != nil {
			fail(w, err)
			return
		}
		items[i] = view
	}
	write(w, 200, map[string]any{"items": items, "next": next})
}
func (s *Server) createReview(w http.ResponseWriter, r *http.Request) {
	var p struct {
		Request string           `json:"request_id"`
		Review  string           `json:"review_id"`
		Content encryptedContent `json:"encrypted_content"`
		Vault   vaultWrite       `json:"vault_write"`
		Max     int64            `json:"max_responses"`
	}
	x, e := s.verify(r, "review-create", &p, false)
	if e != nil {
		fail(w, e)
		return
	}
	member, e := s.membership(r, x.Session, r.PathValue("org"), false)
	if e != nil {
		fail(w, e)
		return
	}
	_, idErr := protocol.Decode(p.Review, 16)
	if p.Max < 1 || p.Max > 100 || idErr != nil || !p.Content.validWithLimits(s.cfg.Limits) || p.Vault.Expected != "0" || p.Vault.Object.ID != p.Review || !p.Vault.Object.valid(0) {
		fail(w, bad("invalid_review"))
		return
	}
	// Phase 1: every cheap check (authorization under the organization lock,
	// replay, quotas) and the single-use challenge, committed before any key is
	// generated. A failed request therefore never costs a keygen, and a spent
	// challenge cannot drive a second one.
	tx, e := s.member.Begin(r.Context())
	if e != nil {
		fail(w, e)
		return
	}
	defer tx.Rollback(r.Context())
	old, e := operation(r, tx, x, p.Request)
	if e != nil {
		fail(w, e)
		return
	}
	if old != nil {
		// The cache holds no client ciphertext; the request payload is identical by hash.
		replay, e := withEncryptedContent(old, p.Content)
		if e != nil {
			fail(w, e)
			return
		}
		write(w, 200, replay)
		return
	}
	if e = s.reviewQuotas(r, tx, x.Session.Account); e != nil {
		fail(w, e)
		return
	}
	if e = tx.Commit(r.Context()); e != nil {
		fail(w, e)
		return
	}
	// Phase 2: generate the key with no row or organization lock held, bounded
	// by a process-wide semaphore.
	key, e := newIssuerKey(r)
	if e != nil {
		fail(w, e)
		return
	}
	tx, e = s.member.Begin(r.Context())
	if e != nil {
		fail(w, e)
		return
	}
	defer tx.Rollback(r.Context())
	// Re-authorize under the locks (membership may have changed) and recheck a
	// concurrent retry of the same request; the challenge is already spent.
	old, e = lookupOperation(r, tx, x, p.Request)
	if e != nil {
		fail(w, e)
		return
	}
	if old != nil {
		replay, e := withEncryptedContent(old, p.Content)
		if e != nil {
			fail(w, e)
			return
		}
		write(w, 200, replay)
		return
	}
	if e = s.reviewQuotas(r, tx, x.Session.Account); e != nil {
		fail(w, e)
		return
	}
	pub, e := x509.MarshalPKIXPublicKey(&key.PublicKey)
	if e != nil {
		fail(w, e)
		return
	}
	id := p.Review
	priv, e := s.crypt("issuer/"+id, x509.MarshalPKCS1PrivateKey(key), false)
	if e != nil {
		fail(w, e)
		return
	}
	v := &review{ID: id, Org: r.PathValue("org"), Account: x.Session.Account, Membership: member, Issuer: protocol.B64(protocol.Hash(pub)), State: "draft", Content: p.Content, Revision: 1, Max: p.Max, Public: pub}
	b, e := json.Marshal(v.Content)
	if e != nil {
		fail(w, e)
		return
	}
	_, e = tx.Exec(r.Context(), "INSERT INTO member.reviews(id,org_id,account_id,membership_id,encrypted_content,issuer_private,issuer_public,issuer_key_id,max_responses,opens_at,closes_at) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)", id, v.Org, v.Account, member, b, priv, pub, v.Issuer, p.Max, v.Opens, v.Closes)
	if e == nil {
		e = saveObject(r, tx, x.Session.Account, p.Vault)
	}
	if e == nil {
		e = cache(r, tx, x, p.Request, withoutContent(v.view(x.Session.Account)))
	}
	if e == nil {
		e = tx.Commit(r.Context())
	}
	if e != nil {
		fail(w, e)
		return
	}
	write(w, 201, v.view(x.Session.Account))
}

// reviewQuotas applies the organization review and per-creator draft limits.
// It is authoritative only under the organization lock.
func (s *Server) reviewQuotas(r *http.Request, tx pgx.Tx, account string) error {
	org := r.PathValue("org")
	if e := checkQuota(r, tx, "SELECT count(*) FROM member.reviews WHERE org_id=$1", orgReviewLimit, "org_review_limit", org); e != nil {
		return e
	}
	return checkQuota(r, tx, "SELECT count(*) FROM member.reviews WHERE org_id=$1 AND account_id=$2 AND state='draft'", orgDraftLimit, "org_draft_limit", org, account)
}
func (s *Server) updateReview(w http.ResponseWriter, r *http.Request) {
	var p struct {
		Request  string           `json:"request_id"`
		Expected string           `json:"expected_revision"`
		Content  encryptedContent `json:"encrypted_content"`
		Max      int64            `json:"max_responses"`
		Opens    *string          `json:"opens_at"`
		Closes   *string          `json:"closes_at"`
	}
	x, e := s.verify(r, "review-update", &p, false)
	if e != nil {
		fail(w, e)
		return
	}
	v, e := s.loadReview(r, x.Session, true)
	if e != nil {
		fail(w, e)
		return
	}
	rev, e := decimal(p.Expected)
	opens, oe := nullableDecimal(p.Opens)
	closes, ce := nullableDecimal(p.Closes)
	if e != nil || oe != nil || ce != nil || (closes != nil && opens != nil && *closes <= *opens) || p.Max < 1 || p.Max > 100 || !p.Content.validWithLimits(s.cfg.Limits) {
		fail(w, bad("invalid_review"))
		return
	}
	tx, e := s.member.Begin(r.Context())
	if e != nil {
		fail(w, e)
		return
	}
	defer tx.Rollback(r.Context())
	old, e := operation(r, tx, x, p.Request)
	if e != nil {
		fail(w, e)
		return
	}
	if old != nil {
		replay, e := withEncryptedContent(old, p.Content)
		if e != nil {
			fail(w, e)
			return
		}
		write(w, 200, replay)
		return
	}
	b, e := json.Marshal(p.Content)
	if e != nil {
		fail(w, e)
		return
	}
	tag, e := tx.Exec(r.Context(), "UPDATE member.reviews SET encrypted_content=$1,max_responses=$2,opens_at=$3,closes_at=$4,revision=revision+1 WHERE id=$5 AND revision=$6 AND state='draft'", b, p.Max, opens, closes, v.ID, rev)
	if e == nil && tag.RowsAffected() != 1 {
		e = problem{409, "revision_conflict"}
	}
	v.Content, v.Max, v.Opens, v.Closes, v.Revision = p.Content, p.Max, opens, closes, rev+1
	if e == nil {
		e = cache(r, tx, x, p.Request, withoutContent(v.view(x.Session.Account)))
	}
	if e == nil {
		e = tx.Commit(r.Context())
	}
	if e != nil {
		fail(w, e)
		return
	}
	write(w, 200, v.view(x.Session.Account))
}

// withoutContent drops client-supplied ciphertext before a view enters the
// operation cache.
func withoutContent(view map[string]any) map[string]any {
	delete(view, "encrypted_content")
	return view
}

// withEncryptedContent rebuilds a cached view with content taken from the
// verified request or the current review row.
func withEncryptedContent(cached json.RawMessage, content encryptedContent) (json.RawMessage, error) {
	view := map[string]json.RawMessage{}
	if e := json.Unmarshal(cached, &view); e != nil {
		return nil, e
	}
	b, e := json.Marshal(content)
	if e != nil {
		return nil, e
	}
	view["encrypted_content"] = b
	return json.Marshal(view)
}

type revisionRequest struct {
	Request  string `json:"request_id"`
	Expected string `json:"expected_revision"`
}

func (s *Server) deleteReview(w http.ResponseWriter, r *http.Request) { s.reviewState(w, r, true) }
func (s *Server) closeReview(w http.ResponseWriter, r *http.Request)  { s.reviewState(w, r, false) }
func (s *Server) reviewState(w http.ResponseWriter, r *http.Request, del bool) {
	action := "review-close"
	if del {
		action = "review-delete"
	}
	var p revisionRequest
	x, e := s.verify(r, action, &p, false)
	if e != nil {
		fail(w, e)
		return
	}
	v, e := s.loadReview(r, x.Session, true)
	if e != nil {
		fail(w, e)
		return
	}
	rev, e := decimal(p.Expected)
	if e != nil {
		fail(w, e)
		return
	}
	tx, e := s.member.Begin(r.Context())
	if e != nil {
		fail(w, e)
		return
	}
	defer tx.Rollback(r.Context())
	old, e := operation(r, tx, x, p.Request)
	if e != nil {
		fail(w, e)
		return
	}
	if old != nil {
		write(w, 200, old)
		return
	}
	var tag interface{ RowsAffected() int64 }
	if del {
		tag, e = tx.Exec(r.Context(), "DELETE FROM member.reviews WHERE id=$1 AND revision=$2 AND state='draft'", v.ID, rev)
	} else {
		tag, e = tx.Exec(r.Context(), "UPDATE member.reviews SET state='closed',revision=revision+1 WHERE id=$1 AND revision=$2 AND state='published'", v.ID, rev)
		if e == nil {
			_, e = tx.Exec(r.Context(), "UPDATE anon.reviews SET state='closed' WHERE id=$1", v.ID)
		}
	}
	if e == nil && tag.RowsAffected() != 1 {
		e = problem{409, "revision_conflict"}
	}
	if e == nil && del {
		_, e = tx.Exec(r.Context(), "DELETE FROM member.vault_objects WHERE account_id=$1 AND id=$2", v.Account, v.ID)
	}
	result := map[string]any{"id": v.ID, "state": "closed", "revision": format(rev + 1), "deleted": del}
	if e == nil {
		e = cache(r, tx, x, p.Request, result)
	}
	if e == nil {
		e = tx.Commit(r.Context())
	}
	if e != nil {
		fail(w, e)
		return
	}
	if !del {
		// The close is committed; purging issuances happens separately and never delays it.
		s.wakeCleanup()
	}
	write(w, 200, result)
}

type descriptor struct {
	V           int              `json:"v"`
	Deployment  string           `json:"deployment_id"`
	Review      string           `json:"review_id"`
	Org         string           `json:"org_id"`
	Membership  string           `json:"reviewer_membership_id"`
	Certificate string           `json:"reviewer_certificate"`
	Content     encryptedContent `json:"encrypted_content"`
	Recipient   string           `json:"recipient_public_key"`
	Issuer      string           `json:"issuer_key_id"`
	Public      string           `json:"issuer_public_key"`
}

func decodeDescriptor(b []byte) (descriptor, error) {
	var d descriptor
	if len(b) > protocol.MaxDescriptorBytes || protocol.StrictJSON(b, &d) != nil || d.V != 3 || !d.Content.valid() {
		return d, bad("invalid_descriptor")
	}
	var fields map[string]json.RawMessage
	if json.Unmarshal(b, &fields) != nil || len(fields) != 10 {
		return d, bad("invalid_descriptor")
	}
	for _, name := range []string{"v", "deployment_id", "review_id", "org_id", "reviewer_membership_id", "reviewer_certificate", "encrypted_content", "recipient_public_key", "issuer_key_id", "issuer_public_key"} {
		if _, ok := fields[name]; !ok {
			return d, bad("invalid_descriptor")
		}
	}
	return d, nil
}

func (s *Server) publish(w http.ResponseWriter, r *http.Request) {
	var p struct {
		Request     string `json:"request_id"`
		Expected    string `json:"expected_revision"`
		Publication string `json:"publication_id"`
	}
	x, e := s.verify(r, "review-publish", &p, false)
	if e != nil {
		fail(w, e)
		return
	}
	v, e := s.loadReview(r, x.Session, true)
	if e != nil {
		fail(w, e)
		return
	}
	rev, e := decimal(p.Expected)
	if e != nil {
		fail(w, e)
		return
	}
	tx, e := s.member.Begin(r.Context())
	if e != nil {
		fail(w, e)
		return
	}
	defer tx.Rollback(r.Context())
	old, e := operation(r, tx, x, p.Request)
	if e != nil {
		fail(w, e)
		return
	}
	if old != nil {
		// The cache holds neither the content nor the key envelope; both come from current rows.
		replay, e := s.publishReplay(r, tx, old, v)
		if e != nil {
			fail(w, e)
			return
		}
		write(w, 200, replay)
		return
	}
	v, e = scanReview(tx.QueryRow(r.Context(), "SELECT "+reviewColumns+" FROM member.reviews r WHERE r.id=$1 FOR UPDATE OF r", v.ID))
	if e != nil {
		fail(w, e)
		return
	}
	if v.State != "draft" || v.Revision != rev {
		fail(w, problem{409, "revision_conflict"})
		return
	}
	var b, sig []byte
	var count int
	if e = tx.QueryRow(r.Context(), "SELECT descriptor,descriptor_signature,recipient_count FROM member.review_publications WHERE review_id=$1 AND id=$2 AND revision=$3 AND expires_at>now()", v.ID, p.Publication, rev).Scan(&b, &sig, &count); e != nil {
		if e == pgx.ErrNoRows {
			e = problem{409, "publication_conflict"}
		}
		fail(w, e)
		return
	}
	// Renewal does not invalidate a still-valid certificate frozen at start.
	// Expiry of that signing certificate does prevent finalization.
	d, e := decodeDescriptor(b)
	if e != nil || !s.validCertificate(d.Certificate, x.Session.Membership, v.Org, v.Membership) || !checkSig(x.Session.Membership, protocol.B64(sig), protocol.E("review-descriptor", b)) {
		fail(w, bad("descriptor_mismatch"))
		return
	}
	if e = promoteEnvelopes(r, tx, v.ID, p.Publication, count); e != nil {
		fail(w, e)
		return
	}
	tag, e := tx.Exec(r.Context(), "UPDATE member.reviews SET state='published',revision=revision+1,descriptor=$1,descriptor_signature=$2 WHERE id=$3 AND revision=$4 AND state='draft'", b, sig, v.ID, rev)
	if e == nil && tag.RowsAffected() != 1 {
		e = problem{409, "revision_conflict"}
	}
	if e == nil {
		_, e = tx.Exec(r.Context(), "INSERT INTO anon.reviews(id,issuer_key_id,issuer_public,descriptor,descriptor_hash,descriptor_signature,state,opens_at,closes_at) VALUES($1,$2,$3,$4,$5,$6,'published',$7,$8)", v.ID, v.Issuer, v.Public, b, protocol.Hash(b), sig, v.Opens, v.Closes)
	}
	v.State, v.Revision, v.Descriptor, v.Signature = "published", rev+1, b, sig
	if e == nil {
		var key, enc, ciphertext []byte
		e = tx.QueryRow(r.Context(), "SELECT encryption_key_id,enc,ciphertext FROM member.review_content_keys WHERE review_id=$1 AND membership_id=$2", v.ID, v.Membership).Scan(&key, &enc, &ciphertext)
		v.Envelope = &contentKeyEnvelope{1, v.Membership, protocol.B64(key), protocol.B64(enc), protocol.B64(ciphertext)}
	}
	if e == nil {
		_, e = tx.Exec(r.Context(), "DELETE FROM member.review_publications WHERE review_id=$1", v.ID)
	}
	if e == nil {
		cached := withoutContent(v.view(x.Session.Account))
		delete(cached, "content_key_envelope")
		e = cache(r, tx, x, p.Request, cached)
	}
	if e == nil {
		e = tx.Commit(r.Context())
	}
	if e != nil {
		fail(w, e)
		return
	}
	write(w, 200, v.view(x.Session.Account))
}

// publishReplay rebuilds a cached publish result with the review's content and
// the creator's content-key envelope read from their rows.
func (s *Server) publishReplay(r *http.Request, tx pgx.Tx, cached json.RawMessage, v *review) (json.RawMessage, error) {
	view := map[string]json.RawMessage{}
	if e := json.Unmarshal(cached, &view); e != nil {
		return nil, e
	}
	var e error
	if view["encrypted_content"], e = json.Marshal(v.Content); e != nil {
		return nil, e
	}
	envelope := any(nil)
	var key, enc, ciphertext []byte
	e = tx.QueryRow(r.Context(), "SELECT encryption_key_id,enc,ciphertext FROM member.review_content_keys WHERE review_id=$1 AND membership_id=$2", v.ID, v.Membership).Scan(&key, &enc, &ciphertext)
	if e == nil {
		envelope = &contentKeyEnvelope{1, v.Membership, protocol.B64(key), protocol.B64(enc), protocol.B64(ciphertext)}
	} else if e != pgx.ErrNoRows {
		return nil, e
	}
	if view["content_key_envelope"], e = json.Marshal(envelope); e != nil {
		return nil, e
	}
	return json.Marshal(view)
}
func (s *Server) issue(w http.ResponseWriter, r *http.Request) {
	var p struct {
		Request string     `json:"request_id"`
		Issuer  string     `json:"issuer_key_id"`
		Blinded string     `json:"blinded_message"`
		Pending vaultWrite `json:"pending_state"`
	}
	x, e := s.verify(r, "issue", &p, false)
	if e != nil {
		fail(w, e)
		return
	}
	if _, e = protocol.Decode(p.Request, 16); e != nil {
		fail(w, bad("invalid_request"))
		return
	}
	blind, e := protocol.Decode(p.Blinded, 384)
	if e != nil {
		fail(w, bad("invalid_blinded_message"))
		return
	}
	if _, err := protocol.Decode(p.Pending.Object.Ciphertext, protocol.PendingPaddingBytes+16); err != nil {
		fail(w, bad("invalid_pending_state"))
		return
	}
	v, e := s.loadReview(r, x.Session, false)
	if e != nil {
		fail(w, e)
		return
	}
	member, e := s.membership(r, x.Session, v.Org, false)
	if e != nil {
		fail(w, e)
		return
	}
	if p.Issuer != v.Issuer {
		fail(w, bad("issuer_mismatch"))
		return
	}
	tx, e := s.member.Begin(r.Context())
	if e != nil {
		fail(w, e)
		return
	}
	defer tx.Rollback(r.Context())
	var state string
	var epoch int64
	// Issuance must not lock or write identity rows (member.accounts,
	// member.memberships): their transaction IDs would be adjacent to the
	// anonymous submission's. Consistency comes from the organization lock
	// (held by every membership mutation), the review row lock and the
	// single-use challenge row (credential changes delete the account's
	// challenges, which orders them against this transaction).
	if e = tx.QueryRow(r.Context(), "SELECT epoch FROM member.accounts WHERE id=$1", x.Account).Scan(&epoch); e != nil {
		fail(w, e)
		return
	}
	if epoch != x.Epoch {
		fail(w, problem{401, "session_revoked"})
		return
	}
	if e = transactionAuthorization(r, tx, x); e != nil {
		fail(w, e)
		return
	}
	var opens, closes *int64
	var max int64
	if e = tx.QueryRow(r.Context(), "SELECT state,opens_at,closes_at,max_responses FROM member.reviews WHERE id=$1 FOR UPDATE", v.ID).Scan(&state, &opens, &closes, &max); e != nil {
		fail(w, e)
		return
	}
	var active, cert string
	if e = tx.QueryRow(r.Context(), "SELECT state,COALESCE(certificate,'') FROM member.memberships WHERE id=$1", member).Scan(&active, &cert); e != nil || active != "approved" || !s.validCertificate(cert, x.Session.Membership, v.Org, member) {
		fail(w, problem{403, "invalid_membership"})
		return
	}
	var oldHash, signature []byte
	var pending json.RawMessage
	e = tx.QueryRow(r.Context(), "SELECT request_hash,blind_signature,pending_object FROM member.issuances WHERE review_id=$1 AND membership_id=$2 AND request_id=$3", v.ID, member, p.Request).Scan(&oldHash, &signature, &pending)
	if e == nil {
		if !equal(oldHash, protocol.Hash(x.Payload)) {
			fail(w, problem{409, "request_conflict"})
			return
		}
		write(w, 200, map[string]any{"request_id": p.Request, "blind_signature": protocol.B64(signature), "pending_state": pending})
		return
	}
	if e != pgx.ErrNoRows {
		fail(w, e)
		return
	}
	if e = consumeIssuanceChallenge(r, tx, x); e != nil {
		fail(w, e)
		return
	}
	now := time.Now().Unix()
	if state != "published" || len(v.Private) == 0 || (opens != nil && now < *opens) || (closes != nil && now >= *closes) {
		fail(w, problem{410, "closed"})
		return
	}
	var count int64
	if e = tx.QueryRow(r.Context(), "SELECT count(*) FROM member.issuances WHERE review_id=$1 AND membership_id=$2", v.ID, member).Scan(&count); e != nil {
		fail(w, e)
		return
	}
	if count >= max {
		fail(w, problem{409, "quota_exhausted"})
		return
	}
	priv, e := s.crypt("issuer/"+v.ID, v.Private, true)
	if e != nil {
		fail(w, e)
		return
	}
	key, e := x509.ParsePKCS1PrivateKey(priv)
	if e != nil {
		fail(w, e)
		return
	}
	signature, e = blindrsa.NewSigner(key).BlindSign(blind)
	if e != nil {
		fail(w, bad("invalid_blinded_message"))
		return
	}
	if e = saveObject(r, tx, x.Session.Account, p.Pending); e == nil {
		if pending, e = json.Marshal(p.Pending.Object); e == nil {
			_, e = tx.Exec(r.Context(), "INSERT INTO member.issuances(review_id,membership_id,request_id,request_hash,blind_signature,pending_object,slot) VALUES($1,$2,$3,$4,$5,$6,$7)", v.ID, member, p.Request, protocol.Hash(x.Payload), signature, pending, count+1)
		}
	}
	if e == nil {
		_, e = tx.Exec(r.Context(), "UPDATE member.reviews SET issued_count=issued_count+1 WHERE id=$1", v.ID)
	}
	if e == nil {
		e = tx.Commit(r.Context())
	}
	if e != nil {
		fail(w, e)
		return
	}
	write(w, 200, map[string]any{"request_id": p.Request, "blind_signature": protocol.B64(signature), "pending_state": pending})
}
func (s *Server) validCertificate(cert string, pub []byte, org, member string) bool {
	b, e := protocol.Decode(cert, -1)
	if e != nil {
		return false
	}
	c, e := x509.ParseCertificate(b)
	if e != nil {
		return false
	}
	raw, ok := c.PublicKey.(ed25519.PublicKey)
	parent, e := x509.ParseCertificate(s.caDER)
	if e != nil {
		return false
	}
	if c.CheckSignatureFrom(parent) != nil || time.Now().Before(parent.NotBefore) || time.Now().After(parent.NotAfter) || len(c.URIs) != 1 || c.URIs[0].String() != "urn:anonce:deployment:"+protocol.B64(s.deployment)+":org:"+org+":member:"+member {
		return false
	}
	return ok && equal(raw, pub) && !c.IsCA && c.KeyUsage&x509.KeyUsageDigitalSignature != 0 && time.Now().Before(c.NotAfter) && time.Now().After(c.NotBefore)
}
func (s *Server) getIssuance(w http.ResponseWriter, r *http.Request) {
	a, e := s.session(r)
	if e != nil {
		fail(w, e)
		return
	}
	v, e := s.loadReview(r, a, false)
	if e != nil {
		fail(w, e)
		return
	}
	member, e := s.membership(r, a, v.Org, false)
	if e != nil {
		fail(w, e)
		return
	}
	var sig []byte
	var pending json.RawMessage
	e = s.member.QueryRow(r.Context(), "SELECT blind_signature,pending_object FROM member.issuances WHERE review_id=$1 AND membership_id=$2 AND request_id=$3", v.ID, member, r.PathValue("request")).Scan(&sig, &pending)
	if e != nil {
		fail(w, problem{404, "not_found"})
		return
	}
	write(w, 200, map[string]any{"request_id": r.PathValue("request"), "blind_signature": protocol.B64(sig), "pending_state": pending})
}
func (s *Server) submissions(w http.ResponseWriter, r *http.Request) {
	a, e := s.session(r)
	if e != nil {
		fail(w, e)
		return
	}
	v, e := s.loadReview(r, a, true)
	if e != nil {
		fail(w, e)
		return
	}
	rows, e := s.member.Query(r.Context(), "SELECT enc,ciphertext,prepared_message,signature,receipt FROM anon.submissions WHERE review_id=$1 AND receipt->>'receipt_id'>$2 ORDER BY receipt->>'receipt_id' LIMIT 51", v.ID, r.URL.Query().Get("after"))
	if e != nil {
		fail(w, e)
		return
	}
	defer rows.Close()
	items := []map[string]any{}
	var next any
	var bytes int
	for rows.Next() {
		var enc, ct, prepared, signature []byte
		var receipt map[string]any
		if e = rows.Scan(&enc, &ct, &prepared, &signature, &receipt); e != nil {
			fail(w, e)
			return
		}
		// A page holds at most 50 items and stops once it carries 4 MiB of
		// ciphertext (always at least one item); more rows then exist.
		if len(items) == 50 || len(items) > 0 && bytes >= submissionPageBytes {
			next = items[len(items)-1]["id"]
			break
		}
		bytes += len(ct)
		items = append(items, map[string]any{"id": receipt["receipt_id"], "enc": protocol.B64(enc), "ciphertext": protocol.B64(ct), "prepared_message": protocol.B64(prepared), "signature": protocol.B64(signature), "receipt": receipt})
	}
	if e = rows.Err(); e != nil {
		fail(w, e)
		return
	}
	write(w, 200, map[string]any{"items": items, "next": next})
}

func nullableFormat(n *int64) any {
	if n == nil {
		return nil
	}
	return format(*n)
}
func nullableDecimal(s *string) (*int64, error) {
	if s == nil {
		return nil, nil
	}
	n, e := decimal(*s)
	return &n, e
}
