// SPDX-License-Identifier: AGPL-3.0-only
package server

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"log"
	"os"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/jackc/pgx/v5/pgconn"
	"github.com/mandipnotroot/anonce-platform/internal/protocol"
)

type purgeFixture struct {
	t      *testing.T
	s      *Server
	u      *testUser
	org    string
	member string
}

// newPurgeFixture creates one user who owns an organization. Reviews and issuances
// are storage fixtures; every assertion is scoped to rows the test created.
func newPurgeFixture(t *testing.T) *purgeFixture {
	s := testServer(t)
	h := s.Handler()
	u := newUser(t, s, h)
	v := result(t, request(h, "POST", "/api/member/orgs", signed(t, s, h, u, "org-create", map[string]string{"request_id": protocol.ID(), "name": "Purge"}, false), u), 201)
	return &purgeFixture{t: t, s: s, u: u, org: v["id"].(string), member: v["membership_id"].(string)}
}

func (f *purgeFixture) exec(sql string, args ...any) {
	f.t.Helper()
	if _, e := f.s.member.Exec(f.t.Context(), sql, args...); e != nil {
		f.t.Fatal(e)
	}
}

func (f *purgeFixture) count(sql string, args ...any) (n int) {
	f.t.Helper()
	if e := f.s.member.QueryRow(f.t.Context(), sql, args...).Scan(&n); e != nil {
		f.t.Fatal(e)
	}
	return n
}

func (f *purgeFixture) vault(account, id string, o object) {
	f.t.Helper()
	b, _ := json.Marshal(o)
	f.exec("INSERT INTO member.vault_objects VALUES($1,$2,1,$3)", account, id, b)
}

// review inserts a review and the creator's review-key vault object (id = review id).
func (f *purgeFixture) review(state string, closes *int64) string {
	f.t.Helper()
	return f.reviewWithID(protocol.ID(), state, closes)
}

func (f *purgeFixture) reviewWithID(id, state string, closes *int64) string {
	f.t.Helper()
	f.exec("INSERT INTO member.reviews(id,org_id,account_id,membership_id,encrypted_content,issuer_private,issuer_public,issuer_key_id,state,max_responses,closes_at,issued_count) VALUES($1,$2,$3,$4,'{}','\\x00','\\x00',$5,$6,100,$7,5)", id, f.org, f.u.id, f.member, protocol.ID(), state, closes)
	key := fakeObject()
	key.ID = id
	f.vault(f.u.id, id, key)
	return id
}

// issuances adds n issuances for the membership, each with its pending vault object.
func (f *purgeFixture) issuances(review string, n int) (pending []object) {
	f.t.Helper()
	return f.issuancesFor(review, f.member, f.u.id, n, 1)
}

func (f *purgeFixture) issuancesFor(review, member, account string, n, firstSlot int) (pending []object) {
	f.t.Helper()
	for i := range n {
		o := fakeObject()
		b, _ := json.Marshal(o)
		f.vault(account, o.ID, o)
		f.exec("INSERT INTO member.issuances VALUES($1,$2,$3,'\\x01','\\x02',$4,$5)", review, member, protocol.ID(), b, firstSlot+i)
		pending = append(pending, o)
	}
	return pending
}

func (f *purgeFixture) issuanceCount(review string) int {
	f.t.Helper()
	return f.count("SELECT count(*) FROM member.issuances WHERE review_id=$1", review)
}

func (f *purgeFixture) vaultExists(account, id string) bool {
	f.t.Helper()
	return f.count("SELECT count(*) FROM member.vault_objects WHERE account_id=$1 AND id=$2", account, id) == 1
}

func (f *purgeFixture) purge() {
	f.t.Helper()
	f.s.purgeClosedReviews(f.t.Context())
}

