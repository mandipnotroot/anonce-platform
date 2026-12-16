// SPDX-License-Identifier: AGPL-3.0-only
package server

import (
	"net/url"
	"testing"
	"time"

	"github.com/mandipnotroot/anonce-platform/internal/protocol"
)

func TestIntegrationMemberPagination(t *testing.T) {
	s := testServer(t)
	h := s.Handler()
	u := newUser(t, s, h)
	org := result(t, request(h, "POST", "/api/member/orgs", signed(t, s, h, u, "org-create", map[string]string{"request_id": protocol.ID(), "name": "Member pagination"}, false), u), 201)["id"].(string)
	prefix := protocol.ID()[:18]
	// Storage fixtures only: no test HTTP signatures depend on these identities.
	add := func(from, to int) {
		t.Helper()
		_, err := s.member.Exec(t.Context(), `INSERT INTO member.accounts(id,email,password_public,recovery_public,membership_public,encryption_public,encryption_key_signature,password_kdf,recovery_salt,vault)
 SELECT $1||lpad(i::text,3,'0')||'A',lower($1||i)||'@page.test',password_public,recovery_public,membership_public,encryption_public,encryption_key_signature,password_kdf,recovery_salt,vault FROM member.accounts CROSS JOIN generate_series($3::int,$4::int) i WHERE id=$2`, prefix, u.id, from, to)
		if err != nil {
			t.Fatal(err)
		}
		_, err = s.member.Exec(t.Context(), `INSERT INTO member.memberships(id,org_id,account_id,role,state,certificate) SELECT $1||lpad(i::text,3,'0')||'A',$2,$1||lpad(i::text,3,'0')||'A','respondent','approved',certificate FROM member.memberships CROSS JOIN generate_series($4::int,$5::int) i WHERE account_id=$3 AND org_id=$2`, prefix, org, u.id, from, to)
		if err != nil {
			t.Fatal(err)
		}
	}
	path := "/api/member/orgs/" + org + "/members"
	add(1, 99) // plus the owner: exactly 100 members
	page := result(t, request(h, "GET", path, nil, u), 200)
	if len(page["items"].([]any)) != 100 || page["next"] != nil {
		t.Fatalf("100 members: got %d items, next %v", len(page["items"].([]any)), page["next"])
	}
	add(100, 100) // 101 members
	first := result(t, request(h, "GET", path, nil, u), 200)
	items := first["items"].([]any)
	if len(items) != 100 || first["next"] != items[99].(map[string]any)["id"] {
		t.Fatalf("101 members: got %d items, next %v", len(items), first["next"])
	}
	second := result(t, request(h, "GET", path+"?after="+url.QueryEscape(first["next"].(string)), nil, u), 200)
	rest := second["items"].([]any)
	if len(rest) != 1 || second["next"] != nil {
		t.Fatalf("second page: got %d items, next %v", len(rest), second["next"])
	}
	seen := map[string]bool{}
	for _, v := range append(items, rest...) {
		seen[v.(map[string]any)["id"].(string)] = true
	}
	if len(seen) != 101 {
		t.Fatalf("pages overlap or lose members: %d unique", len(seen))
	}
	// Cursor handling mirrors listReviews: the last ID yields an empty final page.
	last := rest[0].(map[string]any)["id"].(string)
	end := result(t, request(h, "GET", path+"?after="+url.QueryEscape(last), nil, u), 200)
	if len(end["items"].([]any)) != 0 || end["next"] != nil {
		t.Fatalf("cursor past end: %v", end)
	}
	// Authorization is unchanged: a non-owner cannot page.
	outsider := newUser(t, s, h)
	result(t, request(h, "GET", path, nil, outsider), 403)
}

func TestIntegrationChallengePruning(t *testing.T) {
	s := testServer(t)
	h := s.Handler()
	now := time.Now()
	prefix := protocol.ID()[:16]
	ids := map[string]int64{
		prefix + "old": now.Add(-2 * challengePruneGrace).Unix(),
		prefix + "new": now.Add(-time.Minute).Unix(),
		prefix + "fut": now.Add(time.Minute).Unix(),
	}
	for id, expires := range ids {
		if _, err := s.member.Exec(t.Context(), "INSERT INTO member.challenges(id,account_id,action,epoch,payload_hash,nonce,expires) VALUES($1,'a','test',1,''::bytea,''::bytea,$2)", id, expires); err != nil {
			t.Fatal(err)
		}
	}
	s.challengePruned.Store(0)
	body := map[string]string{"account_id": protocol.ID(), "action": "register", "payload_hash": protocol.B64(protocol.Hash([]byte("x")))}
	result(t, request(h, "POST", "/api/member/challenges", body, nil), 200)
	exists := func(id string) bool {
		var n int
		if err := s.member.QueryRow(t.Context(), "SELECT count(*) FROM member.challenges WHERE id=$1", id).Scan(&n); err != nil {
			t.Fatal(err)
		}
		return n == 1
	}
	if exists(prefix+"old") || !exists(prefix+"new") || !exists(prefix+"fut") {
		t.Fatal("expected only long-expired challenge to be pruned")
	}
	// Throttled: an immediate second request does not scan again.
	if _, err := s.member.Exec(t.Context(), "INSERT INTO member.challenges(id,account_id,action,epoch,payload_hash,nonce,expires) VALUES($1,'a','test',1,''::bytea,''::bytea,1)", prefix+"two"); err != nil {
		t.Fatal(err)
	}
	result(t, request(h, "POST", "/api/member/challenges", body, nil), 200)
	if !exists(prefix + "two") {
		t.Fatal("pruning was not throttled")
	}
}
