// SPDX-License-Identifier: AGPL-3.0-only
package server

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"log"
	"os"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/jackc/pgx/v5/pgconn"
	"github.com/mandipnotroot/anonce-platform/internal/protocol"
)

func TestIntegrationScrubOutlivesBatchBudget(t *testing.T) {
	f := newPurgeFixture(t)
	id := f.review("closed", nil)
	f.anonReview(id, "published", 3)
	name := "scrub_budget_" + strings.ToLower(protocol.ID()[:12])
	name = strings.NewReplacer("-", "x").Replace(name)
	// A deliberately slow rewrite exceeds the injected batch deadline. Assert
	// the transaction-local limits too, without sleeping for the real 15 s limit.
	f.exec("CREATE FUNCTION member." + name + `() RETURNS trigger LANGUAGE plpgsql AS $$
 BEGIN
 IF NEW.id='` + id + `' THEN
  IF current_setting('statement_timeout')<>'30min' OR current_setting('lock_timeout')<>'5s' THEN
   RAISE EXCEPTION 'unexpected scrub limits';
  END IF;
  PERFORM pg_sleep(0.2);
 END IF;
 RETURN NEW;
 END $$`)
	defer f.exec("DROP FUNCTION member." + name + "() CASCADE")
	f.exec("CREATE TRIGGER " + name + " BEFORE UPDATE ON anon.reviews FOR EACH ROW EXECUTE FUNCTION member." + name + "()")
	start := time.Now()
	f.s.purgeClosedReviewsWithBudget(t.Context(), 100*time.Millisecond)
	if time.Since(start) < 200*time.Millisecond {
		t.Fatal("fixture did not exceed the batch budget")
	}
	if f.count("SELECT count(*) FROM member.reviews WHERE id=$1 AND purged AND issuer_private IS NULL", id) != 1 {
		t.Fatal("scrub did not commit beyond the batch deadline")
	}
	if len(distinct(f.xmins(id))) != 1 {
		t.Fatal("scrub was not atomic")
	}

	// Caller cancellation still bounds the independent scrub and rolls back
	// all its work; it does not mark the review purged.
	f.exec("UPDATE member.reviews SET purged=false WHERE id=$1", id)
	ctx, cancel := context.WithTimeout(t.Context(), 50*time.Millisecond)
	defer cancel()
	if e := f.s.scrubReview(ctx, id); e == nil {
		t.Fatal("scrub ignored caller cancellation")
	}
	if f.count("SELECT count(*) FROM member.reviews WHERE id=$1 AND purged", id) != 0 {
		t.Fatal("cancelled scrub committed")
	}
}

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

// anonReview inserts the anonymous mirror of a review with n submissions, each
// committed in its own transaction so every row has a distinct xmin.
func (f *purgeFixture) anonReview(id, state string, n int) {
	f.t.Helper()
	f.exec("INSERT INTO anon.reviews(id,issuer_key_id,issuer_public,descriptor,descriptor_hash,descriptor_signature,state) VALUES($1,'issuer','\\x00','\\x00','\\x00','\\x00',$2)", id, state)
	for range n {
		f.submission(id)
	}
}

func (f *purgeFixture) submission(review string) {
	f.t.Helper()
	f.exec("INSERT INTO anon.submissions(review_id,issuer_key_id,token_hash,submission_hash,prepared_message,signature,enc,ciphertext,receipt) VALUES($1,'issuer',$2,'\\x00','\\x00','\\x00',$3,$4,'{}')", review, protocol.Random(32), make([]byte, 32), make([]byte, 16))
}

func (f *purgeFixture) xmins(review string) (out []int64) {
	f.t.Helper()
	rows, e := f.s.member.Query(f.t.Context(), "SELECT xmin::text::bigint FROM anon.submissions WHERE review_id=$1", review)
	if e != nil {
		f.t.Fatal(e)
	}
	defer rows.Close()
	for rows.Next() {
		var x int64
		if e = rows.Scan(&x); e != nil {
			f.t.Fatal(e)
		}
		out = append(out, x)
	}
	if rows.Err() != nil {
		f.t.Fatal(rows.Err())
	}
	return out
}

