// SPDX-License-Identifier: AGPL-3.0-only
package server

import (
	"bytes"
	"context"
	"crypto/ed25519"
	"crypto/rand"
	"crypto/rsa"
	"crypto/x509"
	"encoding/json"
	"fmt"
	"github.com/cloudflare/circl/blindsign/blindrsa"
	"github.com/mandipnotroot/anonce-platform/internal/protocol"
	"maps"
	"net/http"
	"net/http/httptest"
	"slices"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"
)

func TestIntegrationQuotaPerMemberTwoAndCloseRace(t *testing.T) {
	s := testServer(t)
	h := s.Handler()
	u := newUser(t, s, h)
	other := newUser(t, s, h)
	ctx := t.Context()
	orgEnv := signed(t, s, h, u, "org-create", map[string]string{"request_id": protocol.ID(), "name": "Quota"}, false)
	org := result(t, request(h, "POST", "/api/member/orgs", orgEnv, u), 201)["id"].(string)
	env := signed(t, s, h, u, "review-create", fakeReviewCreate(2), false)
	v := result(t, request(h, "POST", "/api/member/orgs/"+org+"/reviews", env, u), 201)
	id := v["id"].(string)
	path := "/api/member/reviews/" + id
	// Seed immutable public material directly; descriptor publication is exercised
	// by WholeFlow. This fixture isolates quota/close ordering with two accounts.
	creatorCert := result(t, request(h, "GET", "/api/member/orgs/"+org+"/certificate", nil, u), 200)
	desc, err := json.Marshal(descriptor{V: 3, Deployment: protocol.B64(s.deployment), Review: id, Org: org, Membership: creatorCert["membership_id"].(string), Certificate: creatorCert["certificate"].(string), Content: mustReviewContent(t, v), Recipient: protocol.B64(protocol.Random(32)), Issuer: v["issuer_key_id"].(string), Public: v["issuer_public_key"].(string)})
	if err != nil {
		t.Fatal(err)
	}
	if _, e := s.member.Exec(ctx, "UPDATE member.reviews SET state='published',descriptor=$2 WHERE id=$1", id, desc); e != nil {
		t.Fatal(e)
	}
	if _, e := s.member.Exec(ctx, "INSERT INTO anon.reviews(id,issuer_key_id,issuer_public,descriptor,descriptor_hash,descriptor_signature,state) VALUES($1,$2,$3,$4,$5,$6,'published')", id, v["issuer_key_id"], mustDecode(v["issuer_public_key"].(string)), desc, protocol.Hash(desc), protocol.Random(64)); e != nil {
		t.Fatal(e)
	}
	member := protocol.ID()
	cert, e := s.cert(org, member, other.member.Public().(ed25519.PublicKey))
	if e != nil {
		t.Fatal(e)
	}
	if _, e = s.member.Exec(ctx, "INSERT INTO member.memberships VALUES($1,$2,$3,'respondent','approved',$4)", member, org, other.id, cert); e != nil {
		t.Fatal(e)
	}
	for _, actor := range []*testUser{u, other} {
		get := result(t, request(h, "GET", path, nil, actor), 200)
		list := result(t, request(h, "GET", "/api/member/orgs/"+org+"/reviews", nil, actor), 200)
		items := list["items"].([]any)
		if len(items) != 1 {
			t.Fatalf("review list length %d", len(items))
		}
		for _, view := range []map[string]any{get, items[0].(map[string]any)} {
			want := []string{"id", "org_id", "is_creator", "encrypted_content", "content_key_envelope", "state", "issuer_public_key", "issuer_key_id", "opens_at", "closes_at"}
			if actor == u {
				want = append(want, "revision", "max_responses", "issued_count", "accepted_count")
			}
			slices.Sort(want)
			if got := slices.Sorted(maps.Keys(view)); !slices.Equal(got, want) || view["is_creator"] != (actor == u) {
				t.Fatalf("unexpected member review view: %v", view)
			}
		}
	}
	pub, e := x509.ParsePKIXPublicKey(mustDecode(v["issuer_public_key"].(string)))
	if e != nil {
		t.Fatal(e)
	}
	client, e := blindrsa.NewClient(blindrsa.SHA384PSSRandomized, pub.(*rsa.PublicKey))
	if e != nil {
		t.Fatal(e)
	}
	prepared, e := client.Prepare(rand.Reader, []byte("quota-test"))
	if e != nil {
		t.Fatal(e)
	}
	blinded, _, e := client.Blind(rand.Reader, prepared)
	if e != nil {
		t.Fatal(e)
	}
	// Operational windows remain enforced without publishing them in descriptors.
	for _, window := range []struct{ opens, closes *int64 }{
		{opens: new(time.Now().Unix() + 3600)},
		{closes: new(time.Now().Unix() - 3600)},
	} {
		if _, e := s.member.Exec(ctx, "UPDATE member.reviews SET opens_at=$2,closes_at=$3 WHERE id=$1", id, window.opens, window.closes); e != nil {
			t.Fatal(e)
		}
		p := map[string]any{"request_id": protocol.ID(), "issuer_key_id": v["issuer_key_id"], "blinded_message": protocol.B64(blinded), "pending_state": vaultWrite{"0", fakePendingObject()}}
		result(t, request(h, "POST", path+"/issuances", signed(t, s, h, other, "issue", p, false), other), 410)
	}
	if _, e := s.member.Exec(ctx, "UPDATE member.reviews SET opens_at=NULL,closes_at=NULL WHERE id=$1", id); e != nil {
		t.Fatal(e)
	}
	type job struct {
		u   *testUser
		env envelope
	}
	type pendingRef struct{ account, id string }
	var pending []pendingRef
	jobs := []job{}
	for _, actor := range []*testUser{u, other} {
		for range 3 {
			w := vaultWrite{"0", fakePendingObject()}
			pending = append(pending, pendingRef{actor.id, w.Object.ID})
			p := map[string]any{"request_id": protocol.ID(), "issuer_key_id": v["issuer_key_id"], "blinded_message": protocol.B64(blinded), "pending_state": w}
			jobs = append(jobs, job{actor, signed(t, s, h, actor, "issue", p, false)})
		}
	}
	responses := make([]*httptest.ResponseRecorder, len(jobs))
	var wg sync.WaitGroup
	for i, j := range jobs {
		wg.Go(func() { responses[i] = request(h, "POST", path+"/issuances", j.env, j.u) })
	}
	wg.Wait()
	success := map[string]int{}
	for i, w := range responses {
		if w.Code == 200 {
			success[jobs[i].u.id]++
		} else if w.Code != 409 {
			t.Fatalf("quota %d %s", w.Code, w.Body.String())
		}
	}
	if success[u.id] != 2 || success[other.id] != 2 {
		t.Fatalf("quotas %v", success)
	}
	v = result(t, request(h, "GET", path, nil, u), 200)
	if v["issued_count"] != "4" || v["accepted_count"] != "0" {
		t.Fatalf("counters %v", v)
	}
	// Give one actor a spare slot solely for close-vs-issuance concurrency.
	if _, e = s.member.Exec(ctx, "UPDATE member.reviews SET max_responses=3 WHERE id=$1", id); e != nil {
		t.Fatal(e)
	}
	racing := vaultWrite{"0", fakePendingObject()}
	pending = append(pending, pendingRef{u.id, racing.Object.ID})
	issueEnv := signed(t, s, h, u, "issue", map[string]any{"request_id": protocol.ID(), "issuer_key_id": v["issuer_key_id"], "blinded_message": protocol.B64(blinded), "pending_state": racing}, false)
	closeEnv := signed(t, s, h, u, "review-close", revisionRequest{protocol.ID(), "1"}, false)
	var issueResponse, closeResponse *httptest.ResponseRecorder
	wg.Go(func() { issueResponse = request(h, "POST", path+"/issuances", issueEnv, u) })
	wg.Go(func() { closeResponse = request(h, "POST", path+"/close", closeEnv, u) })
	// Purge passes race the issuance and the close; they only touch the review once it is closed.
	for range 3 {
		wg.Go(func() {
			for range 5 {
				s.purgeClosedReviews(context.Background())
			}
		})
	}
	wg.Wait()
	result(t, closeResponse, 200)
	if issueResponse.Code != 200 && issueResponse.Code != 410 {
		t.Fatalf("close/issue %d %s", issueResponse.Code, issueResponse.Body.String())
	}
	s.purgeClosedReviews(ctx)
	var remaining int
	if e := s.member.QueryRow(ctx, "SELECT count(*) FROM member.issuances WHERE review_id=$1", id).Scan(&remaining); e != nil || remaining != 0 {
		t.Fatalf("issuances remain after purge: %d %v", remaining, e)
	}
	for _, ref := range pending {
		if e := s.member.QueryRow(ctx, "SELECT count(*) FROM member.vault_objects WHERE account_id=$1 AND id=$2", ref.account, ref.id).Scan(&remaining); e != nil || remaining != 0 {
			t.Fatalf("pending object remains after purge: %d %v", remaining, e)
		}
	}
	wantIssued := "4"
	if issueResponse.Code == 200 {
		wantIssued = "5"
	}
	if got := result(t, request(h, "GET", path, nil, u), 200); got["issued_count"] != wantIssued {
		t.Fatalf("issued_count %v, want %s", got["issued_count"], wantIssued)
	}
	if e := s.member.QueryRow(ctx, "SELECT count(*) FROM member.vault_objects WHERE account_id=$1 AND id=$2", u.id, id).Scan(&remaining); e != nil || remaining != 1 {
		t.Fatalf("review object lost: %d %v", remaining, e)
	}
}

