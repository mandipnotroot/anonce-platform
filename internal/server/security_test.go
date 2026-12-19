// SPDX-License-Identifier: AGPL-3.0-only
package server

import (
	"bytes"
	"context"
	"crypto/ed25519"
	"crypto/rand"
	"crypto/x509"
	"encoding/json"
	"errors"
	"fmt"
	"github.com/jackc/pgx/v5/pgconn"
	"github.com/jackc/pgx/v5/pgxpool"
	"github.com/mandipnotroot/anonce-platform/db"
	"github.com/mandipnotroot/anonce-platform/internal/protocol"
	"net/http/httptest"
	"strconv"
	"strings"
	"sync"
	"testing"
	"time"
)

func TestIntegrationChallengeAtomicityAndEpoch(t *testing.T) {
	s := testServer(t)
	h := s.Handler()
	u := newUser(t, s, h)
	ctx := t.Context()
	// Vault CAS failure happens after transactional consumption, so rollback must restore the challenge.
	o := fakeObject()
	o.Revision = "3"
	p := map[string]any{"request_id": protocol.ID(), "expected_revision": "2", "object": o}
	env := signed(t, s, h, u, "vault-write", p, false)
	path := "/api/member/vault/objects/" + o.ID
	result(t, request(h, "PUT", path, env, u), 409)
	var live bool
	if e := s.member.QueryRow(ctx, "SELECT EXISTS(SELECT 1 FROM member.challenges WHERE id=$1 AND NOT used)", env.Proof.Challenge).Scan(&live); e != nil || !live {
		t.Fatalf("rollback consumed challenge %v %v", live, e)
	}
	b, _ := json.Marshal(o)
	if _, e := s.member.Exec(ctx, "INSERT INTO member.vault_objects VALUES($1,$2,2,$3)", u.id, o.ID, b); e != nil {
		t.Fatal(e)
	}
	// The same challenge is still usable after the rollback, then is consumed by the committed write.
	result(t, request(h, "PUT", path, env, u), 200)
	if e := s.member.QueryRow(ctx, "SELECT EXISTS(SELECT 1 FROM member.challenges WHERE id=$1)", env.Proof.Challenge).Scan(&live); e != nil || live {
		t.Fatalf("committed write left challenge %v %v", live, e)
	}
	replayCached(t, s, h, u, "vault-write", p, false, "PUT", path, env, 200)
	// Concurrent retries, each with its own challenge, are one atomic write plus cached results.
	orgPayload := map[string]string{"request_id": protocol.ID(), "name": "Concurrent"}
	envs := make([]envelope, 8)
	for i := range envs {
		envs[i] = signed(t, s, h, u, "org-create", orgPayload, false)
	}
	responses := make([]*httptest.ResponseRecorder, len(envs))
	var wg sync.WaitGroup
	for i := range responses {
		wg.Go(func() { responses[i] = request(h, "POST", "/api/member/orgs", envs[i], u) })
	}
	wg.Wait()
	var id string
	created := 0
	for _, w := range responses {
		if w.Code == 201 {
			created++
		} else if w.Code != 200 {
			t.Fatalf("concurrent mutation %d %s", w.Code, w.Body.String())
		}
		var v map[string]any
		json.Unmarshal(w.Body.Bytes(), &v)
		if id != "" && v["id"] != id {
			t.Fatal("duplicate org")
		}
		id = v["id"].(string)
	}
	if created != 1 {
		t.Fatalf("created %d", created)
	}
	var orgs int
	if e := s.member.QueryRow(ctx, "SELECT count(*) FROM member.operations WHERE account_id=$1 AND request_id=$2", u.id, orgPayload["request_id"]).Scan(&orgs); e != nil || orgs != 1 {
		t.Fatalf("operations %d %v", orgs, e)
	}
	// A stale login challenge cannot be upgraded to the account's newer epoch.
	login := map[string]string{"request_id": protocol.ID(), "account_id": u.id, "method": "login-password"}
	old := signed(t, s, h, u, "login-password", login, true)
	if _, e := s.member.Exec(ctx, "UPDATE member.accounts SET epoch=epoch+1 WHERE id=$1", u.id); e != nil {
		t.Fatal(e)
	}
	result(t, request(h, "POST", "/api/member/session", old, nil), 401)
	result(t, request(h, "GET", "/api/member/me", nil, u), 401)
	loginUser(t, s, h, u, "login-password")
	loginEnv := signed(t, s, h, u, "login-password", login, true)
	responses = make([]*httptest.ResponseRecorder, 2)
	for i := range responses {
		wg.Go(func() { responses[i] = request(h, "POST", "/api/member/session", loginEnv, nil) })
	}
	wg.Wait()
	ok := 0
	for _, w := range responses {
		if w.Code == 200 {
			ok++
		} else if w.Code != 409 && w.Code != 403 {
			t.Fatalf("login replay %d %s", w.Code, w.Body.String())
		}
	}
	if ok != 1 {
		t.Fatalf("login minted %d", ok)
	}
	// Repeated initialization preserves deployment/key/account state.
	before := protocol.B64(s.deployment)
	for range 2 {
		if e := db.Init(ctx, s.member); e != nil {
			t.Fatal(e)
		}
	}
	var dep []byte
	if e := s.member.QueryRow(ctx, "SELECT value FROM member.settings WHERE name='deployment'").Scan(&dep); e != nil || protocol.B64(dep) != before {
		t.Fatal("initialization lost deployment")
	}
	result(t, request(h, "GET", "/api/member/me", nil, u), 200)
}
func expiredCert(t *testing.T, s *Server, org, id string, pub ed25519.PublicKey) string {
	t.Helper()
	b, e := s.cert(org, id, pub)
	if e != nil {
		t.Fatal(e)
	}
	c, e := x509.ParseCertificate(mustDecode(b))
	if e != nil {
		t.Fatal(e)
	}
	c.NotBefore = time.Now().Add(-2 * time.Hour)
	c.NotAfter = time.Now().Add(-time.Hour)
	parent, _ := x509.ParseCertificate(s.caDER)
	raw, e := x509.CreateCertificate(rand.Reader, c, parent, pub, s.ca)
	if e != nil {
		t.Fatal(e)
	}
	return protocol.B64(raw)
}
func TestIntegrationCertificateAndRevocation(t *testing.T) {
	s := testServer(t)
	h := s.Handler()
	u := newUser(t, s, h)
	ctx := t.Context()
	orgEnv := signed(t, s, h, u, "org-create", map[string]string{"request_id": protocol.ID(), "name": "Certificate test"}, false)
	orgResult := result(t, request(h, "POST", "/api/member/orgs", orgEnv, u), 201)
	org, member := orgResult["id"].(string), orgResult["membership_id"].(string)
	cert := expiredCert(t, s, org, member, u.member.Public().(ed25519.PublicKey))
	if s.validCertificate(cert, u.member.Public().(ed25519.PublicKey), org, member) {
		t.Fatal("expired leaf authorized")
	}
	if _, e := s.member.Exec(ctx, "UPDATE member.memberships SET certificate=$1 WHERE id=$2", cert, member); e != nil {
		t.Fatal(e)
	}
	renewPayload := map[string]string{"request_id": protocol.ID()}
	renew := signed(t, s, h, u, "certificate-renew", renewPayload, false)
	v := result(t, request(h, "POST", "/api/member/orgs/"+org+"/certificate/renew", renew, u), 200)
	if !s.validCertificate(v["certificate"].(string), u.member.Public().(ed25519.PublicKey), org, member) {
		t.Fatal("renew invalid")
	}
	expires, e := decimal(v["expires_at"].(string))
	if e != nil || expires <= time.Now().Add(24*time.Hour).Unix() {
		t.Fatal("renew expiry metadata", v)
	}
	current := result(t, request(h, "GET", "/api/member/orgs/"+org+"/certificate", nil, u), 200)
	if current["expires_at"] != v["expires_at"] {
		t.Fatal("GET certificate expiry mismatch")
	}
	retry := replayCached(t, s, h, u, "certificate-renew", renewPayload, false, "POST", "/api/member/orgs/"+org+"/certificate/renew", renew, 200)
	if retry["certificate"] != v["certificate"] {
		t.Fatal("renew retry changed")
	}
	// Last approved owner cannot revoke self.
	revoke := signed(t, s, h, u, "member-revoke", map[string]string{"request_id": protocol.ID()}, false)
	result(t, request(h, "POST", "/api/member/orgs/"+org+"/members/"+member+"/revoke", revoke, u), 409)
	// Pending membership remains unauthorized until owner approval; an approved reviewer can create a review.
	invited := newUser(t, s, h)
	invite := signed(t, s, h, u, "invite-create", map[string]string{"request_id": protocol.ID(), "role": "reviewer", "expires_at": format(time.Now().Add(time.Hour).Unix())}, false)
	token := result(t, request(h, "POST", "/api/member/orgs/"+org+"/invites", invite, u), 201)["token"].(string)
	accept := signed(t, s, h, invited, "invite-accept", map[string]string{"request_id": protocol.ID(), "invite_token": token}, false)
	m := result(t, request(h, "POST", "/api/member/invites/accept", accept, invited), 201)["id"].(string)
	create := signed(t, s, h, invited, "review-create", fakeReviewCreate(2), false)
	path := "/api/member/orgs/" + org + "/reviews"
	result(t, request(h, "POST", path, create, invited), 403)
	approve := signed(t, s, h, u, "member-approve", map[string]string{"request_id": protocol.ID()}, false)
	result(t, request(h, "POST", "/api/member/orgs/"+org+"/members/"+m+"/approve", approve, u), 200)
	result(t, request(h, "POST", path, create, invited), 201)
	admitted := signed(t, s, h, invited, "review-create", fakeReviewCreate(1), false)
	revoke = signed(t, s, h, u, "member-revoke", map[string]string{"request_id": protocol.ID()}, false)
	result(t, request(h, "POST", "/api/member/orgs/"+org+"/members/"+m+"/revoke", revoke, u), 200)
	result(t, request(h, "POST", path, admitted, invited), 403)
}
func transcript(t *testing.T, s *Server, env envelope) []byte {
	t.Helper()
	var account, action string
	var epoch, expires int64
	var hash, nonce []byte
	if e := s.member.QueryRow(t.Context(), "SELECT account_id,action,epoch,payload_hash,nonce,expires FROM member.challenges WHERE id=$1", env.Proof.Challenge).Scan(&account, &action, &epoch, &hash, &nonce, &expires); e != nil {
		t.Fatal(e)
	}
	return protocol.E("challenge", s.deployment, []byte(s.cfg.Origin), mustDecode(account), mustDecode(env.Proof.Challenge), []byte(action), protocol.U64(uint64(epoch)), hash, nonce, protocol.U64(uint64(expires)))
}
func TestIntegrationCredentialChangesLogoutAndLargeVault(t *testing.T) {
	s := testServer(t)
	h := s.Handler()
	u := newUser(t, s, h)
	// A full-size pending encrypted object comfortably carries an exact 256KiB response.
	large := fakeObject()
	large.Ciphertext = protocol.B64(protocol.Random(1024 * 1024))
	env := signed(t, s, h, u, "vault-write", map[string]any{"request_id": protocol.ID(), "expected_revision": "0", "object": large}, false)
	result(t, request(h, "PUT", "/api/member/vault/objects/"+large.ID, env, u), 200)
	staleWrite := signed(t, s, h, u, "vault-write", map[string]any{"request_id": protocol.ID(), "expected_revision": "0", "object": fakeObject()}, false)
	login := map[string]string{"request_id": protocol.ID(), "account_id": u.id, "method": "login-password"}
	oldLogin := signed(t, s, h, u, "login-password", login, true)
	_, newPW, _ := ed25519.GenerateKey(rand.Reader)
	kd := kdf{19, protocol.B64(protocol.Random(16)), 65536, 3, 1, 32}
	change := map[string]any{"request_id": protocol.ID(), "expected_epoch": "1", "password_kdf": kd, "password_auth_public_key": protocol.B64(newPW.Public().(ed25519.PublicKey)), "password_wrap": fakeWrapper()}
	env = signed(t, s, h, u, "password-change", change, false)
	env.Proof.NewPassword = protocol.B64(ed25519.Sign(newPW, transcript(t, s, env)))
	result(t, request(h, "POST", "/api/member/credentials/password", env, u), 200)
	result(t, request(h, "GET", "/api/member/me", nil, u), 401)
	result(t, request(h, "POST", "/api/member/session", oldLogin, nil), 403)
	result(t, request(h, "PUT", "/api/member/vault/objects/"+fakeObject().ID, staleWrite, u), 401)
	u.pw = newPW
	loginUser(t, s, h, u, "login-password")
	_, newRecovery, _ := ed25519.GenerateKey(rand.Reader)
	rotate := map[string]any{"request_id": protocol.ID(), "expected_epoch": "2", "recovery_salt": protocol.B64(protocol.Random(32)), "recovery_auth_public_key": protocol.B64(newRecovery.Public().(ed25519.PublicKey)), "recovery_wrap": fakeWrapper()}
	env = signed(t, s, h, u, "recovery-rotate", rotate, false)
	env.Proof.NewRecovery = protocol.B64(ed25519.Sign(newRecovery, transcript(t, s, env)))
	result(t, request(h, "POST", "/api/member/credentials/recovery", env, u), 200)
	u.re = newRecovery
	loginUser(t, s, h, u, "login-recovery")
	_, resetPW, _ := ed25519.GenerateKey(rand.Reader)
	_, resetRE, _ := ed25519.GenerateKey(rand.Reader)
	reset := map[string]any{"request_id": protocol.ID(), "expected_epoch": "3", "password_kdf": kd, "password_auth_public_key": protocol.B64(resetPW.Public().(ed25519.PublicKey)), "password_wrap": fakeWrapper(), "recovery_salt": protocol.B64(protocol.Random(32)), "recovery_auth_public_key": protocol.B64(resetRE.Public().(ed25519.PublicKey)), "recovery_wrap": fakeWrapper(), "vault_writes": []vaultWrite{{"0", fakeObject()}}}
	env = signed(t, s, h, u, "credential-reset", reset, false)
	msg := transcript(t, s, env)
	env.Proof.NewPassword = protocol.B64(ed25519.Sign(resetPW, msg))
	env.Proof.NewRecovery = protocol.B64(ed25519.Sign(resetRE, msg))
	result(t, request(h, "POST", "/api/member/credentials/reset", env, u), 200)
	u.pw, u.re = resetPW, resetRE
	loginUser(t, s, h, u, "login-password")
	me := result(t, request(h, "GET", "/api/member/me", nil, u), 200)
	if me["credential_epoch"] != "4" {
		t.Fatal(me)
	}
	pending := fakeObject()
	env = signed(t, s, h, u, "vault-write", map[string]any{"request_id": protocol.ID(), "expected_revision": "0", "object": pending}, false)
	result(t, request(h, "DELETE", "/api/member/session", nil, u), 200)
	result(t, request(h, "PUT", "/api/member/vault/objects/"+pending.ID, env, u), 401)
}