func distinct(xs []int64) map[int64]bool {
	m := map[int64]bool{}
	for _, x := range xs {
		m[x] = true
	}
	return m
}

func TestIntegrationPurgeScrubsSubmissionsAndIssuerKey(t *testing.T) {
	f := newPurgeFixture(t)
	closed, open, other := f.review("closed", nil), f.review("published", nil), f.review("closed", nil)
	f.anonReview(closed, "published", 6)
	f.anonReview(open, "published", 3)
	f.anonReview(other, "closed", 3)
	f.issuances(closed, 2)
	before := f.xmins(closed)
	if len(distinct(before)) != 6 {
		t.Fatalf("fixture rows share xmin: %v", before)
	}
	otherBefore := distinct(f.xmins(other))
	openBefore := f.xmins(open)

	f.purge()
	after := distinct(f.xmins(closed))
	if len(after) != 1 {
		t.Fatalf("scrubbed rows do not share one xmin: %v", after)
	}
	for x := range after {
		if distinct(before)[x] {
			t.Fatal("scrub reused a pre-purge xmin")
		}
	}
	if f.count("SELECT count(*) FROM anon.submissions WHERE review_id=$1", closed) != 6 {
		t.Fatal("scrub changed the submission count")
	}
	if f.count("SELECT count(*) FROM member.reviews WHERE id=$1 AND purged AND issuer_private IS NULL", closed) != 1 {
		t.Fatal("review not marked purged with the issuer key cleared")
	}
	if f.count("SELECT count(*) FROM anon.reviews WHERE id=$1 AND state='closed'", closed) != 1 {
		t.Fatal("anonymous review not closed by scrub")
	}
	// Another closed review without issuances is scrubbed too; open reviews are untouched.
	if len(distinct(f.xmins(other))) != 1 || slicesEqualSets(distinct(f.xmins(other)), otherBefore) {
		t.Fatal("closed review without issuances was not scrubbed")
	}
	if got := f.xmins(open); !slicesEqualSets(distinct(got), distinct(openBefore)) {
		t.Fatal("open review submissions were rewritten")
	}
	if f.count("SELECT count(*) FROM member.reviews WHERE id=$1 AND (purged OR issuer_private IS NULL)", open) != 0 {
		t.Fatal("open review scrubbed")
	}
	if vacuumPending.Load() {
		t.Fatal("vacuum still pending after a successful pass")
	}

	// Repeated passes are idempotent.
	f.purge()
	f.purge()
	if again := distinct(f.xmins(closed)); len(again) != 1 || !slicesEqualSets(again, after) {
		t.Fatalf("repeat pass rewrote scrubbed rows: %v", again)
	}
}

func slicesEqualSets(a, b map[int64]bool) bool {
	if len(a) != len(b) {
		return false
	}
	for k := range a {
		if !b[k] {
			return false
		}
	}
	return true
}

func TestIntegrationPurgeScrubWaitsForIssuanceDeletion(t *testing.T) {
	f := newPurgeFixture(t)
	id := f.review("closed", nil)
	f.anonReview(id, "published", 3)
	// An issuance whose pending object is held by another transaction cannot be
	// deleted this pass, so the review must not be scrubbed yet.
	pending := f.issuances(id, 1)
	tx, e := f.s.member.Begin(t.Context())
	if e != nil {
		t.Fatal(e)
	}
	defer tx.Rollback(context.Background())
	if _, e = tx.Exec(t.Context(), "SELECT 1 FROM member.vault_objects WHERE account_id=$1 AND id=$2 FOR UPDATE", f.u.id, pending[0].ID); e != nil {
		t.Fatal(e)
	}
	f.purge()
	if f.count("SELECT count(*) FROM member.reviews WHERE id=$1 AND NOT purged AND issuer_private IS NOT NULL", id) != 1 {
		t.Fatal("scrubbed while an issuance remained")
	}
	if e = tx.Rollback(t.Context()); e != nil {
		t.Fatal(e)
	}
	f.purge()
	if f.count("SELECT count(*) FROM member.reviews WHERE id=$1 AND purged AND issuer_private IS NULL", id) != 1 || f.issuanceCount(id) != 0 {
		t.Fatal("retry did not purge and scrub")
	}
}