// laneBOrg creates an organization and a draft review for u and returns the ids.
func laneBReview(t *testing.T, s *Server, h http.Handler, u *testUser) (org string, review map[string]any) {
	t.Helper()
	org = result(t, request(h, "POST", "/api/member/orgs", signed(t, s, h, u, "org-create", map[string]string{"request_id": protocol.ID(), "name": "Lane B"}, false), u), 201)["id"].(string)
	review = result(t, request(h, "POST", "/api/member/orgs/"+org+"/reviews", signed(t, s, h, u, "review-create", fakeReviewCreate(2), false), u), 201)
	return org, review
}

func TestEqualConstantTime(t *testing.T) {
	for _, tc := range []struct {
		a, b []byte
		want bool
	}{{[]byte{1, 2}, []byte{1, 2}, true}, {[]byte{1, 2}, []byte{1, 3}, false}, {[]byte{1}, []byte{1, 2}, false}, {nil, []byte{}, true}} {
		if equal(tc.a, tc.b) != tc.want {
			t.Errorf("equal(%v,%v)", tc.a, tc.b)
		}
	}
}

func TestIntegrationIssuanceLeavesIdentityRowsUnlocked(t *testing.T) {
	s := testServer(t)
	h := s.Handler()
	u := newUser(t, s, h)
	ctx := t.Context()
	org, v := laneBReview(t, s, h, u)
	id := v["id"].(string)
	if _, e := s.member.Exec(ctx, "UPDATE member.reviews SET state='published' WHERE id=$1", id); e != nil {
		t.Fatal(e)
	}
	pub, e := x509.ParsePKIXPublicKey(mustDecode(v["issuer_public_key"].(string)))
	if e != nil {
		t.Fatal(e)
	}
	client, e := blindrsa.NewClient(blindrsa.SHA384PSSRandomized, pub.(*rsa.PublicKey))
	if e != nil {
		t.Fatal(e)
	}
	prepared, e := client.Prepare(rand.Reader, []byte("xmin"))
	if e != nil {
		t.Fatal(e)
	}
	blinded, _, e := client.Blind(rand.Reader, prepared)
	if e != nil {
		t.Fatal(e)
	}
	p := map[string]any{"request_id": protocol.ID(), "issuer_key_id": v["issuer_key_id"], "blinded_message": protocol.B64(blinded), "pending_state": vaultWrite{"0", fakePendingObject()}}
	env := signed(t, s, h, u, "issue", p, false)
	result(t, request(h, "POST", "/api/member/reviews/"+id+"/issuances", env, u), 200)
	var issuance, accountLock, membershipLock int64
	if e = s.member.QueryRow(ctx, "SELECT xmin::text::bigint FROM member.issuances WHERE review_id=$1", id).Scan(&issuance); e != nil {
		t.Fatal(e)
	}
	if e = s.member.QueryRow(ctx, "SELECT xmax::text::bigint FROM member.accounts WHERE id=$1", u.id).Scan(&accountLock); e != nil {
		t.Fatal(e)
	}
	if e = s.member.QueryRow(ctx, "SELECT xmax::text::bigint FROM member.memberships WHERE org_id=$1 AND account_id=$2", org, u.id).Scan(&membershipLock); e != nil {
		t.Fatal(e)
	}
	if accountLock == issuance || membershipLock == issuance {
		t.Fatalf("issuance transaction %d stamped identity rows: account xmax %d, membership xmax %d", issuance, accountLock, membershipLock)
	}
	// A purged review (NULL issuer key) can no longer issue.
	if _, e = s.member.Exec(ctx, "UPDATE member.reviews SET issuer_private=NULL WHERE id=$1", id); e != nil {
		t.Fatal(e)
	}
	p["request_id"] = protocol.ID()
	p["pending_state"] = vaultWrite{"0", fakePendingObject()}
	result(t, request(h, "POST", "/api/member/reviews/"+id+"/issuances", signed(t, s, h, u, "issue", p, false), u), 410)
}