// One challenge guards exactly one protected write, however many transactions race for it.
func TestIntegrationChallengeSingleConcurrentUse(t *testing.T) {
	s := testServer(t)
	h := s.Handler()
	u := newUser(t, s, h)
	ctx := t.Context()
	env := signed(t, s, h, u, "vault-write", map[string]any{"request_id": protocol.ID(), "expected_revision": "0", "object": fakeObject()}, false)
	x := &verified{Proof: env.Proof, Account: u.id}
	const n = 8
	errs := make([]error, n)
	wrote := make([]bool, n)
	var wg sync.WaitGroup
	for i := range n {
		wg.Go(func() {
			r := httptest.NewRequest("POST", "/", nil).WithContext(ctx)
			tx, e := s.member.Begin(ctx)
			if e != nil {
				errs[i] = e
				return
			}
			defer tx.Rollback(ctx)
			if errs[i] = consumeChallenge(r, tx, x); errs[i] != nil {
				return
			}
			// Each winner-candidate performs a distinct protected write.
			if _, e = tx.Exec(ctx, "INSERT INTO member.settings(name,value) VALUES($1,$2)", "challenge-use-"+protocol.ID(), []byte{byte(i)}); e != nil {
				errs[i] = e
				return
			}
			if errs[i] = tx.Commit(ctx); errs[i] == nil {
				wrote[i] = true
			}
		})
	}
	wg.Wait()
	wins := 0
	for i, e := range errs {
		switch p, ok := errors.AsType[problem](e); {
		case e == nil && wrote[i]:
			wins++
		case ok && p.status == 409 && p.code == "challenge_used":
		default:
			t.Fatalf("use %d: %v", i, e)
		}
	}
	if wins != 1 {
		t.Fatalf("%d concurrent uses of one challenge succeeded", wins)
	}
	var live bool
	if e := s.member.QueryRow(ctx, "SELECT EXISTS(SELECT 1 FROM member.challenges WHERE id=$1)", env.Proof.Challenge).Scan(&live); e != nil || live {
		t.Fatalf("challenge survived use: %v %v", live, e)
	}
	if _, e := s.member.Exec(ctx, "DELETE FROM member.settings WHERE name LIKE 'challenge-use-%'"); e != nil {
		t.Fatal(e)
	}
}

