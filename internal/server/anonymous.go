// SPDX-License-Identifier: AGPL-3.0-only
package server

import (
	"bytes"
	"crypto/rsa"
	"crypto/x509"
	"encoding/json"
	"github.com/cloudflare/circl/blindsign/blindrsa"
	"github.com/jackc/pgx/v5"
	"github.com/mandipnotroot/anonce-platform/internal/protocol"
	"net/http"
	"strconv"
	"time"
)

func (s *Server) publicReview(w http.ResponseWriter, r *http.Request) {
	var state string
	var desc, sig []byte
	if e := s.anonymous.QueryRow(r.Context(), "SELECT state,descriptor,descriptor_signature FROM anon.reviews WHERE id=$1", r.PathValue("id")).Scan(&state, &desc, &sig); e != nil {
		fail(w, problem{404, "not_found"})
		return
	}
	write(w, 200, map[string]string{"state": state, "descriptor": protocol.B64(desc), "descriptor_signature": protocol.B64(sig)})
}

type submission struct {
	Review     string `json:"review_id"`
	Issuer     string `json:"issuer_key_id"`
	Prepared   string `json:"prepared_message"`
	Signature  string `json:"signature"`
	Enc        string `json:"enc"`
	Ciphertext string `json:"ciphertext"`
}

func (s *Server) submit(w http.ResponseWriter, r *http.Request) {
	var p submission
	if e := body(r, &p); e != nil {
		fail(w, e)
		return
	}
	rid, e := protocol.Decode(p.Review, 16)
	if e != nil {
		fail(w, bad("invalid_review"))
		return
	}
	kid, e := protocol.Decode(p.Issuer, 32)
	if e != nil {
		fail(w, bad("invalid_issuer"))
		return
	}
	prepared, e := protocol.Decode(p.Prepared, -1)
	if e != nil || len(prepared) > protocol.MaxPreparedMessageBytes {
		fail(w, bad("invalid_message"))
		return
	}
	sig, e := protocol.Decode(p.Signature, 384)
	if e != nil {
		fail(w, bad("invalid_signature"))
		return
	}
	enc, e := protocol.Decode(p.Enc, 32)
	if e != nil {
		fail(w, bad("invalid_enc"))
		return
	}
	ct, e := protocol.Decode(p.Ciphertext, -1)
	if e != nil || len(ct) < 16 || len(ct) > s.cfg.Limits.Effective().MaxResponseBytes {
		fail(w, bad("invalid_ciphertext"))
		return
	}
	var pub, dh []byte
	var issuer string
	if e = s.anonymous.QueryRow(r.Context(), "SELECT issuer_public,descriptor_hash,issuer_key_id FROM anon.reviews WHERE id=$1", p.Review).Scan(&pub, &dh, &issuer); e != nil {
		fail(w, problem{404, "not_found"})
		return
	}
	key, e := x509.ParsePKIXPublicKey(pub)
	if e != nil {
		fail(w, e)
		return
	}
	pk, ok := key.(*rsa.PublicKey)
	if !ok || pk.N.BitLen() != 3072 || issuer != p.Issuer {
		fail(w, bad("invalid_issuer"))
		return
	}
	prefix := protocol.E("authorization", s.deployment, rid, dh, kid, make([]byte, 32))
	if len(prepared) != 32+len(prefix) {
		fail(w, bad("invalid_authorization"))
		return
	}
	serial := prepared[len(prepared)-32:]
	expected := protocol.E("authorization", s.deployment, rid, dh, kid, serial)
	if !bytes.Equal(prepared[32:], expected) {
		fail(w, bad("invalid_authorization"))
		return
	}
	v, e := blindrsa.NewVerifier(blindrsa.SHA384PSSRandomized, pk)
	if e != nil {
		fail(w, e)
		return
	}
	if e = v.Verify(prepared, sig); e != nil {
		fail(w, bad("invalid_signature"))
		return
	}
	th := protocol.Hash(protocol.E("token", rid, kid, serial))
	sh := protocol.Hash(protocol.E("submission", rid, kid, prepared, sig, enc, ct))
	receiptID := protocol.Random(16)
	// Day-granular acceptance time avoids a fine-grained timing label on receipts.
	now := uint64(time.Now().UTC().Truncate(24 * time.Hour).Unix())
	rh, e := protocol.ResponseHash(s.deployment, rid, dh, kid, enc, ct)
	if e != nil {
		fail(w, e)
		return
	}
	receipt, e := protocol.SignReceipt(protocol.Receipt{V: 2, DeploymentID: protocol.B64(s.deployment), ReceiptID: protocol.B64(receiptID), ReviewID: p.Review, DescriptorHash: protocol.B64(dh), IssuerKeyID: p.Issuer, ResponseHash: protocol.B64(rh), AcceptedAt: strconv.FormatUint(now, 10), ReceiptKeyID: protocol.B64(s.receiptID)}, s.receipt)
	if e != nil {
		fail(w, e)
		return
	}
	b, e := json.Marshal(receipt)
	if e != nil {
		fail(w, e)
		return
	}
	var result json.RawMessage
	e = s.anonymous.QueryRow(r.Context(), "SELECT anon.accept_submission($1,$2,$3,$4,$5,$6,$7,$8,$9)", p.Review, p.Issuer, th, sh, prepared, sig, enc, ct, b).Scan(&result)
	if e != nil {
		fail(w, e)
		return
	}
	write(w, 200, result)
}
func (s *Server) lookup(w http.ResponseWriter, r *http.Request) {
	var p struct {
		Review string `json:"review_id"`
		Issuer string `json:"issuer_key_id"`
		Serial string `json:"serial"`
	}
	if e := body(r, &p); e != nil {
		fail(w, e)
		return
	}
	rid, e := protocol.Decode(p.Review, 16)
	if e != nil {
		fail(w, bad("invalid_review"))
		return
	}
	kid, e := protocol.Decode(p.Issuer, 32)
	if e != nil {
		fail(w, bad("invalid_issuer"))
		return
	}
	serial, e := protocol.Decode(p.Serial, 32)
	if e != nil {
		fail(w, bad("invalid_serial"))
		return
	}
	th := protocol.Hash(protocol.E("token", rid, kid, serial))
	var result json.RawMessage
	e = s.anonymous.QueryRow(r.Context(), "SELECT receipt FROM anon.submissions WHERE review_id=$1 AND issuer_key_id=$2 AND token_hash=$3", p.Review, p.Issuer, th).Scan(&result)
	if e == pgx.ErrNoRows {
		fail(w, problem{404, "not_found"})
		return
	}
	if e != nil {
		fail(w, e)
		return
	}
	write(w, 200, result)
}
