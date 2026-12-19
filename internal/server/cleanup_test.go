// SPDX-License-Identifier: AGPL-3.0-only
package server

import (
	"bytes"
	"context"
	"log"
	"os"
	"strings"
	"testing"
	"time"

	"github.com/mandipnotroot/anonce-platform/internal/protocol"
)

type cleanupFixture struct {
	t       *testing.T
	s       *Server
	account string
	prefix  string
}

// newCleanupFixture creates an account so session rows satisfy their foreign key.
// Every row the tests create carries a unique prefix; assertions never count other rows.
func newCleanupFixture(t *testing.T) *cleanupFixture {
	s := testServer(t)
	u := newUser(t, s, s.Handler())
	return &cleanupFixture{t: t, s: s, account: u.id, prefix: protocol.ID()}
}

func (f *cleanupFixture) exec(sql string, args ...any) {
	f.t.Helper()
	if _, e := f.s.member.Exec(f.t.Context(), sql, args...); e != nil {
		f.t.Fatal(e)
	}
}

// add inserts one row of each kind; expired rows are one second in the past.
func (f *cleanupFixture) add(name string, expired bool) {
	f.t.Helper()
	offset := time.Hour
	if expired {
		offset = -time.Second
	}
	at := time.Now().Add(offset)
	f.exec("INSERT INTO member.challenges(id,account_id,action,epoch,payload_hash,nonce,expires) VALUES($1,'a','test',1,''::bytea,''::bytea,$2)", f.prefix+name, at.Unix())
	f.exec("INSERT INTO member.sessions(id_hash,account_id,scope,epoch,csrf,expires_at) VALUES($1,$2,'full',1,'c',$3)", []byte(f.prefix+name), f.account, at)
	f.exec("INSERT INTO member.invites(id_hash,expires_at) VALUES($1,$2)", []byte(f.prefix+name), at)
}

// counts returns the number of challenges, sessions and invites for the fixture's rows.
func (f *cleanupFixture) counts() (c, s, i int) {
	f.t.Helper()
	e := f.s.member.QueryRow(f.t.Context(), `SELECT
 (SELECT count(*) FROM member.challenges WHERE starts_with(id,$1)),
 (SELECT count(*) FROM member.sessions WHERE substring(id_hash FROM 1 FOR octet_length(convert_to($1,'UTF8')))=convert_to($1,'UTF8')),
 (SELECT count(*) FROM member.invites WHERE substring(id_hash FROM 1 FOR octet_length(convert_to($1,'UTF8')))=convert_to($1,'UTF8'))`, f.prefix).Scan(&c, &s, &i)
	if e != nil {
		f.t.Fatal(e)
	}
	return
}

func (f *cleanupFixture) wantCounts(c, s, i int) {
	f.t.Helper()
	if gc, gs, gi := f.counts(); gc != c || gs != s || gi != i {
		f.t.Fatalf("challenges/sessions/invites = %d/%d/%d, want %d/%d/%d", gc, gs, gi, c, s, i)
	}
}

func TestIntegrationCleanupRemovesOnlyExpiredRows(t *testing.T) {
	f := newCleanupFixture(t)
	f.add("old", true)
	f.add("live", false)
	f.wantCounts(2, 2, 2)
	f.s.cleanup(t.Context(), cleanupSteps)
	f.wantCounts(1, 1, 1)
	var live int
	if e := f.s.member.QueryRow(t.Context(), "SELECT count(*) FROM member.challenges WHERE id=$1", f.prefix+"live").Scan(&live); e != nil || live != 1 {
		t.Fatalf("live challenge removed: %d %v", live, e)
	}
}

func TestIntegrationCleanupBatches(t *testing.T) {
	f := newCleanupFixture(t)
	const rows = 2*cleanupBatch + 500
	f.exec("INSERT INTO member.challenges(id,account_id,action,epoch,payload_hash,nonce,expires) SELECT $1||i,'a','test',1,''::bytea,''::bytea,1 FROM generate_series(1,$2::int) i", f.prefix, rows)
	f.exec("INSERT INTO member.invites(id_hash,expires_at) SELECT convert_to($1||i,'UTF8'),now()-interval '1 second' FROM generate_series(1,$2::int) i", f.prefix, rows)
	f.exec("INSERT INTO member.challenges(id,account_id,action,epoch,payload_hash,nonce,expires) VALUES($1,'a','test',1,''::bytea,''::bytea,$2)", f.prefix+"live", time.Now().Add(time.Hour).Unix())
	f.s.cleanup(t.Context(), cleanupSteps)
	f.wantCounts(1, 0, 0)
}