func TestFailMapsDatabaseTimeoutsAndInvalidSubmission(t *testing.T) {
	for code, want := range map[string]int{"55P03": 503, "57014": 503, "25P03": 503, "22023": 400} {
		w := httptest.NewRecorder()
		fail(w, &pgconn.PgError{Code: code})
		if w.Code != want {
			t.Fatalf("%s: %d", code, w.Code)
		}
		if want == 503 && (w.Header().Get("Retry-After") != "2" || !strings.Contains(w.Body.String(), "server_busy")) {
			t.Fatalf("%s: %q %s", code, w.Header().Get("Retry-After"), w.Body.String())
		}
		if want == 400 && !strings.Contains(w.Body.String(), "invalid_submission") {
			t.Fatal(w.Body.String())
		}
	}
}

func TestIntegrationPoolTimeoutsAndAnonymousGrants(t *testing.T) {
	s := testServer(t)
	for _, tc := range []struct {
		pool *pgxpool.Pool
		want [3]string
	}{
		{s.member, [3]string{"15s", "5s", "15s"}},
		{s.anonymous, [3]string{"5s", "2s", "5s"}},
	} {
		var got [3]string
		if e := tc.pool.QueryRow(t.Context(), "SELECT current_setting('statement_timeout'),current_setting('lock_timeout'),current_setting('idle_in_transaction_session_timeout')").Scan(&got[0], &got[1], &got[2]); e != nil || got != tc.want {
			t.Fatalf("%v %v", got, e)
		}
	}
	// Startup refuses an anonymous role with table-level SELECT on submissions.
	url, anon, _ := databaseTestConfig()
	if _, e := s.member.Exec(t.Context(), "GRANT SELECT ON anon.submissions TO anonce_anon"); e != nil {
		t.Fatal(e)
	}
	defer restoreAnonymousGrants(s)
	_, e := New(t.Context(), Config{DatabaseURL: url, AnonymousURL: anon, Origin: "https://anonce.test", KeyFile: s.cfg.KeyFile, WebDir: t.TempDir(), SourceURL: "https://example.test"})
	if e == nil || !strings.Contains(e.Error(), "grants differ") {
		t.Fatalf("startup accepted excessive grant: %v", e)
	}
}