func TestIntegrationPurgeSelectsClosedReviewsAndKeepsOtherObjects(t *testing.T) {
	f := newPurgeFixture(t)
	past := time.Now().Add(-time.Minute).Unix()
	future := time.Now().Add(time.Hour).Unix()
	closed, scheduled := f.review("closed", nil), f.review("published", &past)
	open, openLater, draft := f.review("published", nil), f.review("published", &future), f.review("draft", nil)
	closedPending, scheduledPending := f.issuances(closed, 2), f.issuances(scheduled, 2)
	openPending, laterPending, draftPending := f.issuances(open, 1), f.issuances(openLater, 1), f.issuances(draft, 1)

	// Unrelated objects: a membership key, a same-id object under another account,
	// and a pending object the user rewrote after issuance.
	membershipKey := fakeObject()
	f.vault(f.u.id, membershipKey.ID, membershipKey)
	other := newUser(t, f.s, f.s.Handler())
	f.vault(other.id, closedPending[0].ID, closedPending[0])
	rewritten := closedPending[1]
	changed := fakeObject()
	changed.ID = rewritten.ID
	changed.Revision = "2"
	b, _ := json.Marshal(changed)
	f.exec("UPDATE member.vault_objects SET object=$3,revision=2 WHERE account_id=$1 AND id=$2", f.u.id, rewritten.ID, b)

	f.purge()

	for _, r := range []string{closed, scheduled} {
		if n := f.issuanceCount(r); n != 0 {
			t.Fatalf("closed review kept %d issuances", n)
		}
		if !f.vaultExists(f.u.id, r) {
			t.Fatal("review key object deleted")
		}
	}
	for _, o := range scheduledPending {
		if f.vaultExists(f.u.id, o.ID) {
			t.Fatal("pending object of scheduled close kept")
		}
	}
	if f.vaultExists(f.u.id, closedPending[0].ID) {
		t.Fatal("matching pending object kept")
	}
	if !f.vaultExists(other.id, closedPending[0].ID) {
		t.Fatal("same-id object of another account deleted")
	}
	if !f.vaultExists(f.u.id, rewritten.ID) {
		t.Fatal("rewritten object deleted")
	}
	if !f.vaultExists(f.u.id, membershipKey.ID) {
		t.Fatal("membership key object deleted")
	}
	for r, pending := range map[string][]object{open: openPending, openLater: laterPending, draft: draftPending} {
		if f.issuanceCount(r) != 1 || !f.vaultExists(f.u.id, pending[0].ID) || !f.vaultExists(f.u.id, r) {
			t.Fatal("review that is not closed was touched")
		}
	}
	// Counters are untouched by the purge.
	if f.count("SELECT count(*) FROM member.reviews WHERE id=ANY($1) AND issued_count=5", []string{closed, scheduled, open, openLater, draft}) != 5 {
		t.Fatal("issued_count changed")
	}
}

func TestIntegrationPurgeClearsPublishedReviewWhenCloseTimePasses(t *testing.T) {
	f := newPurgeFixture(t)
	soon := time.Now().Add(2 * time.Second).Unix()
	review := f.review("published", &soon)
	pending := f.issuances(review, 1)
	f.purge()
	if f.issuanceCount(review) != 1 {
		t.Fatal("purged before closes_at")
	}
	deadline := time.Now().Add(10 * time.Second)
	for time.Now().Unix() < soon && time.Now().Before(deadline) {
		time.Sleep(50 * time.Millisecond)
	}
	f.purge()
	if f.issuanceCount(review) != 0 || f.vaultExists(f.u.id, pending[0].ID) {
		t.Fatal("not purged after closes_at")
	}
}

func TestIntegrationPurgeMultipleBatches(t *testing.T) {
	f := newPurgeFixture(t)
	review := f.review("closed", nil)
	const rows = 2*purgeBatch + 20
	pending := f.issuances(review, rows)
	f.purge()
	if n := f.issuanceCount(review); n != 0 {
		t.Fatalf("%d issuances remain", n)
	}
	for _, o := range pending {
		if f.vaultExists(f.u.id, o.ID) {
			t.Fatal("pending object remains")
		}
	}
	if !f.vaultExists(f.u.id, review) {
		t.Fatal("review key deleted")
	}
}

func TestIntegrationPurgeSkipsLockedVaultRowAndRetries(t *testing.T) {
	f := newPurgeFixture(t)
	review := f.review("closed", nil)
	pending := f.issuances(review, 3)
	tx, e := f.s.member.Begin(t.Context())
	if e != nil {
		t.Fatal(e)
	}
	defer tx.Rollback(context.Background())
	if _, e := tx.Exec(t.Context(), "SELECT 1 FROM member.vault_objects WHERE account_id=$1 AND id=$2 FOR UPDATE", f.u.id, pending[1].ID); e != nil {
		t.Fatal(e)
	}
	done := make(chan struct{})
	go func() {
		f.purge()
		close(done)
	}()
	select {
	case <-done:
	case <-time.After(10 * time.Second):
		t.Fatal("purge blocked on a locked vault row")
	}
	// The locked object and its issuance are kept together; later rows are not hidden.
	if f.issuanceCount(review) != 1 || !f.vaultExists(f.u.id, pending[1].ID) {
		t.Fatal("locked row was not retained intact")
	}
	if f.vaultExists(f.u.id, pending[0].ID) || f.vaultExists(f.u.id, pending[2].ID) {
		t.Fatal("rows around the locked one were not purged")
	}
	if e := tx.Commit(t.Context()); e != nil {
		t.Fatal(e)
	}
	f.purge()
	if f.issuanceCount(review) != 0 || f.vaultExists(f.u.id, pending[1].ID) {
		t.Fatal("retry did not purge the released row")
	}
}