func TestIntegrationPurgeScrubRacesAcceptSubmission(t *testing.T) {
	f := newPurgeFixture(t)
	id := f.review("closed", nil)
	f.anonReview(id, "published", 2)
	var wg sync.WaitGroup
	var mu sync.Mutex
	accepted, closedErrs := 0, 0
	start := make(chan struct{})
	for range 24 {
		wg.Go(func() {
			<-start
			e := f.accept(context.Background(), id, 384)
			mu.Lock()
			defer mu.Unlock()
			var pe *pgconn.PgError
			switch {
			case e == nil:
				accepted++
			case errors.As(e, &pe) && pe.Code == "55000":
				closedErrs++
			default:
				t.Errorf("unexpected accept error: %v", e)
			}
		})
	}
	close(start)
	f.purge()
	wg.Wait()
	// Whatever won the race, no submission may escape the rewrite.
	f.purge()
	if x := distinct(f.xmins(id)); len(x) != 1 {
		t.Fatalf("rows with differing xmin after scrub (accepted=%d closed=%d): %v", accepted, closedErrs, x)
	}
	e := f.accept(t.Context(), id, 384)
	var pe *pgconn.PgError
	if !errors.As(e, &pe) || pe.Code != "55000" {
		t.Fatalf("late submission after scrub: %v", e)
	}
}

func TestIntegrationAnonymousRoleCannotReadSubmissionPayload(t *testing.T) {
	f := newPurgeFixture(t)
	id := f.review("published", nil)
	f.anonReview(id, "published", 1)
	for _, sql := range []string{
		"SELECT ciphertext FROM anon.submissions",
		"SELECT enc FROM anon.submissions",
		"SELECT prepared_message FROM anon.submissions",
		"SELECT signature FROM anon.submissions",
		"SELECT submission_hash FROM anon.submissions",
		"SELECT * FROM anon.submissions",
		"SELECT accepted_count FROM anon.reviews",
		"SELECT opens_at FROM anon.reviews",
	} {
		_, e := f.s.anonymous.Exec(t.Context(), sql)
		var pe *pgconn.PgError
		if !errors.As(e, &pe) || pe.Code != "42501" {
			t.Fatalf("%s: expected permission denied, got %v", sql, e)
		}
	}
	var n int
	if e := f.s.anonymous.QueryRow(t.Context(), "SELECT count(*) FROM anon.submissions WHERE review_id=$1 AND receipt IS NOT NULL", id).Scan(&n); e != nil || n != 1 {
		t.Fatalf("receipt lookup: %d %v", n, e)
	}
}

func TestIntegrationAcceptSubmissionRejectsInvalidWithStableCode(t *testing.T) {
	f := newPurgeFixture(t)
	id := f.review("published", nil)
	f.anonReview(id, "published", 0)
	e := f.accept(t.Context(), id, 1)
	var pe *pgconn.PgError
	if !errors.As(e, &pe) || pe.Code != "22023" {
		t.Fatalf("invalid submission code: %v", e)
	}
}

// accept calls anon.accept_submission as the anonymous role with a signature of the given size.
func (f *purgeFixture) accept(ctx context.Context, review string, signature int) error {
	_, e := f.s.anonymous.Exec(ctx, "SELECT anon.accept_submission($1,'issuer',$2,$3,$4,$5,$6,$7,'{}'::jsonb)", review, protocol.Random(32), protocol.Random(32), []byte{0}, make([]byte, signature), make([]byte, 32), make([]byte, 16))
	return e
}