func TestIntegrationVaultQuotaAndOperationCache(t *testing.T) {
	s := testServer(t)
	h := s.Handler()
	u := newUser(t, s, h)
	ctx := t.Context()
	// Replay returns the object from the request; the cache stores no ciphertext.
	o := fakeObject()
	p := map[string]any{"request_id": protocol.ID(), "expected_revision": "0", "object": o}
	path := "/api/member/vault/objects/" + o.ID
	first := result(t, request(h, "PUT", path, signed(t, s, h, u, "vault-write", p, false), u), 200)
	var cached string
	if e := s.member.QueryRow(ctx, "SELECT result::text FROM member.operations WHERE account_id=$1 AND request_id=$2", u.id, p["request_id"]).Scan(&cached); e != nil || strings.Contains(cached, "ciphertext") || !strings.Contains(cached, o.ID) {
		t.Fatalf("cache %q %v", cached, e)
	}
	again := result(t, request(h, "PUT", path, signed(t, s, h, u, "vault-write", p, false), u), 200)
	if fmt.Sprint(first) != fmt.Sprint(again) || again["ciphertext"] != o.Ciphertext {
		t.Fatalf("replay differs: %v %v", first, again)
	}
	// Quota: lower the limit to the current count; further inserts are refused, updates are not.
	var count int64
	s.member.QueryRow(ctx, "SELECT count(*) FROM member.vault_objects WHERE account_id=$1", u.id).Scan(&count)
	old := maxVaultObjects
	maxVaultObjects = count + 3
	defer func() { maxVaultObjects = old }()
	var wg sync.WaitGroup
	codes := make([]int, 10)
	envs := make([]envelope, 10)
	paths := make([]string, 10)
	for i := range envs {
		n := fakeObject()
		paths[i] = "/api/member/vault/objects/" + n.ID
		envs[i] = signed(t, s, h, u, "vault-write", map[string]any{"request_id": protocol.ID(), "expected_revision": "0", "object": n}, false)
	}
	_ = paths
	_ = codes
	for i := range envs {
		wg.Go(func() {
			// Each request carries its own object, so rebuild the path from the signed payload.
			b, _ := protocol.Decode(envs[i].Payload, -1)
			var q struct {
				Object object `json:"object"`
			}
			json.Unmarshal(b, &q)
			codes[i] = request(h, "PUT", "/api/member/vault/objects/"+q.Object.ID, envs[i], u).Code
		})
	}
	wg.Wait()
	okCount, refused := 0, 0
	for _, c := range codes {
		switch c {
		case 200:
			okCount++
		case 409:
			refused++
		default:
			t.Fatalf("status %d", c)
		}
	}
	if okCount != 3 || refused != 7 {
		t.Fatalf("accepted %d refused %d", okCount, refused)
	}
	// Byte quota.
	maxVaultObjects = old
	oldBytes := maxVaultBytes
	maxVaultBytes = 1
	defer func() { maxVaultBytes = oldBytes }()
	n := fakeObject()
	w := request(h, "PUT", "/api/member/vault/objects/"+n.ID, signed(t, s, h, u, "vault-write", map[string]any{"request_id": protocol.ID(), "expected_revision": "0", "object": n}, false), u)
	if r := result(t, w, 409); r["error"].(map[string]any)["code"] != "account_storage_limit" {
		t.Fatal(r)
	}
}

