// SPDX-License-Identifier: AGPL-3.0-only
package server

import (
	"context"
	"errors"
	"sync/atomic"
	"time"

	"github.com/jackc/pgx/v5"
)

const (
	// Issuance and pending-object rows carry large jsonb values, so batches stay small.
	purgeBatch      = 50
	purgeReviewPage = 20
	purgeMaxBatches = 200
	purgeTimeout    = 30 * time.Second
	// Atomic scrubs copy potentially large reviews twice. These are operational
	// bounds, not a throughput guarantee: disk capacity and speed still matter.
	scrubTimeout = 35 * time.Minute
	// VACUUM may take far longer than a purge pass; it gets its own bounds.
	vacuumTimeout          = 6 * time.Minute
	vacuumStatementTimeout = "5min"
)

// vacuumPending records that a scrub committed, or a VACUUM failed, and the
// tables still need a VACUUM (FREEZE). It is process-local: after a restart
// autovacuum is the backstop.
var vacuumPending atomic.Bool

// purgeClosedReviews deletes the issuance rows of closed reviews (state
// 'closed', or published with closes_at in the past) together with the pending
// vault objects they created, then scrubs the review (see scrubReview) and
// vacuums. It runs last in a cleanup pass with its own
// timeout so it cannot starve the other steps. A failing review never stops
// the others, and at most one generic failure line is logged per pass.
func (s *Server) purgeClosedReviews(parent context.Context) {
	s.purgeClosedReviewsWithBudget(parent, purgeTimeout)
}

func (s *Server) purgeClosedReviewsWithBudget(parent context.Context, batchBudget time.Duration) {
	ctx, cancel := context.WithTimeout(parent, batchBudget)
	defer cancel()
	budget, after, failed := purgeMaxBatches, "", false
	for budget > 0 {
		ids, e := s.purgeCandidates(ctx, after)
		if e != nil {
			logCleanupFailure(parent, "purge")
			return
		}
		for _, id := range ids {
			if budget <= 0 || ctx.Err() != nil {
				break
			}
			e := s.purgeReview(ctx, id, &budget)
			if e == nil {
				e = s.scrubReview(parent, id)
			}
			if e != nil && !failed {
				failed = true
				logCleanupFailure(parent, "purge")
			}
		}
		if len(ids) < purgeReviewPage || ctx.Err() != nil {
			break
		}
		after = ids[len(ids)-1]
	}
	if vacuumPending.Load() && parent.Err() == nil {
		s.vacuumAfterScrub(parent)
	}
}

// purgeCandidates pages closed reviews that still have issuances or have not
// been scrubbed, by id, so a review whose rows cannot be purged this pass never
// hides later reviews.
func (s *Server) purgeCandidates(ctx context.Context, after string) ([]string, error) {
	rows, e := s.member.Query(ctx, `SELECT r.id FROM member.reviews r
 WHERE r.id>$1 AND (r.state='closed' OR (r.state='published' AND r.closes_at<=$2))
 AND (NOT r.purged OR EXISTS(SELECT 1 FROM member.issuances i WHERE i.review_id=r.id))
 ORDER BY r.id LIMIT $3`, after, time.Now().Unix(), purgeReviewPage)
	if e != nil {
		return nil, e
	}
	defer rows.Close()
	var ids []string
	for rows.Next() {
		var id string
		if e = rows.Scan(&id); e != nil {
			return nil, e
		}
		ids = append(ids, id)
	}
	return ids, rows.Err()
}

// purgeReview walks one review's issuances in key order, one transaction per
// batch. The cursor moves past rows that were skipped, so they are retried by
// the next pass instead of looping within this one.
func (s *Server) purgeReview(ctx context.Context, review string, budget *int) error {
	var member, request string
	for *budget > 0 {
		*budget--
		n, last, e := s.purgeBatchOf(ctx, review, member, request)
		if e != nil {
			return e
		}
		if n < purgeBatch {
			return nil
		}
		member, request = last[0], last[1]
	}
	return nil
}