func TestIntegrationOperationCacheHoldsNoClientCiphertext(t *testing.T) {
	s := testServer(t)
	h := s.Handler()
	u := newUser(t, s, h)
	ctx := t.Context()
	org := result(t, request(h, "POST", "/api/member/orgs", signed(t, s, h, u, "org-create", map[string]string{"request_id": protocol.ID(), "name": "Cache"}, false), u), 201)["id"].(string)
	path := "/api/member/orgs/" + org + "/reviews"
	create := fakeReviewCreate(1)
	createEnv := signed(t, s, h, u, "review-create", create, false)
	created := result(t, request(h, "POST", path, createEnv, u), 201)
	replayed := replayCached(t, s, h, u, "review-create", create, false, "POST", path, createEnv, 200)
	if mustReviewContent(t, replayed) != mustReviewContent(t, created) || replayed["id"] != created["id"] {
		t.Fatalf("create replay differs: %v vs %v", replayed, created)
	}
	update := map[string]any{"request_id": protocol.ID(), "expected_revision": "1", "encrypted_content": fakeContent(), "max_responses": 1, "opens_at": nil, "closes_at": nil}
	rpath := "/api/member/reviews/" + created["id"].(string)
	updated := result(t, request(h, "PUT", rpath, signed(t, s, h, u, "review-update", update, false), u), 200)
	again := result(t, request(h, "PUT", rpath, signed(t, s, h, u, "review-update", update, false), u), 200)
	if mustReviewContent(t, again) != mustReviewContent(t, updated) || again["revision"] != "2" {
		t.Fatalf("update replay differs: %v vs %v", again, updated)
	}
	var withContent int
	if e := s.member.QueryRow(ctx, "SELECT count(*) FROM member.operations WHERE account_id=$1 AND result ? 'encrypted_content'", u.id).Scan(&withContent); e != nil || withContent != 0 {
		t.Fatalf("operation cache keeps review content: %d %v", withContent, e)
	}
	// Invites: the token is derived, never stored, and identical on replay.
	invite := map[string]string{"request_id": protocol.ID(), "role": "respondent", "expires_at": format(time.Now().Add(time.Hour).Unix())}
	ipath := "/api/member/orgs/" + org + "/invites"
	first := result(t, request(h, "POST", ipath, signed(t, s, h, u, "invite-create", invite, false), u), 201)
	second := result(t, request(h, "POST", ipath, signed(t, s, h, u, "invite-create", invite, false), u), 200)
	if first["token"] == nil || first["token"] != second["token"] || first["expires_at"] != second["expires_at"] {
		t.Fatalf("invite replay differs: %v vs %v", first, second)
	}
	other := map[string]string{"request_id": protocol.ID(), "role": "respondent", "expires_at": invite["expires_at"]}
	if third := result(t, request(h, "POST", ipath, signed(t, s, h, u, "invite-create", other, false), u), 201); third["token"] == first["token"] {
		t.Fatal("distinct invite requests share a token")
	}
	var stored int
	if e := s.member.QueryRow(ctx, "SELECT count(*) FROM member.operations WHERE account_id=$1 AND result::text LIKE '%'||$2||'%'", u.id, first["token"]).Scan(&stored); e != nil || stored != 0 {
		t.Fatalf("operation cache keeps the invite token: %d %v", stored, e)
	}
	var hashed int
	if e := s.member.QueryRow(ctx, "SELECT count(*) FROM member.invites WHERE id_hash=$1", protocol.Hash(mustDecode(first["token"].(string)))).Scan(&hashed); e != nil || hashed != 1 {
		t.Fatalf("invite hash row: %d %v", hashed, e)
	}
}