func TestIntegrationLoginFailureLimiter(t *testing.T) {
	s := testServer(t)
	h := s.Handler()
	u := newUser(t, s, h)
	attempt := func(u *testUser, ip string) *httptest.ResponseRecorder {
		p := map[string]string{"request_id": protocol.ID(), "account_id": u.id, "method": "login-password"}
		b, _ := json.Marshal(p)
		c := result(t, request(h, "POST", "/api/member/challenges", map[string]string{"account_id": u.id, "action": "login-password", "payload_hash": protocol.B64(protocol.Hash(b))}, nil), 200)
		epoch, _ := strconv.ParseUint(c["credential_epoch"].(string), 10, 64)
		expires, _ := strconv.ParseUint(c["expires_at"].(string), 10, 64)
		msg := protocol.E("challenge", s.deployment, []byte(s.cfg.Origin), mustDecode(u.id), mustDecode(c["challenge_id"].(string)), []byte("login-password"), protocol.U64(epoch), protocol.Hash(b), mustDecode(c["nonce"].(string)), protocol.U64(expires))
		_, wrong, _ := ed25519.GenerateKey(rand.Reader)
		env := envelope{protocol.B64(b), proof{Challenge: c["challenge_id"].(string), Password: protocol.B64(ed25519.Sign(wrong, msg))}}
		bb, _ := json.Marshal(env)
		r := httptest.NewRequest("POST", "/api/member/session", bytes.NewReader(bb))
		r.Header.Set("Origin", "https://anonce.test")
		r.Header.Set("Content-Type", "application/json")
		r.Header.Set(clientIPHeader, ip)
		w := httptest.NewRecorder()
		h.ServeHTTP(w, r)
		return w
	}
	ghost := &testUser{id: protocol.ID()}
	for _, who := range []*testUser{u, ghost} {
		for i := range loginClientBudget {
			if w := attempt(who, "198.51.100.90"); w.Code != 401 {
				t.Fatalf("attempt %d: %d %s", i, w.Code, w.Body.String())
			}
		}
		if w := attempt(who, "198.51.100.90"); w.Code != 429 {
			t.Fatalf("not limited: %d", w.Code)
		}
	}
	// The locked pair does not stop the real owner coming from elsewhere.
	loginUser(t, s, h, u, "login-password")
}