// An issuance without a membership cannot arise through the triggers, but if one
// exists the purge deletes it directly instead of stalling on it.
func TestIntegrationPurgeDeletesIssuanceWithoutMembership(t *testing.T) {
	f := newPurgeFixture(t)
	id := f.review("closed", nil)
	f.exec("ALTER TABLE member.issuances DISABLE TRIGGER issuances_membership")
	defer f.exec("ALTER TABLE member.issuances ENABLE TRIGGER issuances_membership")
	f.exec("INSERT INTO member.issuances VALUES($1,$2,$3,'\\x01','\\x02','{}',1)", id, "orphan-"+protocol.ID(), protocol.ID())
	f.purge()
	if f.issuanceCount(id) != 0 {
		t.Fatal("orphan issuance survived the purge")
	}
	if f.count("SELECT count(*) FROM member.reviews WHERE id=$1 AND purged", id) != 1 {
		t.Fatal("review not scrubbed after orphan removal")
	}
}

func TestIntegrationPurgeScrubDetachesStorageOrderFromArrival(t *testing.T) {
	f := newPurgeFixture(t)
	id := f.review("closed", nil)
	f.exec("INSERT INTO anon.reviews(id,issuer_key_id,issuer_public,descriptor,descriptor_hash,descriptor_signature,state) VALUES($1,'issuer','\\x00','\\x00','\\x00','\\x00','published')", id)
	// Arrival order is the reverse of token_hash order. Ciphertext is incompressible
	// and large, so it is stored out of line.
	const n = 12
	for i := range n {
		token := make([]byte, 32)
		token[0] = byte(n - i)
		f.exec("INSERT INTO anon.submissions(review_id,issuer_key_id,token_hash,submission_hash,prepared_message,signature,enc,ciphertext,receipt) VALUES($1,'issuer',$2,'\\x00','\\x00','\\x00',$3,$4,'{}')", id, token, make([]byte, 32), protocol.Random(4096))
	}
	type row struct {
		token, chunk int64
		ctid         string
		xmin         int64
	}
	read := func() (rows []row) {
		t.Helper()
		r, e := f.s.member.Query(t.Context(), "SELECT get_byte(token_hash,0),pg_column_toast_chunk_id(ciphertext)::oid::bigint,ctid::text,xmin::text::bigint FROM anon.submissions WHERE review_id=$1 ORDER BY get_byte(token_hash,0)", id)
		if e != nil {
			t.Fatal(e)
		}
		defer r.Close()
		for r.Next() {
			var x row
			if e = r.Scan(&x.token, &x.chunk, &x.ctid, &x.xmin); e != nil {
				t.Fatal(e)
			}
			rows = append(rows, x)
		}
		if r.Err() != nil {
			t.Fatal(r.Err())
		}
		return rows
	}
	// ordered by token, so arrival order is descending in token.
	before := read()
	if len(before) != n {
		t.Fatalf("fixture rows: %d", len(before))
	}
	for i := 1; i < n; i++ {
		if before[i].chunk >= before[i-1].chunk {
			t.Fatalf("fixture toast ids do not follow arrival order: %+v", before)
		}
	}
	f.purge()
	after := read()
	if len(after) != n {
		t.Fatalf("scrub changed row count: %d", len(after))
	}
	oldIDs := map[int64]bool{}
	for _, r := range before {
		oldIDs[r.chunk] = true
	}
	ctidOrdered := func(a, b string) bool {
		var pa, ia, pb, ib int
		if _, e := fmt.Sscanf(a, "(%d,%d)", &pa, &ia); e != nil {
			t.Fatal(e)
		}
		if _, e := fmt.Sscanf(b, "(%d,%d)", &pb, &ib); e != nil {
			t.Fatal(e)
		}
		return pa < pb || (pa == pb && ia < ib)
	}
	for i, r := range after {
		if r.chunk == 0 || oldIDs[r.chunk] {
			t.Fatalf("row %d kept its toast value: %+v", i, r)
		}
		if i > 0 && r.chunk <= after[i-1].chunk {
			t.Fatalf("toast ids still follow arrival (descending token) order: %+v", after)
		}
		if i > 0 && !ctidOrdered(after[i-1].ctid, r.ctid) {
			t.Fatalf("physical order still follows arrival order: %+v", after)
		}
		if r.xmin != after[0].xmin {
			t.Fatalf("scrubbed rows differ in xmin: %+v", after)
		}
	}
}