// purgeBatchOf purges one batch after the cursor and reports how many
// issuances it saw (not how many it deleted) and the last key seen.
//
// Lock order: the review row (SKIP LOCKED), then vault rows (SKIP LOCKED).
// Account and membership rows are never locked, and no lock is waited for, so
// the purge cannot deadlock with issuance, vault writes or credential reset.
// An issuance is deleted only when no equal vault object remains, so a vault
// row skipped because another transaction holds it is retried on the next pass.
func (s *Server) purgeBatchOf(ctx context.Context, review, member, request string) (n int, last [2]string, err error) {
	tx, e := s.member.Begin(ctx)
	if e != nil {
		return 0, last, e
	}
	defer tx.Rollback(context.WithoutCancel(ctx))
	var state string
	var closes *int64
	e = tx.QueryRow(ctx, "SELECT state,closes_at FROM member.reviews WHERE id=$1 FOR UPDATE SKIP LOCKED", review).Scan(&state, &closes)
	if errors.Is(e, pgx.ErrNoRows) {
		return 0, last, nil
	}
	if e != nil {
		return 0, last, e
	}
	// Same clock and comparison as issuance.
	if state != "closed" && (state != "published" || closes == nil || time.Now().Unix() < *closes) {
		return 0, last, nil
	}
	// Keys only: the large jsonb values stay in the database.
	rows, e := tx.Query(ctx, `SELECT i.membership_id,i.request_id,COALESCE(m.account_id,''),COALESCE(i.pending_object->>'id','')
 FROM member.issuances i LEFT JOIN member.memberships m ON m.id=i.membership_id
 WHERE i.review_id=$1 AND (i.membership_id,i.request_id)>($2,$3)
 ORDER BY i.membership_id,i.request_id LIMIT $4`, review, member, request, purgeBatch)
	if e != nil {
		return 0, last, e
	}
	var members, requests, accounts, objects []string
	for rows.Next() {
		var m, r, a, o string
		if e = rows.Scan(&m, &r, &a, &o); e != nil {
			rows.Close()
			return 0, last, e
		}
		members, requests, accounts, objects = append(members, m), append(requests, r), append(accounts, a), append(objects, o)
	}
	rows.Close()
	if e = rows.Err(); e != nil {
		return 0, last, e
	}
	if len(members) == 0 {
		return 0, last, nil
	}
	last = [2]string{members[len(members)-1], requests[len(requests)-1]}
	// Lock only pending objects that still equal what the issuance stored. Every
	// join is a primary-key lookup driven by the batch keys.
	rows, e = tx.Query(ctx, `SELECT v.account_id,v.id
 FROM unnest($2::text[],$3::text[],$4::text[],$5::text[]) k(membership_id,request_id,account_id,object_id)
 JOIN member.issuances i ON i.review_id=$1 AND i.membership_id=k.membership_id AND i.request_id=k.request_id
 JOIN member.vault_objects v ON v.account_id=k.account_id AND v.id=k.object_id AND v.object=i.pending_object
 FOR UPDATE OF v SKIP LOCKED`, review, members, requests, accounts, objects)
	if e != nil {
		return 0, last, e
	}
	var lockedAccounts, lockedIDs []string
	for rows.Next() {
		var a, id string
		if e = rows.Scan(&a, &id); e != nil {
			rows.Close()
			return 0, last, e
		}
		lockedAccounts, lockedIDs = append(lockedAccounts, a), append(lockedIDs, id)
	}
	rows.Close()
	if e = rows.Err(); e != nil {
		return 0, last, e
	}
	if _, e = tx.Exec(ctx, "DELETE FROM member.vault_objects v USING unnest($1::text[],$2::text[]) k(account_id,id) WHERE v.account_id=k.account_id AND v.id=k.id", lockedAccounts, lockedIDs); e != nil {
		return 0, last, e
	}
	if _, e = tx.Exec(ctx, `DELETE FROM member.issuances i
 USING unnest($2::text[],$3::text[],$4::text[],$5::text[]) k(membership_id,request_id,account_id,object_id)
 WHERE i.review_id=$1 AND i.membership_id=k.membership_id AND i.request_id=k.request_id
 AND NOT EXISTS(SELECT 1 FROM member.vault_objects v WHERE v.account_id=k.account_id AND v.id=k.object_id AND v.object=i.pending_object)`, review, members, requests, accounts, objects); e != nil {
		return 0, last, e
	}
	if e = tx.Commit(ctx); e != nil {
		return 0, last, e
	}
	return len(members), last, nil
}