func TestIntegrationVaultByteQuotaAppliesToUpdates(t *testing.T) {
	s := testServer(t)
	h := s.Handler()
	u := newUser(t, s, h)
	ctx := t.Context()
	o := fakeObject()
	path := "/api/member/vault/objects/" + o.ID
	put := func(expected string, o object) *httptest.ResponseRecorder {
		p := map[string]any{"request_id": protocol.ID(), "expected_revision": expected, "object": o}
		return request(h, "PUT", path, signed(t, s, h, u, "vault-write", p, false), u)
	}
	result(t, put("0", o), 200)
	var total int64
	if e := s.member.QueryRow(ctx, "SELECT sum(octet_length(object::text)) FROM member.vault_objects WHERE account_id=$1", u.id).Scan(&total); e != nil {
		t.Fatal(e)
	}
	old := maxVaultBytes
	maxVaultBytes = total + 20
	defer func() { maxVaultBytes = old }()
	grown := o
	grown.Revision = "2"
	grown.Ciphertext = protocol.B64(protocol.Random(400))
	if r := result(t, put("1", grown), 409); r["error"].(map[string]any)["code"] != "account_storage_limit" {
		t.Fatal(r)
	}
	var revision int64
	if e := s.member.QueryRow(ctx, "SELECT revision FROM member.vault_objects WHERE account_id=$1 AND id=$2", u.id, o.ID).Scan(&revision); e != nil || revision != 1 {
		t.Fatalf("rejected update was stored: %d %v", revision, e)
	}
	// Same-size rewrites still work, and so does shrinking once over the limit.
	same := o
	same.Revision = "2"
	same.Ciphertext = protocol.B64(protocol.Random(48))
	result(t, put("1", same), 200)
	maxVaultBytes = 1
	shrunk := o
	shrunk.Revision = "3"
	shrunk.Ciphertext = protocol.B64(protocol.Random(16))
	result(t, put("2", shrunk), 200)
	// A stale revision keeps its own error.
	if r := result(t, put("1", grown), 409); r["error"].(map[string]any)["code"] != "revision_conflict" {
		t.Fatal(r)
	}
}