func TestIntegrationCleanupSkipsLockedRows(t *testing.T) {
	f := newCleanupFixture(t)
	f.add("locked", true)
	f.add("free", true)
	tx, e := f.s.member.Begin(t.Context())
	if e != nil {
		t.Fatal(e)
	}
	defer tx.Rollback(context.Background())
	for _, q := range []string{
		"SELECT 1 FROM member.challenges WHERE id=$1 FOR UPDATE",
		"SELECT 1 FROM member.sessions WHERE id_hash=convert_to($1,'UTF8') FOR UPDATE",
		"SELECT 1 FROM member.invites WHERE id_hash=convert_to($1,'UTF8') FOR UPDATE",
	} {
		if _, e := tx.Exec(t.Context(), q, f.prefix+"locked"); e != nil {
			t.Fatal(e)
		}
	}
	done := make(chan struct{})
	go func() {
		f.s.cleanup(t.Context(), cleanupSteps)
		close(done)
	}()
	select {
	case <-done:
	case <-time.After(10 * time.Second):
		t.Fatal("cleanup blocked on a locked row")
	}
	f.wantCounts(1, 1, 1)
	if e := tx.Commit(t.Context()); e != nil {
		t.Fatal(e)
	}
	f.s.cleanup(t.Context(), cleanupSteps)
	f.wantCounts(0, 0, 0)
}

func TestIntegrationStartCleanup(t *testing.T) {
	f := newCleanupFixture(t)
	f.add("startup", true)
	stop := f.s.startCleanup(t.Context(), 20*time.Millisecond)
	defer stop()
	waitFor := func(c, s, i int) {
		t.Helper()
		deadline := time.Now().Add(10 * time.Second)
		for time.Now().Before(deadline) {
			if gc, gs, gi := f.counts(); gc == c && gs == s && gi == i {
				return
			}
			time.Sleep(10 * time.Millisecond)
		}
		f.wantCounts(c, s, i)
	}
	// No requests are made: the worker alone removes the row, at startup or on a later tick.
	waitFor(0, 0, 0)
	f.add("ticked", true)
	waitFor(0, 0, 0)
	stop()
	stop()
	// After stop returns, no further pass runs.
	f.add("after", true)
	time.Sleep(200 * time.Millisecond)
	f.wantCounts(1, 1, 1)
}

func TestIntegrationStartCleanupStopWithoutCancel(t *testing.T) {
	s := testServer(t)
	stop := s.StartCleanup(context.Background())
	done := make(chan struct{})
	go func() {
		stop()
		close(done)
	}()
	select {
	case <-done:
	case <-time.After(10 * time.Second):
		t.Fatal("stop did not return")
	}
}

func TestIntegrationCleanupFailureIsIsolatedAndGeneric(t *testing.T) {
	f := newCleanupFixture(t)
	f.add("old", true)
	var out bytes.Buffer
	log.SetOutput(&out)
	t.Cleanup(func() { log.SetOutput(os.Stderr) })
	steps := append([]cleanupStep{{"broken", "DELETE FROM member.no_such_table WHERE secret=$1"}}, cleanupSteps...)
	f.s.cleanup(t.Context(), steps)
	log.SetOutput(os.Stderr)
	f.wantCounts(0, 0, 0)
	if got := out.String(); !strings.Contains(got, "cleanup step failed: broken") || strings.Contains(got, "no_such_table") || strings.Contains(got, "secret") {
		t.Fatalf("unexpected log output %q", got)
	}
	// A cancelled pass logs nothing, changes nothing and leaves the server serving.
	f.add("cancelled", true)
	out.Reset()
	log.SetOutput(&out)
	ctx, cancel := context.WithCancel(t.Context())
	cancel()
	f.s.cleanup(ctx, cleanupSteps)
	log.SetOutput(os.Stderr)
	if out.Len() != 0 {
		t.Fatalf("cancellation logged %q", out.String())
	}
	f.wantCounts(1, 1, 1)
	body := map[string]string{"account_id": protocol.ID(), "action": "register", "payload_hash": protocol.B64(protocol.Hash([]byte("x")))}
	result(t, request(f.s.Handler(), "POST", "/api/member/challenges", body, nil), 200)
}

func TestIntegrationCleanupDeletesOldOperationsOnly(t *testing.T) {
	f := newCleanupFixture(t)
	for _, tc := range []struct {
		name string
		age  string
	}{{"old", "31 days"}, {"boundary", "30 days"}, {"edge", "29 days"}, {"new", "0 seconds"}} {
		f.exec("INSERT INTO member.operations(account_id,request_id,payload_hash,result,created_at) VALUES($1,$2,'\\x00','{}',now()-$3::interval)", f.account, f.prefix+tc.name, tc.age)
	}
	f.s.cleanup(t.Context(), cleanupSteps)
	for name, want := range map[string]int{"old": 0, "boundary": 1, "edge": 1, "new": 1} {
		var n int
		if e := f.s.member.QueryRow(t.Context(), "SELECT count(*) FROM member.operations WHERE account_id=$1 AND request_id=$2", f.account, f.prefix+name).Scan(&n); e != nil || n != want {
			t.Fatalf("%s: count %d, want %d (%v)", name, n, want, e)
		}
	}
}