// scrubReview runs once a closed review has no issuances left. In one
// transaction it closes the review for the anonymous writer, re-inserts every
// submission row of the review so all share one new xmin (removing the
// transaction-id adjacency between submissions and the rows written next to them
// at issuance), and clears the issuer private key. The review row lock is taken
// first and never waited for; the anon.reviews update comes before the
// submissions rewrite so it serialises with accept_submission, which holds that
// row lock while inserting. Reviews that are open, already scrubbed, locked, or
// that gained issuances are left for a later pass.
func (s *Server) scrubReview(ctx context.Context, review string) error {
	ctx, cancel := context.WithTimeout(ctx, scrubTimeout)
	defer cancel()
	tx, e := s.member.Begin(ctx)
	if e != nil {
		return e
	}
	defer tx.Rollback(context.WithoutCancel(ctx))
	// Transaction-local settings cannot leak into the request pool. Keep lock
	// waits short while allowing the atomic storage rewrite longer than normal
	// member requests. The context bounds the complete transaction.
	if _, e = tx.Exec(ctx, "SET LOCAL statement_timeout='30min'; SET LOCAL lock_timeout='5s'"); e != nil {
		return e
	}
	var state string
	var closes *int64
	var purged bool
	e = tx.QueryRow(ctx, "SELECT state,closes_at,purged FROM member.reviews WHERE id=$1 FOR UPDATE SKIP LOCKED", review).Scan(&state, &closes, &purged)
	if errors.Is(e, pgx.ErrNoRows) {
		return nil
	}
	if e != nil {
		return e
	}
	// Same clock and comparison as issuance.
	if purged || (state != "closed" && (state != "published" || closes == nil || time.Now().Unix() < *closes)) {
		return nil
	}
	var issued bool
	if e = tx.QueryRow(ctx, "SELECT EXISTS(SELECT 1 FROM member.issuances WHERE review_id=$1)", review).Scan(&issued); e != nil {
		return e
	}
	if issued {
		return nil
	}
	if _, e = tx.Exec(ctx, "UPDATE anon.reviews SET state='closed' WHERE id=$1", review); e != nil {
		return e
	}
	// Rewrite every submission as a new row. An UPDATE would keep each row's
	// out-of-line (TOAST) value and its arrival order, and the TOAST value ids and
	// physical order would still reflect when each submission arrived. Copying
	// the rows out, deleting them and inserting them again in token_hash order
	// gives every column fresh storage (external values are detoasted when a row
	// is copied between relations), one new xmin, and an order unrelated to
	// arrival.
	if _, e = tx.Exec(ctx, `CREATE TEMP TABLE scrub_submissions ON COMMIT DROP AS
 SELECT review_id,issuer_key_id,token_hash,submission_hash,prepared_message,signature,enc,ciphertext,receipt
 FROM anon.submissions WHERE review_id=$1`, review); e != nil {
		return e
	}
	if _, e = tx.Exec(ctx, "DELETE FROM anon.submissions WHERE review_id=$1", review); e != nil {
		return e
	}
	if _, e = tx.Exec(ctx, `INSERT INTO anon.submissions(review_id,issuer_key_id,token_hash,submission_hash,prepared_message,signature,enc,ciphertext,receipt)
 SELECT review_id,issuer_key_id,token_hash,submission_hash,prepared_message,signature,enc,ciphertext,receipt
 FROM pg_temp.scrub_submissions ORDER BY token_hash`); e != nil {
		return e
	}
	if _, e = tx.Exec(ctx, "UPDATE member.reviews SET purged=true, issuer_private=NULL WHERE id=$1", review); e != nil {
		return e
	}
	if e = tx.Commit(ctx); e != nil {
		return e
	}
	vacuumPending.Store(true)
	return nil
}

// vacuumAfterScrub freezes the tables that held identity-adjacent transaction
// ids so dead tuples are reclaimed and the scrubbed rows are not rewritten
// later. VACUUM cannot run in a transaction, so it uses the simple protocol on
// a dedicated connection with a longer statement timeout, which is reset
// afterwards (or the connection is discarded). Failure is logged generically
// and retried by the next pass.
func (s *Server) vacuumAfterScrub(parent context.Context) {
	ctx, cancel := context.WithTimeout(parent, vacuumTimeout)
	defer cancel()
	vacuumPending.Store(false)
	conn, e := s.member.Acquire(ctx)
	if e != nil {
		vacuumPending.Store(true)
		logCleanupFailure(parent, "vacuum")
		return
	}
	failed := false
	defer func() {
		if failed {
			vacuumPending.Store(true)
			logCleanupFailure(parent, "vacuum")
		}
	}()
	defer conn.Release()
	simple := pgx.QueryExecModeSimpleProtocol
	if _, e = conn.Exec(ctx, "SET statement_timeout='"+vacuumStatementTimeout+"'", simple); e != nil {
		failed = true
		return
	}
	_, e = conn.Exec(ctx, "VACUUM (FREEZE) anon.submissions, anon.reviews, member.issuances, member.vault_objects, member.challenges, member.reviews, member.accounts, member.memberships", simple)
	if _, re := conn.Exec(context.WithoutCancel(ctx), "RESET statement_timeout", simple); re != nil {
		// Never return a connection with the long timeout to the pool.
		_ = conn.Hijack().Close(context.WithoutCancel(ctx))
	}
	failed = e != nil
}