func TestIntegrationAnonymousGrantCheckCoversEveryColumn(t *testing.T) {
	s := testServer(t)
	url, anon, _ := databaseTestConfig()
	cfg := Config{DatabaseURL: url, AnonymousURL: anon, Origin: "https://anonce.test", KeyFile: s.cfg.KeyFile, WebDir: t.TempDir(), SourceURL: "https://example.test"}
	for _, grant := range []string{
		"SELECT(enc) ON anon.submissions", "SELECT(prepared_message) ON anon.submissions", "SELECT(signature) ON anon.submissions",
		"SELECT(submission_hash) ON anon.submissions", "SELECT(accepted_count) ON anon.reviews", "SELECT(opens_at) ON anon.reviews",
		"UPDATE(state) ON anon.reviews", "INSERT ON anon.submissions", "SELECT ON anon.reviews",
	} {
		if _, e := s.member.Exec(t.Context(), "GRANT "+grant+" TO anonce_anon"); e != nil {
			t.Fatal(e)
		}
		_, e := New(t.Context(), cfg)
		if _, re := s.member.Exec(context.Background(), "REVOKE "+grant+" FROM anonce_anon"); re != nil {
			t.Fatal(re)
		}
		restoreAnonymousGrants(s)
		if e == nil || !strings.Contains(e.Error(), "grants differ") {
			t.Fatalf("%s accepted: %v", grant, e)
		}
	}
	s2, e := New(t.Context(), cfg)
	if e != nil {
		t.Fatalf("clean grants rejected: %v", e)
	}
	s2.Close()
}