// closeReview closes a published storage-fixture review through the real handler.
func (f *purgeFixture) closeReview(review string, revision string) {
	f.t.Helper()
	h := f.s.Handler()
	env := signed(f.t, f.s, h, f.u, "review-close", revisionRequest{protocol.ID(), revision}, false)
	result(f.t, request(h, "POST", "/api/member/reviews/"+review+"/close", env, f.u), 200)
}

func TestIntegrationManualCloseWakesWorker(t *testing.T) {
	f := newPurgeFixture(t)
	review := f.review("published", nil)
	pending := f.issuances(review, 3)
	// The marker is a closed review that sorts after every existing review id (an
	// extension of the maximum is greater under any collation) and still has an
	// issuance. The candidate query pages in id order, so once the startup pass has
	// purged the marker it has already examined, and skipped, the open review and
	// has nothing left to do. Only then is the review closed, so a purge after
	// that can only come from the wake-up. Both rows exist before the worker starts.
	var marker string
	if e := f.s.member.QueryRow(t.Context(), "SELECT max(id)||'z' FROM member.reviews").Scan(&marker); e != nil {
		t.Fatal(e)
	}
	f.reviewWithID(marker, "closed", nil)
	f.issuances(marker, 1)
	// A long interval means only the startup pass and wake-ups can purge.
	stop := f.s.startCleanup(t.Context(), time.Hour)
	defer stop()
	for deadline := time.Now().Add(10 * time.Second); f.issuanceCount(marker) != 0; time.Sleep(10 * time.Millisecond) {
		if time.Now().After(deadline) {
			t.Fatal("startup pass did not purge the marker")
		}
	}
	if f.issuanceCount(review) != 3 {
		t.Fatal("open review purged")
	}
	f.closeReview(review, "1")
	deadline := time.Now().Add(10 * time.Second)
	for f.issuanceCount(review) != 0 || f.vaultExists(f.u.id, pending[0].ID) {
		if time.Now().After(deadline) {
			t.Fatal("close did not wake the worker")
		}
		time.Sleep(10 * time.Millisecond)
	}
	if f.count("SELECT count(*) FROM member.reviews WHERE id=$1 AND state='closed'", review) != 1 {
		t.Fatal("review not closed")
	}
}

func TestIntegrationManualCloseWithoutWorkerDoesNotBlock(t *testing.T) {
	f := newPurgeFixture(t)
	review := f.review("published", nil)
	f.issuances(review, 1)
	done := make(chan struct{})
	go func() {
		defer close(done)
		f.closeReview(review, "1")
		// A pending wake-up never blocks later closers or wakers either.
		for range 3 {
			f.s.wakeCleanup()
		}
	}()
	select {
	case <-done:
	case <-time.After(10 * time.Second):
		t.Fatal("close blocked without a worker")
	}
	if f.issuanceCount(review) != 1 {
		t.Fatal("close purged synchronously")
	}
	f.purge()
	if f.issuanceCount(review) != 0 {
		t.Fatal("pass did not clear a review closed earlier")
	}
}

func TestIntegrationCloseSucceedsWhenPurgeFails(t *testing.T) {
	f := newPurgeFixture(t)
	review := f.review("published", nil)
	pending := f.issuances(review, 2)
	name := "purge_fail_" + strings.NewReplacer("-", "x").Replace(strings.ToLower(protocol.ID()[:12]))
	f.exec("CREATE FUNCTION member." + name + "() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'purge fixture failure'; END $$")
	t.Cleanup(func() {
		_, _ = f.s.member.Exec(context.Background(), "DROP TRIGGER IF EXISTS "+name+" ON member.issuances")
		_, _ = f.s.member.Exec(context.Background(), "DROP FUNCTION IF EXISTS member."+name+"()")
	})
	f.exec("CREATE TRIGGER " + name + " BEFORE DELETE ON member.issuances FOR EACH ROW WHEN (OLD.review_id='" + review + "') EXECUTE FUNCTION member." + name + "()")
	var out lockedBuffer
	log.SetOutput(&out)
	t.Cleanup(func() { log.SetOutput(os.Stderr) })
	stop := f.s.startCleanup(t.Context(), time.Hour)
	defer stop()
	f.closeReview(review, "1")
	for deadline := time.Now().Add(10 * time.Second); !strings.Contains(out.String(), "cleanup step failed: purge"); time.Sleep(10 * time.Millisecond) {
		if time.Now().After(deadline) {
			t.Fatal("purge failure not logged")
		}
	}
	if got := out.String(); strings.Contains(got, review) || strings.Contains(got, "fixture failure") {
		t.Fatalf("log leaked details: %q", got)
	}
	// The close stands, nothing was half purged, and the server keeps serving.
	if f.count("SELECT count(*) FROM member.reviews WHERE id=$1 AND state='closed'", review) != 1 || f.issuanceCount(review) != 2 || !f.vaultExists(f.u.id, pending[0].ID) {
		t.Fatal("failed purge left partial state")
	}
	result(t, request(f.s.Handler(), "GET", "/api/member/reviews/"+review, nil, f.u), 200)
	f.exec("DROP TRIGGER " + name + " ON member.issuances")
	// A wake-up may already be pending from the close, so ask again until a pass runs.
	for deadline := time.Now().Add(10 * time.Second); f.issuanceCount(review) != 0; time.Sleep(10 * time.Millisecond) {
		f.s.wakeCleanup()
		if time.Now().After(deadline) {
			t.Fatal("failure was not retried")
		}
	}
}