func TestIntegrationOrganizationQuotas(t *testing.T) {
	s := testServer(t)
	h := s.Handler()
	u := newUser(t, s, h)
	ctx := t.Context()
	org, v := laneBReview(t, s, h, u)
	reviews := "/api/member/orgs/" + org + "/reviews"
	reject := func(w *httptest.ResponseRecorder, code string) {
		t.Helper()
		got := result(t, w, 409)["error"].(map[string]any)["code"]
		if got != code {
			t.Fatalf("code %v want %s", got, code)
		}
	}
	var membership string
	if e := s.member.QueryRow(ctx, "SELECT id FROM member.memberships WHERE org_id=$1 AND account_id=$2", org, u.id).Scan(&membership); e != nil {
		t.Fatal(e)
	}
	seed := func(n int, state string) {
		t.Helper()
		if _, e := s.member.Exec(ctx, "INSERT INTO member.reviews(id,org_id,account_id,membership_id,encrypted_content,issuer_public,issuer_key_id,state,max_responses) SELECT 'seed-'||$5||'-'||g,$1,$2,$3,'{}','\\x00','k',$4,1 FROM generate_series(1,$6) g", org, u.id, membership, state, protocol.ID(), n); e != nil {
			t.Fatal(e)
		}
	}
	// One draft exists; 49 more reach the per-creator draft limit.
	seed(orgDraftLimit-1, "draft")
	reject(request(h, "POST", reviews, signed(t, s, h, u, "review-create", fakeReviewCreate(1), false), u), "org_draft_limit")
	// Closed reviews do not count as drafts; the organization limit applies to all states.
	seed(orgReviewLimit-orgDraftLimit, "closed")
	reject(request(h, "POST", reviews, signed(t, s, h, u, "review-create", fakeReviewCreate(1), false), u), "org_review_limit")
	if _, e := s.member.Exec(ctx, "DELETE FROM member.reviews WHERE id LIKE 'seed-%'"); e != nil {
		t.Fatal(e)
	}
	_ = v
	// Unexpired invites.
	if _, e := s.member.Exec(ctx, "INSERT INTO member.invites(id_hash,org_id,expires_at,role) SELECT sha256(($3||g)::bytea),$1,now()+interval '1 hour','respondent' FROM generate_series(1,$2) g", org, orgInviteLimit, protocol.ID()); e != nil {
		t.Fatal(e)
	}
	invite := map[string]string{"request_id": protocol.ID(), "role": "respondent", "expires_at": format(time.Now().Add(time.Hour).Unix())}
	reject(request(h, "POST", "/api/member/orgs/"+org+"/invites", signed(t, s, h, u, "invite-create", invite, false), u), "org_invite_limit")
	// Organizations owned per account: one exists; seed the rest.
	prefix := "quota-" + protocol.ID() + "-"
	if _, e := s.member.Exec(ctx, "INSERT INTO member.orgs(id,name) SELECT $1||g,'q' FROM generate_series(1,$2) g", prefix, accountOrgLimit-1); e != nil {
		t.Fatal(e)
	}
	if _, e := s.member.Exec(ctx, "INSERT INTO member.memberships(id,org_id,account_id,role,state,certificate) SELECT 'm'||id,id,$1,'owner','approved',NULL FROM member.orgs WHERE starts_with(id,$2)", u.id, prefix); e != nil {
		t.Fatal(e)
	}
	reject(request(h, "POST", "/api/member/orgs", signed(t, s, h, u, "org-create", map[string]string{"request_id": protocol.ID(), "name": "One too many"}, false), u), "account_org_limit")
}