func TestIntegrationFailedLoginConsumesChallenge(t *testing.T) {
	s := testServer(t)
	h := s.Handler()
	u := newUser(t, s, h)
	for _, id := range []string{u.id, protocol.ID()} {
		who := &testUser{id: id, pw: u.pw, re: u.re, member: u.member}
		who.pw = func() ed25519.PrivateKey { _, k, _ := ed25519.GenerateKey(rand.Reader); return k }()
		p := map[string]string{"request_id": protocol.ID(), "account_id": id, "method": "login-password"}
		env := signed(t, s, h, who, "login-password", p, true)
		result(t, request(h, "POST", "/api/member/session", env, nil), 401)
		var live bool
		if e := s.member.QueryRow(t.Context(), "SELECT EXISTS(SELECT 1 FROM member.challenges WHERE id=$1)", env.Proof.Challenge).Scan(&live); e != nil || live {
			t.Fatalf("failed login kept its challenge: %v %v", live, e)
		}
		got := result(t, request(h, "POST", "/api/member/session", env, nil), 403)
		if got["error"].(map[string]any)["code"] != "invalid_challenge" {
			t.Fatalf("replayed challenge: %v", got)
		}
	}
}

// restoreAnonymousGrants re-establishes the schema grants; a table-level REVOKE also removes column grants.
func restoreAnonymousGrants(s *Server) {
	for _, q := range []string{
		"REVOKE ALL ON anon.reviews, anon.submissions FROM anonce_anon",
		"GRANT SELECT(id,issuer_key_id,issuer_public,descriptor,descriptor_hash,descriptor_signature,state) ON anon.reviews TO anonce_anon",
		"GRANT SELECT(review_id,issuer_key_id,token_hash,receipt) ON anon.submissions TO anonce_anon",
	} {
		s.member.Exec(context.Background(), q)
	}
}

func TestIntegrationVaultStoredBytesAndAccountIndex(t *testing.T) {
	s := testServer(t)
	h := s.Handler()
	u := newUser(t, s, h)
	var valid bool
	if e := s.member.QueryRow(t.Context(), `SELECT bool_and(object_bytes=octet_length(object::text)) FROM member.vault_objects WHERE account_id=$1`, u.id).Scan(&valid); e != nil || !valid {
		t.Fatal(valid, e)
	}
	var generated string
	if e := s.member.QueryRow(t.Context(), `SELECT is_generated FROM information_schema.columns WHERE table_schema='member' AND table_name='vault_objects' AND column_name='object_bytes'`).Scan(&generated); e != nil || generated != "ALWAYS" {
		t.Fatal(generated, e)
	}
	// The composite primary key begins with account_id and supports account-scoped quota scans.
	if e := s.member.QueryRow(t.Context(), `SELECT EXISTS(SELECT 1 FROM pg_index i JOIN pg_attribute a ON a.attrelid=i.indrelid AND a.attnum=i.indkey[0] WHERE i.indrelid='member.vault_objects'::regclass AND i.indisvalid AND a.attname='account_id')`).Scan(&valid); e != nil || !valid {
		t.Fatal(valid, e)
	}
}