// lockedBuffer is a log sink the worker goroutine writes while the test reads it.
type lockedBuffer struct {
	mu sync.Mutex
	b  bytes.Buffer
}

func (l *lockedBuffer) Write(p []byte) (int, error) {
	l.mu.Lock()
	defer l.mu.Unlock()
	return l.b.Write(p)
}

func (l *lockedBuffer) String() string {
	l.mu.Lock()
	defer l.mu.Unlock()
	return l.b.String()
}

// issuer mirrors the lock order of the issue handler: account, review, then writes.
func (f *purgeFixture) issueOnce(account, member, review string) (pendingID string, err error) {
	ctx := context.Background()
	tx, e := f.s.member.Begin(ctx)
	if e != nil {
		return "", e
	}
	defer tx.Rollback(ctx)
	if _, e = tx.Exec(ctx, "SELECT 1 FROM member.accounts WHERE id=$1 FOR UPDATE", account); e != nil {
		return "", e
	}
	var state string
	if e = tx.QueryRow(ctx, "SELECT state FROM member.reviews WHERE id=$1 FOR UPDATE", review).Scan(&state); e != nil {
		return "", e
	}
	if state != "published" {
		return "", problem{410, "closed"}
	}
	var count int
	if e = tx.QueryRow(ctx, "SELECT count(*) FROM member.issuances WHERE review_id=$1 AND membership_id=$2", review, member).Scan(&count); e != nil {
		return "", e
	}
	o := fakeObject()
	b, _ := json.Marshal(o)
	if _, e = tx.Exec(ctx, "INSERT INTO member.vault_objects VALUES($1,$2,1,$3)", account, o.ID, b); e != nil {
		return "", e
	}
	if _, e = tx.Exec(ctx, "INSERT INTO member.issuances VALUES($1,$2,$3,'\\x01','\\x02',$4,$5)", review, member, protocol.ID(), b, count+1); e != nil {
		return "", e
	}
	return o.ID, tx.Commit(ctx)
}

func TestIntegrationPurgeRacesIssuanceAndClose(t *testing.T) {
	f := newPurgeFixture(t)
	review := f.review("published", nil)
	type issuer struct{ account, member string }
	issuers := []issuer{{f.u.id, f.member}}
	for range 3 {
		u := newUser(t, f.s, f.s.Handler())
		m := protocol.ID()
		f.exec("INSERT INTO member.memberships(id,org_id,account_id,role,state) VALUES($1,$2,$3,'reviewer','approved')", m, f.org, u.id)
		issuers = append(issuers, issuer{u.id, m})
	}
	var mu sync.Mutex
	issued := map[string]string{} // pending object id -> account
	var wg sync.WaitGroup
	errs := make(chan error, len(issuers))
	for _, is := range issuers {
		wg.Go(func() {
			for {
				id, e := f.issueOnce(is.account, is.member, review)
				if p, ok := errors.AsType[problem](e); ok && p.code == "closed" {
					return
				}
				if e != nil {
					errs <- e
					return
				}
				mu.Lock()
				issued[id] = is.account
				mu.Unlock()
			}
		})
	}
	stopPurging := make(chan struct{})
	var purging sync.WaitGroup
	purging.Go(func() {
		for {
			select {
			case <-stopPurging:
				return
			default:
				f.s.purgeClosedReviews(context.Background())
				time.Sleep(5 * time.Millisecond)
			}
		}
	})
	time.Sleep(300 * time.Millisecond)
	f.closeReview(review, "1")
	wg.Wait()
	time.Sleep(100 * time.Millisecond)
	close(stopPurging)
	purging.Wait()
	close(errs)
	for e := range errs {
		if pg, ok := errors.AsType[*pgconn.PgError](e); ok && pg.Code == "40P01" {
			t.Fatal("deadlock detected")
		}
		t.Fatalf("unexpected error: %v", e)
	}
	f.purge()
	if len(issued) == 0 {
		t.Fatal("no issuance committed before the close")
	}
	if n := f.issuanceCount(review); n != 0 {
		t.Fatalf("%d issuances remain", n)
	}
	for id, account := range issued {
		if f.vaultExists(account, id) {
			t.Fatal("pending object remains")
		}
	}
}