func TestIntegrationRenewRequiresApprovedMembership(t *testing.T) {
	s := testServer(t)
	h := s.Handler()
	owner, member := newUser(t, s, h), newUser(t, s, h)
	org := result(t, request(h, "POST", "/api/member/orgs", signed(t, s, h, owner, "org-create", map[string]string{"request_id": protocol.ID(), "name": "Renew"}, false), owner), 201)["id"].(string)
	added := result(t, request(h, "POST", "/api/member/orgs/"+org+"/members", signed(t, s, h, owner, "member-add", map[string]string{"request_id": protocol.ID(), "email": "user-" + strings.ToLower(member.id) + "@example.test", "role": "respondent"}, false), owner), 201)
	renew := "/api/member/orgs/" + org + "/certificate/renew"
	result(t, request(h, "POST", renew, signed(t, s, h, member, "certificate-renew", map[string]string{"request_id": protocol.ID()}, false), member), 200)
	result(t, request(h, "POST", "/api/member/orgs/"+org+"/members/"+added["id"].(string)+"/revoke", signed(t, s, h, owner, "member-revoke", map[string]string{"request_id": protocol.ID()}, false), owner), 200)
	w := request(h, "POST", renew, signed(t, s, h, member, "certificate-renew", map[string]string{"request_id": protocol.ID()}, false), member)
	if w.Code != 403 {
		t.Fatalf("revoked member renewed: %d %s", w.Code, w.Body.String())
	}
}

