// SPDX-License-Identifier: AGPL-3.0-only
package server

import (
	"context"
	"log"
	"sync"
	"time"
)

const (
	cleanupInterval   = time.Minute
	cleanupBatch      = 1000
	cleanupMaxBatches = 10
	cleanupTimeout    = 30 * time.Second
)

// cleanupStep deletes one kind of expired row. The query takes the batch size
// as $1 and must lock candidate rows with SKIP LOCKED so it never waits on a
// concurrent transaction.
type cleanupStep struct {
	name  string
	query string
}

// cleanupSteps are independent; a failure in one never affects the others.
var cleanupSteps = []cleanupStep{
	// Expiry matches challenge verification and consumption, which accept expires == now.
	{"challenges", "DELETE FROM member.challenges WHERE id IN (SELECT id FROM member.challenges WHERE expires<extract(epoch FROM clock_timestamp())::bigint LIMIT $1 FOR UPDATE SKIP LOCKED)"},
	{"sessions", "DELETE FROM member.sessions WHERE id_hash IN (SELECT id_hash FROM member.sessions WHERE expires_at<=now() LIMIT $1 FOR UPDATE SKIP LOCKED)"},
	{"invites", "DELETE FROM member.invites WHERE id_hash IN (SELECT id_hash FROM member.invites WHERE expires_at<=now() LIMIT $1 FOR UPDATE SKIP LOCKED)"},
	// Cached operation results are only needed for client retries; keep them 30 days.
	{"operations", "DELETE FROM member.operations o USING (SELECT account_id,request_id FROM member.operations WHERE created_at<(now() AT TIME ZONE 'UTC')::date-30 LIMIT $1 FOR UPDATE SKIP LOCKED) d WHERE o.account_id=d.account_id AND o.request_id=d.request_id"},
}

// StartCleanup runs a cleanup pass now, then about once a minute and after
// each wake-up, until ctx is cancelled or the returned stop function is
// called. stop cancels the worker and waits for it to finish, so it must run
// before Close. It is safe to call more than once.
func (s *Server) StartCleanup(ctx context.Context) (stop func()) {
	return s.startCleanup(ctx, cleanupInterval)
}

func (s *Server) startCleanup(ctx context.Context, interval time.Duration) (stop func()) {
	ctx, cancel := context.WithCancel(ctx)
	var wg sync.WaitGroup
	wg.Go(func() {
		s.cleanup(ctx, cleanupSteps)
		ticker := time.NewTicker(interval)
		defer ticker.Stop()
		for {
			select {
			case <-ctx.Done():
				return
			case <-ticker.C:
				s.cleanup(ctx, cleanupSteps)
			case <-s.cleanupWake:
				s.cleanup(ctx, cleanupSteps)
			}
		}
	})
	return sync.OnceFunc(func() {
		cancel()
		wg.Wait()
	})
}

// logCleanupFailure logs only the step name: database errors can carry row
// values. Cancellation of the worker is not a failure.
func logCleanupFailure(parent context.Context, name string) {
	if parent.Err() == nil {
		log.Printf("cleanup step failed: %s", name)
	}
}

// cleanup is one bounded pass. Each step deletes in batches of cleanupBatch,
// repeating while batches are full, up to cleanupMaxBatches per step; leftovers
// are taken by the next pass. Failures are logged generically (step name only)
// because database errors can carry row values. Cancellation is not logged.
func (s *Server) cleanup(parent context.Context, steps []cleanupStep) {
	ctx, cancel := context.WithTimeout(parent, cleanupTimeout)
	defer cancel()
	for _, step := range steps {
		for range cleanupMaxBatches {
			tag, e := s.member.Exec(ctx, step.query, cleanupBatch)
			if e != nil {
				logCleanupFailure(parent, step.name)
				break
			}
			if tag.RowsAffected() < cleanupBatch {
				break
			}
		}
	}
	// Last, with its own timeout, so it cannot starve the steps above.
	s.purgeClosedReviews(parent)
}

// wakeCleanup asks a running worker for a prompt pass. It never blocks and is
// a no-op while a wake-up is already pending or no worker is running.
func (s *Server) wakeCleanup() {
	select {
	case s.cleanupWake <- struct{}{}:
	default:
	}
}
