// SPDX-License-Identifier: AGPL-3.0-only
package server

import (
	"context"
	"errors"
	"time"

	"github.com/jackc/pgx/v5"
)

const (
	// Issuance and pending-object rows carry large jsonb values, so batches stay small.
	purgeBatch      = 50
	purgeReviewPage = 20
	purgeMaxBatches = 200
	purgeTimeout    = 30 * time.Second
)

// purgeClosedReviews deletes the issuance rows of closed reviews (state
// 'closed', or published with closes_at in the past) together with the pending
// vault objects they created. It runs last in a cleanup pass with its own
// timeout so it cannot starve the other steps. A failing review never stops
// the others, and at most one generic failure line is logged per pass.
func (s *Server) purgeClosedReviews(parent context.Context) {
	ctx, cancel := context.WithTimeout(parent, purgeTimeout)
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
			if e := s.purgeReview(ctx, id, &budget); e != nil && !failed {
				failed = true
				logCleanupFailure(parent, "purge")
			}
		}
		if len(ids) < purgeReviewPage || ctx.Err() != nil {
			return
		}
		after = ids[len(ids)-1]
	}
}

// purgeCandidates pages closed reviews that still have issuances, by id, so a
// review whose rows cannot be purged this pass never hides later reviews.
func (s *Server) purgeCandidates(ctx context.Context, after string) ([]string, error) {
	rows, e := s.member.Query(ctx, `SELECT r.id FROM member.reviews r
 WHERE r.id>$1 AND (r.state='closed' OR (r.state='published' AND r.closes_at<=$2))
 AND EXISTS(SELECT 1 FROM member.issuances i WHERE i.review_id=r.id)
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
	rows, e := tx.Query(ctx, `SELECT i.membership_id,i.request_id,m.account_id,COALESCE(i.pending_object->>'id','')
 FROM member.issuances i JOIN member.memberships m ON m.id=i.membership_id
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