func TestIntegrationSubmissionPagesAreByteBounded(t *testing.T) {
	s := testServer(t)
	h := s.Handler()
	u := newUser(t, s, h)
	ctx := t.Context()
	_, v := laneBReview(t, s, h, u)
	id := v["id"].(string)
	if _, e := s.member.Exec(ctx, "INSERT INTO anon.reviews(id,issuer_key_id,issuer_public,descriptor,descriptor_hash,descriptor_signature,state) VALUES($1,$2,$3,'\\x01',$4,$5,'published')", id, v["issuer_key_id"], mustDecode(v["issuer_public_key"].(string)), protocol.Hash([]byte("d")), protocol.Random(64)); e != nil {
		t.Fatal(e)
	}
	const rows = 10
	for i := range rows {
		receipt := map[string]string{"receipt_id": fmt.Sprintf("r%02d", i)}
		if _, e := s.member.Exec(ctx, "INSERT INTO anon.submissions(review_id,issuer_key_id,token_hash,submission_hash,prepared_message,signature,enc,ciphertext,receipt) VALUES($1,$2,$3,$3,$4,$5,$6,$7,$8)", id, v["issuer_key_id"], protocol.Random(32), []byte("prepared"), []byte("signature"), protocol.Random(32), make([]byte, protocol.MaxResponseBytes), receipt); e != nil {
			t.Fatal(e)
		}
	}
	path := "/api/member/reviews/" + id + "/submissions"
	seen := 0
	var after any
	var pages []int
	for range rows {
		q := path
		if after != nil {
			q += "?after=" + after.(string)
		}
		page := result(t, request(h, "GET", q, nil, u), 200)
		items := page["items"].([]any)
		if len(items) == 0 || len(items) > 50 {
			t.Fatalf("page size %d", len(items))
		}
		first := items[0].(map[string]any)
		if first["prepared_message"] != protocol.B64([]byte("prepared")) || first["signature"] != protocol.B64([]byte("signature")) {
			t.Fatalf("item lacks prepared message or signature: %v", first["id"])
		}
		pages = append(pages, len(items))
		seen += len(items)
		if page["next"] == nil {
			break
		}
		if last := items[len(items)-1].(map[string]any)["id"]; page["next"] != last {
			t.Fatalf("next %v is not the last item %v", page["next"], last)
		}
		after = page["next"]
	}
	if want := submissionPageBytes / protocol.MaxResponseBytes; pages[0] != want || seen != rows {
		t.Fatalf("pages %v seen %d, want first page of %d rows and %d total", pages, seen, want, rows)
	}
}

func TestIntegrationReviewCreateKeygenOnlyAfterChecks(t *testing.T) {
	s := testServer(t)
	h := s.Handler()
	owner, respondent := newUser(t, s, h), newUser(t, s, h)
	ctx := t.Context()
	var generated atomic.Int64
	real := generateIssuerKey
	generateIssuerKey = func() (*rsa.PrivateKey, error) { generated.Add(1); return real() }
	t.Cleanup(func() { generateIssuerKey = real })
	org := result(t, request(h, "POST", "/api/member/orgs", signed(t, s, h, owner, "org-create", map[string]string{"request_id": protocol.ID(), "name": "Keygen"}, false), owner), 201)["id"].(string)
	result(t, request(h, "POST", "/api/member/orgs/"+org+"/members", signed(t, s, h, owner, "member-add", map[string]string{"request_id": protocol.ID(), "email": "user-" + strings.ToLower(respondent.id) + "@example.test", "role": "respondent"}, false), owner), 201)
	path := "/api/member/orgs/" + org + "/reviews"
	want := func(n int64, what string) {
		t.Helper()
		if got := generated.Load(); got != n {
			t.Fatalf("%s: %d keygens, want %d", what, got, n)
		}
	}
	// Unauthorized role: no keygen.
	result(t, request(h, "POST", path, signed(t, s, h, respondent, "review-create", fakeReviewCreate(1), false), respondent), 403)
	want(0, "forbidden create")
	// Success, then a replay with a fresh challenge: exactly one keygen.
	create := fakeReviewCreate(1)
	result(t, request(h, "POST", path, signed(t, s, h, owner, "review-create", create, false), owner), 201)
	want(1, "create")
	result(t, request(h, "POST", path, signed(t, s, h, owner, "review-create", create, false), owner), 200)
	want(1, "replayed create")
	// A conflicting reuse of the request ID: no keygen.
	conflict := fakeReviewCreate(1)
	conflict["request_id"] = create["request_id"]
	result(t, request(h, "POST", path, signed(t, s, h, owner, "review-create", conflict, false), owner), 409)
	want(1, "conflicting request")
	// Draft quota exhausted: no keygen.
	var membership string
	if e := s.member.QueryRow(ctx, "SELECT id FROM member.memberships WHERE org_id=$1 AND account_id=$2", org, owner.id).Scan(&membership); e != nil {
		t.Fatal(e)
	}
	if _, e := s.member.Exec(ctx, "INSERT INTO member.reviews(id,org_id,account_id,membership_id,encrypted_content,issuer_public,issuer_key_id,state,max_responses) SELECT $5||g,$1,$2,$3,'{}','\\x00','k','draft',1 FROM generate_series(1,$4) g", org, owner.id, membership, orgDraftLimit, protocol.ID()); e != nil {
		t.Fatal(e)
	}
	result(t, request(h, "POST", path, signed(t, s, h, owner, "review-create", fakeReviewCreate(1), false), owner), 409)
	want(1, "quota exceeded")
	if _, e := s.member.Exec(ctx, "DELETE FROM member.reviews WHERE state='draft' AND issuer_key_id='k' AND org_id=$1", org); e != nil {
		t.Fatal(e)
	}
	// Saturated keygen slots: 503, no keygen; the challenge is spent, a retry with a new one succeeds.
	for range cap(issuerKeySlots) {
		issuerKeySlots <- struct{}{}
	}
	busy := fakeReviewCreate(1)
	w := request(h, "POST", path, signed(t, s, h, owner, "review-create", busy, false), owner)
	for range cap(issuerKeySlots) {
		<-issuerKeySlots
	}
	if w.Code != 503 || w.Header().Get("Retry-After") == "" {
		t.Fatalf("saturated: %d %s", w.Code, w.Body.String())
	}
	want(1, "saturated")
	result(t, request(h, "POST", path, signed(t, s, h, owner, "review-create", busy, false), owner), 201)
	want(2, "retry after busy")
	// An invite token depends on the expiry as well as the request identity.
	a, q, o := protocol.ID(), protocol.ID(), protocol.ID()
	t1, e1 := s.inviteToken(a, q, o, 1000)
	t2, e2 := s.inviteToken(a, q, o, 1001)
	t3, e3 := s.inviteToken(a, q, o, 1000)
	if e1 != nil || e2 != nil || e3 != nil || bytes.Equal(t1, t2) || !bytes.Equal(t1, t3) {
		t.Fatal("invite token must bind the expiry and be deterministic")
	}
}
