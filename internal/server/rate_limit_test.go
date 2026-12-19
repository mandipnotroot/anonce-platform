// SPDX-License-Identifier: AGPL-3.0-only
package server

import (
	"bufio"
	"context"
	"encoding/binary"
	"encoding/json"
	"fmt"
	"io"
	"log"
	"net"
	"net/http"
	"net/http/httptest"
	"os"
	"strconv"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/mandipnotroot/anonce-platform/internal/protocol"
)

func testKey(n int) limitKey {
	var k limitKey
	k[0], k[1], k[2] = byte(n), byte(n>>8), byte(n>>16)
	return k
}

func TestRateLimitWindow(t *testing.T) {
	l := newLimiter(5, time.Minute)
	now := time.Now()
	k := testKey(1)
	for range 5 {
		if ok, _ := l.allow(k, now); !ok {
			t.Fatal("early rejection")
		}
	}
	for range 100 {
		if ok, wait := l.allow(k, now.Add(time.Minute)); ok || wait != 0 {
			t.Fatalf("accepted at exact boundary (%v, %v)", ok, wait)
		}
	}
	if countAt(l, k, now) != 5 {
		t.Fatal("rejections changed the saturated counter")
	}
	if ok, _ := l.allow(testKey(2), now); !ok {
		t.Fatal("another key shared the budget")
	}
	if ok, _ := l.allow(k, now.Add(time.Minute+time.Nanosecond)); !ok {
		t.Fatal("window did not reset")
	}
}

func TestRateLimitConcurrent(t *testing.T) {
	l := newLimiter(1200, time.Minute)
	now := time.Now()
	var accepted atomic.Int64
	var wg sync.WaitGroup
	for range 2400 {
		wg.Go(func() {
			if ok, _ := l.allow(testKey(7), now); ok {
				accepted.Add(1)
			}
		})
	}
	wg.Wait()
	if accepted.Load() != 1200 {
		t.Fatalf("accepted %d requests", accepted.Load())
	}
}

func countAt(l *limiter, k limitKey, now time.Time) int32 {
	l.mu.Lock()
	defer l.mu.Unlock()
	return l.cell(k, now).count
}

// A flood of other keys can neither grow the limiter nor reset a victim's counter.
func TestRateLimitFloodCannotResetCounters(t *testing.T) {
	l := newLimiter(10, time.Hour)
	now := time.Now()
	victim := testKey(1 << 20)
	for range 10 {
		l.allow(victim, now)
	}
	for i := range 4 * limiterCells {
		var k limitKey
		binary.LittleEndian.PutUint64(k[:8], uint64(i)*0x9E3779B97F4A7C15+12345)
		binary.LittleEndian.PutUint64(k[8:], uint64(i))
		l.allow(k, now.Add(time.Duration(i)))
	}
	if len(l.cells) != limiterCells {
		t.Fatal("limiter grew")
	}
	if ok, _ := l.allow(victim, now.Add(time.Minute)); ok {
		t.Fatal("flood reset the victim counter")
	}
	// Expired windows free their cell.
	if ok, _ := l.allow(victim, now.Add(2*time.Hour)); !ok {
		t.Fatal("window did not expire")
	}
	l.refund(victim, now.Add(2*time.Hour))
	l.refund(victim, now.Add(2*time.Hour))
	if countAt(l, victim, now.Add(2*time.Hour)) != 0 {
		t.Fatal("refund underflow")
	}
}

func TestRateLimitClientKey(t *testing.T) {
	a, b := newRateLimits(), newRateLimits()
	same := func(x, y string) bool { return a.clientKey(x) == a.clientKey(y) }
	if !same("203.0.113.5", " 203.0.113.5 ") || same("203.0.113.5", "203.0.113.6") {
		t.Fatal("IPv4 keying")
	}
	if !same("203.0.113.5", "::ffff:203.0.113.5") {
		t.Fatal("IPv4-mapped IPv6 differs from IPv4")
	}
	if !same("2001:db8:1:2::1", "2001:db8:1:2:ffff:ffff:ffff:ffff") || same("2001:db8:1:2::1", "2001:db8:1:3::1") {
		t.Fatal("IPv6 /64 keying")
	}
	if !same("", "not an address") || !same("", "unknown") || same("", "203.0.113.5") {
		t.Fatal("missing and malformed values must share one key")
	}
	if a.clientKey("203.0.113.5") == b.clientKey("203.0.113.5") {
		t.Fatal("keys must be per-process")
	}
}

// echoMux records what handlers can see.
func echoMux(seen *atomic.Value) *http.ServeMux {
	m := http.NewServeMux()
	ok := func(w http.ResponseWriter, r *http.Request) {
		seen.Store(r.Header.Get(clientIPHeader))
		write(w, 200, map[string]bool{"ok": true})
	}
	m.HandleFunc("GET /api/public/x", ok)
	m.HandleFunc("POST /api/anon/x", ok)
	m.HandleFunc("GET /api/member/other", ok)
	return m
}

func serveAdmit(s *Server, m *http.ServeMux, r *http.Request) *httptest.ResponseRecorder {
	w := httptest.NewRecorder()
	next, done, ok := s.admit(w, r, m)
	if ok {
		m.ServeHTTP(next, r)
		done()
	}
	return w
}

func apiRequest(method, path, body, ip string) *http.Request {
	r := httptest.NewRequest(method, path, strings.NewReader(body))
	r.Header.Set("Origin", "https://anonce.test")
	r.Header.Set("Content-Type", "application/json")
	if ip != "" {
		r.Header.Set(clientIPHeader, ip)
	}
	return r
}

func TestRateLimitClientWindowPerClientAndHeaderStripped(t *testing.T) {
	s := &Server{cfg: Config{Origin: "https://anonce.test"}}
	var seen atomic.Value
	m := echoMux(&seen)
	for i := range clientPublicBudget {
		if w := serveAdmit(s, m, apiRequest("GET", "/api/public/x", "", "198.51.100.1")); w.Code != 200 {
			t.Fatalf("request %d: %d", i, w.Code)
		}
		if seen.Load() != "" {
			t.Fatal("client address header reached the handler")
		}
	}
	w := serveAdmit(s, m, apiRequest("GET", "/api/public/x", "", "198.51.100.1"))
	if w.Code != 429 {
		t.Fatalf("status %d", w.Code)
	}
	if n, e := strconv.Atoi(w.Header().Get("Retry-After")); e != nil || n < 1 || n > 60 {
		t.Fatalf("Retry-After %q", w.Header().Get("Retry-After"))
	}
	// Another client, and a non-public route of the same client, are unaffected.
	if w := serveAdmit(s, m, apiRequest("GET", "/api/public/x", "", "198.51.100.2")); w.Code != 200 {
		t.Fatalf("other client: %d", w.Code)
	}
	if w := serveAdmit(s, m, apiRequest("GET", "/api/member/other", "", "198.51.100.1")); w.Code != 200 {
		t.Fatalf("same client, non-public route: %d", w.Code)
	}
}

func TestRateLimitGeneralClientWindowChargedFirst(t *testing.T) {
	s := &Server{cfg: Config{Origin: "https://anonce.test"}}
	rl := s.limits()
	key := rl.clientKey("198.51.100.9")
	for range clientBudget {
		rl.client.allow(key, time.Now())
	}
	// Exhausted client: every failure mode is a 429, before the gates, body parse or session lookup.
	for _, tc := range []struct{ method, path, body, origin string }{
		{"GET", "/api/member/me", "", ""},
		{"POST", "/api/member/challenges", "{", ""},
		{"POST", "/api/member/challenges", `{"action":"vault-write"}`, "https://evil.test"},
		{"POST", "/api/member/session", "{", ""},
		{"POST", "/api/member/register", "{", ""},
		{"GET", "/api/public/config", "", ""},
		{"GET", "/api/member/unknown", "", ""},
	} {
		r := apiRequest(tc.method, tc.path, tc.body, "198.51.100.9")
		r.Header.Set("Cookie", cookieName+"="+protocol.B64(make([]byte, 32)))
		if tc.origin != "" {
			r.Header.Set("Origin", tc.origin)
		}
		w := httptest.NewRecorder()
		s.Handler().ServeHTTP(w, r)
		if w.Code != 429 {
			t.Fatalf("%s %s: status %d", tc.method, tc.path, w.Code)
		}
		if _, looked := r.Context().Value(sessionCacheKey{}).(*sessionLookup); looked {
			t.Fatalf("%s %s: session lookup happened before the client charge", tc.method, tc.path)
		}
	}
	// Gate failures also spend the client budget.
	fresh := &Server{cfg: Config{Origin: "https://anonce.test"}}
	r := apiRequest("POST", "/api/member/orgs", "{}", "198.51.100.10")
	r.Header.Set("Origin", "https://evil.test")
	w := httptest.NewRecorder()
	fresh.Handler().ServeHTTP(w, r)
	k := fresh.limits().clientKey("198.51.100.10")
	if w.Code != 403 || countAt(fresh.limits().client, k, time.Now()) != 1 {
		t.Fatalf("status %d, gate failure not charged", w.Code)
	}
}

func TestRateLimitPublicEntryPointsShareClientPublicBudget(t *testing.T) {
	for _, tc := range []struct{ method, path, body string }{
		{"GET", "/api/public/config", ""},
		{"POST", "/api/member/auth/params", "{}"},
		{"POST", "/api/member/challenges", `{"action":"login-password"}`},
		{"POST", "/api/member/challenges", `{"action":"unknown"}`},
		{"POST", "/api/member/session", "{}"},
		{"POST", "/api/member/register", "{}"},
	} {
		t.Run(tc.method+tc.path+tc.body, func(t *testing.T) {
			s := &Server{cfg: Config{Origin: "https://anonce.test"}}
			rl := s.limits()
			key := rl.clientKey("198.51.100.20")
			for range clientPublicBudget {
				rl.public.allow(key, time.Now())
			}
			w := httptest.NewRecorder()
			s.Handler().ServeHTTP(w, apiRequest(tc.method, tc.path, tc.body, "198.51.100.20"))
			if w.Code != 429 {
				t.Fatalf("status %d", w.Code)
			}
			w = httptest.NewRecorder()
			s.Handler().ServeHTTP(w, apiRequest(tc.method, tc.path, tc.body, "198.51.100.21"))
			if w.Code == 429 {
				t.Fatal("another client was limited")
			}
		})
	}
}

func TestRateLimitRegistrationThrottle(t *testing.T) {
	s := &Server{cfg: Config{Origin: "https://anonce.test"}}
	h := s.Handler()
	for i := range registerBudget {
		w := httptest.NewRecorder()
		h.ServeHTTP(w, apiRequest("POST", "/api/member/register", "{}", "198.51.100.30"))
		if w.Code != 400 {
			t.Fatalf("attempt %d: %d", i, w.Code)
		}
	}
	w := httptest.NewRecorder()
	h.ServeHTTP(w, apiRequest("POST", "/api/member/register", "{}", "198.51.100.30"))
	if w.Code != 429 || w.Header().Get("Retry-After") == "" {
		t.Fatalf("status %d", w.Code)
	}
	w = httptest.NewRecorder()
	h.ServeHTTP(w, apiRequest("POST", "/api/member/register", "{}", "198.51.100.31"))
	if w.Code != 400 {
		t.Fatalf("other client: %d", w.Code)
	}
	// Other unauthenticated routes of the throttled client still work.
	w = httptest.NewRecorder()
	h.ServeHTTP(w, apiRequest("GET", "/api/public/config", "", "198.51.100.30"))
	if w.Code != 200 {
		t.Fatalf("public route: %d", w.Code)
	}
}

func cachedSession(r *http.Request, account string) *http.Request {
	// Only tests seed the private cache; production fills it from session lookup.
	return r.WithContext(context.WithValue(r.Context(), sessionCacheKey{}, &sessionLookup{
		value: &session{Account: account, CSRF: "required-token"},
	}))
}

func TestRateLimitAccountWindow(t *testing.T) {
	s := &Server{cfg: Config{Origin: "https://anonce.test"}}
	h := s.Handler()
	send := func(account, ip string) int {
		r := cachedSession(apiRequest("DELETE", "/api/member/session", "{}", ip), account)
		w := httptest.NewRecorder()
		h.ServeHTTP(w, r)
		return w.Code
	}
	// One account across many clients exhausts only its own budget; 403 = reached the handler (wrong CSRF).
	for i := range accountBudget {
		if c := send("account-a", "198.51.100."+strconv.Itoa(i%200)); c != 403 {
			t.Fatalf("request %d: %d", i, c)
		}
	}
	if c := send("account-a", "198.51.100.250"); c != 429 {
		t.Fatalf("account budget not enforced: %d", c)
	}
	if c := send("account-b", "198.51.100.250"); c != 403 {
		t.Fatalf("other account limited: %d", c)
	}
	// Unauthenticated entry points never spend the account window.
	w := httptest.NewRecorder()
	h.ServeHTTP(w, cachedSession(apiRequest("GET", "/api/public/config", "", "198.51.100.251"), "account-a"))
	if w.Code != 200 {
		t.Fatalf("public config for exhausted account: %d", w.Code)
	}
}

func TestRateLimitPreauthChallengeDoesNotSpendAccountWindow(t *testing.T) {
	for _, action := range []string{"register", "login-password", "login-recovery"} {
		s := &Server{cfg: Config{Origin: "https://anonce.test"}}
		r := cachedSession(apiRequest("POST", "/api/member/challenges", `{"action":"`+action+`"}`, "198.51.100.40"), "trusted-test-session")
		w := httptest.NewRecorder()
		s.Handler().ServeHTTP(w, r)
		if w.Code != 400 {
			t.Fatalf("%s: %d", action, w.Code)
		}
		rl := s.limits()
		if rl.account.used(time.Now()) != 0 || countAt(rl.public, rl.clientKey("198.51.100.40"), time.Now()) != 1 {
			t.Fatalf("%s: wrong window charged", action)
		}
	}
}

func TestRateLimitAnonymousNoClientKey(t *testing.T) {
	s := &Server{cfg: Config{Origin: "https://anonce.test"}}
	var seen atomic.Value
	m := echoMux(&seen)
	for range clientBudget + 50 {
		if w := serveAdmit(s, m, apiRequest("POST", "/api/anon/x", "{}", "198.51.100.50")); w.Code != 200 {
			t.Fatalf("anonymous status %d", w.Code)
		}
		if seen.Load() != "" {
			t.Fatal("client address header reached an anonymous handler")
		}
	}
	rl := s.limits()
	for _, l := range []*limiter{rl.client, rl.public, rl.register, rl.account, rl.loginC, rl.loginA} {
		if l.used(time.Now()) != 0 {
			t.Fatal("anonymous request created per-client state")
		}
	}
	if len(rl.anon) != 0 {
		t.Fatal("concurrency slot leaked")
	}
	// Credentials on anonymous routes are still rejected, without charging anything.
	r := apiRequest("POST", "/api/anon/x", "{}", "")
	r.Header.Set("Cookie", "a=b")
	if w := serveAdmit(s, m, r); w.Code != 400 || len(rl.anon) != 0 {
		t.Fatalf("status %d, slots %d", w.Code, len(rl.anon))
	}
}

func TestRateLimitAnonymousConcurrency(t *testing.T) {
	s := &Server{cfg: Config{Origin: "https://anonce.test"}}
	rl := s.limits()
	rl.anonWait = 50 * time.Millisecond
	release := make(chan struct{})
	started := make(chan struct{}, anonConcurrency)
	m := http.NewServeMux()
	m.HandleFunc("POST /api/anon/x", func(w http.ResponseWriter, r *http.Request) {
		started <- struct{}{}
		<-release
		write(w, 200, map[string]bool{"ok": true})
	})
	var wg sync.WaitGroup
	codes := make(chan int, anonConcurrency)
	for range anonConcurrency {
		wg.Go(func() { codes <- serveAdmit(s, m, apiRequest("POST", "/api/anon/x", "{}", "")).Code })
	}
	for range anonConcurrency {
		<-started
	}
	w := serveAdmit(s, m, apiRequest("POST", "/api/anon/x", "{}", ""))
	if w.Code != 503 || w.Header().Get("Retry-After") != "2" || !strings.Contains(w.Body.String(), "server_busy") {
		t.Fatalf("status %d %q %s", w.Code, w.Header().Get("Retry-After"), w.Body.String())
	}
	// A waiter gets the slot as soon as one frees up inside the wait budget.
	rl.anonWait = 5 * time.Second
	late := make(chan int, 1)
	go func() { late <- serveAdmit(s, m, apiRequest("POST", "/api/anon/x", "{}", "")).Code }()
	close(release)
	wg.Wait()
	if c := <-late; c != 200 {
		t.Fatalf("waiter status %d", c)
	}
	close(codes)
	for c := range codes {
		if c != 200 {
			t.Fatalf("in-flight status %d", c)
		}
	}
	if len(rl.anon) != 0 {
		t.Fatal("slots leaked")
	}
}

func loginBody(t *testing.T, account string) string {
	t.Helper()
	p, _ := json.Marshal(loginPayload{Request: protocol.ID(), Account: account, Method: "login-password"})
	b, _ := json.Marshal(envelope{Payload: protocol.B64(p)})
	return string(b)
}

func TestRateLimitLoginFailures(t *testing.T) {
	s := &Server{cfg: Config{Origin: "https://anonce.test"}}
	status := atomic.Int64{}
	status.Store(401)
	m := http.NewServeMux()
	m.HandleFunc("POST /api/member/session", func(w http.ResponseWriter, r *http.Request) {
		var env envelope
		if body(r, &env) != nil {
			t.Error("handler did not receive the restored body")
		}
		if status.Load() == 401 {
			fail(w, problem{401, "invalid_credentials"})
			return
		}
		write(w, 200, map[string]bool{"ok": true})
	})
	known, unknown := protocol.ID(), protocol.ID()
	try := func(account, ip string) *httptest.ResponseRecorder {
		return serveAdmit(s, m, apiRequest("POST", "/api/member/session", loginBody(t, account), ip))
	}
	// Known and unknown accounts behave identically (the limiter cannot tell them apart).
	for _, account := range []string{known, unknown} {
		for i := range loginClientBudget {
			if w := try(account, "198.51.100.60"); w.Code != 401 {
				t.Fatalf("attempt %d: %d", i, w.Code)
			}
		}
		w := try(account, "198.51.100.60")
		if w.Code != 429 || w.Header().Get("Retry-After") == "" {
			t.Fatalf("pair budget: %d", w.Code)
		}
		// The same client may still try other accounts, and other clients this one.
		if w := try(protocol.ID(), "198.51.100.60"); w.Code != 401 {
			t.Fatalf("other account from locked client: %d", w.Code)
		}
	}
	// Per-account budget across many clients: 10 already recorded, 90 more fill it.
	for i := range loginAccountBudget - loginClientBudget {
		if w := try(known, "203.0.113."+strconv.Itoa(i)); w.Code != 401 {
			t.Fatalf("distributed attempt %d: %d", i, w.Code)
		}
	}
	if w := try(known, "203.0.113.200"); w.Code != 429 {
		t.Fatalf("account budget: %d", w.Code)
	}
	if w := try(unknown, "203.0.113.200"); w.Code != 401 {
		t.Fatalf("other account locked: %d", w.Code)
	}
}

func TestRateLimitLoginSuccessAndMalformedAreNotCounted(t *testing.T) {
	s := &Server{cfg: Config{Origin: "https://anonce.test"}}
	m := http.NewServeMux()
	m.HandleFunc("POST /api/member/session", func(w http.ResponseWriter, r *http.Request) { write(w, 200, map[string]bool{"ok": true}) })
	account := protocol.ID()
	for range loginAccountBudget * 2 {
		if w := serveAdmit(s, m, apiRequest("POST", "/api/member/session", loginBody(t, account), "198.51.100.70")); w.Code != 200 {
			// client-public (300/min) is the only limit that can apply here.
			t.Fatalf("status %d", w.Code)
		}
	}
	rl := s.limits()
	if rl.loginC.used(time.Now()) != 0 || rl.loginA.used(time.Now()) != 0 {
		t.Fatal("successful logins were counted")
	}
	for _, body := range []string{"{", `{"payload":"!"}`, loginBody(t, "short")} {
		serveAdmit(s, m, apiRequest("POST", "/api/member/session", body, "198.51.100.71"))
	}
	if rl.loginC.used(time.Now()) != 0 || rl.loginA.used(time.Now()) != 0 {
		t.Fatal("malformed requests created login state")
	}
}

func TestRateLimitSessionFailureCache(t *testing.T) {
	s := &Server{}
	r := httptest.NewRequest("GET", "/api/member/me", nil)
	if _, err := s.session(r); err == nil {
		t.Fatal("missing cookie accepted")
	}
	cached := r.Context().Value(sessionCacheKey{}).(*sessionLookup)
	// Changing the cookie must not invalidate this request's cached failure.
	r.Header.Set("Cookie", cookieName+"="+protocol.B64(make([]byte, 32)))
	if value, err := s.session(r); value != nil || err != cached.err {
		t.Fatal("cached failure not reused")
	}
	if r.Context().Value(sessionCacheKey{}) != cached {
		t.Fatal("session lookup replaced the failure cache")
	}
}

func TestRateLimitRegisteredMemberRoutes(t *testing.T) {
	s := &Server{}
	m := http.NewServeMux()
	s.authRoutes(m)
	s.orgRoutes(m)
	s.reviewRoutes(m)
	for _, pattern := range []string{
		"DELETE /api/member/session", "GET /api/member/me", "GET /api/member/vault",
		"PUT /api/member/vault/objects/{id}", "POST /api/member/credentials/password",
		"POST /api/member/credentials/recovery", "POST /api/member/credentials/reset",
		"GET /api/member/orgs", "POST /api/member/orgs",
		"GET /api/member/orgs/{org}/members", "POST /api/member/orgs/{org}/members",
		"POST /api/member/orgs/{org}/members/{member}/role", "POST /api/member/orgs/{org}/invites",
		"POST /api/member/invites/accept", "POST /api/member/orgs/{org}/members/{member}/approve",
		"POST /api/member/orgs/{org}/members/{member}/revoke", "GET /api/member/orgs/{org}/certificate",
		"POST /api/member/orgs/{org}/certificate/renew", "GET /api/member/orgs/{org}/reviews",
		"POST /api/member/orgs/{org}/reviews", "GET /api/member/reviews/{id}",
		"GET /api/member/reviews/{id}/content-recipients", "PUT /api/member/reviews/{id}",
		"DELETE /api/member/reviews/{id}", "POST /api/member/reviews/{id}/publish",
		"POST /api/member/reviews/{id}/publication", "POST /api/member/reviews/{id}/publication/envelopes",
		"POST /api/member/reviews/{id}/close", "POST /api/member/reviews/{id}/issuances",
		"GET /api/member/reviews/{id}/issuances/{request}", "GET /api/member/reviews/{id}/submissions",
	} {
		method, path, _ := strings.Cut(pattern, " ")
		path = strings.NewReplacer("{id}", "id", "{org}", "org", "{member}", "member", "{request}", "request").Replace(path)
		_, matched := m.Handler(httptest.NewRequest(method, path, nil))
		if matched != pattern || !memberRateRoute(matched) {
			t.Errorf("route %q matched %q, eligible %v", pattern, matched, memberRateRoute(matched))
		}
	}
	for _, action := range []string{
		"vault-write", "password-change", "recovery-rotate", "credential-reset", "org-create",
		"member-add", "member-role", "invite-create", "invite-accept", "member-approve",
		"member-revoke", "certificate-renew", "review-create", "review-update", "review-delete",
		"review-publish", "review-publication-start", "review-publication-envelopes", "review-close", "issue",
	} {
		if !sessionChallenge(action) {
			t.Errorf("session action %q not eligible", action)
		}
	}
	for _, action := range []string{"register", "login-password", "login-recovery", "unknown", ""} {
		if sessionChallenge(action) {
			t.Errorf("public action %q eligible", action)
		}
	}
}

func TestRateLimitSessionLookupOnlyForEligibleRoutes(t *testing.T) {
	for _, tc := range []struct {
		method, path, body string
		lookup             bool
	}{
		{"GET", "/api/public/config", "", false},
		{"POST", "/api/member/auth/params", "{}", false},
		{"POST", "/api/member/register", "{}", false},
		{"POST", "/api/member/session", "{}", false},
		{"GET", "/api/member/unknown", "", false},
		{"POST", "/api/member/challenges", `{"action":"register"}`, false},
		{"POST", "/api/member/challenges", `{"action":"unknown"}`, false},
		{"GET", "/api/member/me", "", true},
		{"POST", "/api/member/challenges", `{"action":"vault-write"}`, true},
	} {
		t.Run(tc.method+tc.path+tc.body, func(t *testing.T) {
			s := &Server{cfg: Config{Origin: "https://anonce.test"}}
			r := apiRequest(tc.method, tc.path, tc.body, "198.51.100.80")
			r.Header.Set("Cookie", cookieName+"="+protocol.B64(make([]byte, 32)))
			if strings.HasPrefix(tc.path, "/api/public/") {
				r.Header.Del("Cookie")
			}
			s.Handler().ServeHTTP(httptest.NewRecorder(), r)
			_, looked := r.Context().Value(sessionCacheKey{}).(*sessionLookup)
			if looked != tc.lookup {
				t.Fatalf("session lookup %v, want %v", looked, tc.lookup)
			}
		})
	}
}

func TestRateLimitPanicRecovery(t *testing.T) {
	var logged strings.Builder
	defer captureLog(&logged)()
	w := httptest.NewRecorder()
	func() {
		defer recoverRequest(w)
		panic("user@example.test 203.0.113.9")
	}()
	if w.Code != 500 || !strings.Contains(w.Body.String(), "internal_error") {
		t.Fatalf("status %d %s", w.Code, w.Body.String())
	}
	if strings.Contains(logged.String(), "example.test") || strings.Contains(logged.String(), "203.0.113") || logged.Len() == 0 {
		t.Fatalf("log %q", logged.String())
	}
	// A client abort must keep propagating.
	defer func() {
		if recover() != http.ErrAbortHandler {
			t.Fatal("abort panic swallowed")
		}
	}()
	func() {
		defer recoverRequest(httptest.NewRecorder())
		panic(http.ErrAbortHandler)
	}()
}

// captureLog redirects the standard logger and returns the restore function.
func captureLog(w io.Writer) func() {
	log.SetOutput(w)
	return func() { log.SetOutput(os.Stderr) }
}

// A parallel burst cannot overshoot the budgets: attempts are reserved before the handler runs.
func TestRateLimitLoginBurstIsAtomic(t *testing.T) {
	s := &Server{cfg: Config{Origin: "https://anonce.test"}}
	var reached atomic.Int64
	release := make(chan struct{})
	m := http.NewServeMux()
	m.HandleFunc("POST /api/member/session", func(w http.ResponseWriter, r *http.Request) {
		reached.Add(1)
		<-release
		fail(w, problem{401, "invalid_credentials"})
	})
	run := func(account string, ips []string, n int) (limited int64) {
		reached.Store(0)
		release = make(chan struct{})
		var wg sync.WaitGroup
		var lim atomic.Int64
		for i := range n {
			wg.Go(func() {
				w := serveAdmit(s, m, apiRequest("POST", "/api/member/session", loginBody(t, account), ips[i%len(ips)]))
				if w.Code == 429 {
					lim.Add(1)
				}
			})
		}
		// Wait until every admitted request is parked in the handler and the rest were rejected.
		for reached.Load()+lim.Load() < int64(n) {
			time.Sleep(time.Millisecond)
		}
		close(release)
		wg.Wait()
		return lim.Load()
	}
	// One client: exactly 10 reach the verifier.
	run(protocol.ID(), []string{"198.51.100.1"}, 100)
	if reached.Load() != loginClientBudget {
		t.Fatalf("one client: %d attempts reached the handler", reached.Load())
	}
	// Many clients: exactly 100 per account.
	ips := make([]string, 50)
	for i := range ips {
		ips[i] = "203.0.113." + strconv.Itoa(i)
	}
	run(protocol.ID(), ips, 250)
	if reached.Load() != loginAccountBudget {
		t.Fatalf("many clients: %d attempts reached the handler", reached.Load())
	}
}

func TestRateLimitLoginRefundsNonFailures(t *testing.T) {
	s := &Server{cfg: Config{Origin: "https://anonce.test"}}
	m := http.NewServeMux()
	code := 200
	m.HandleFunc("POST /api/member/session", func(w http.ResponseWriter, r *http.Request) { w.WriteHeader(code) })
	account := protocol.ID()
	for _, c := range []int{200, 403, 400} {
		code = c
		for range 3 * loginClientBudget {
			if w := serveAdmit(s, m, apiRequest("POST", "/api/member/session", loginBody(t, account), "198.51.100.5")); w.Code != c {
				t.Fatalf("status %d for handler %d", w.Code, c)
			}
		}
	}
}

// Slow bodies on anonymous routes are cut off by the read deadline and never hold a slot.
func TestRateLimitAnonymousSlowBodyHoldsNoSlot(t *testing.T) {
	s := &Server{cfg: Config{Origin: "https://anonce.test"}}
	rl := s.limits()
	rl.bodyDeadline = 300 * time.Millisecond
	rl.anonWait = 100 * time.Millisecond
	m := http.NewServeMux()
	m.HandleFunc("POST /api/anon/x", func(w http.ResponseWriter, r *http.Request) { write(w, 200, map[string]bool{"ok": true}) })
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		next, done, ok := s.admit(w, r, m)
		if ok {
			defer done()
			m.ServeHTTP(next, r)
		}
	}))
	defer srv.Close()
	addr := strings.TrimPrefix(srv.URL, "http://")
	const slow = 2 * anonConcurrency
	conns := make([]net.Conn, slow)
	for i := range conns {
		c, e := net.Dial("tcp", addr)
		if e != nil {
			t.Fatal(e)
		}
		defer c.Close()
		conns[i] = c
		fmt.Fprintf(c, "POST /api/anon/x HTTP/1.1\r\nHost: x\r\nOrigin: https://anonce.test\r\nContent-Type: application/json\r\nContent-Length: 1000\r\n\r\n{")
	}
	time.Sleep(50 * time.Millisecond)
	if len(rl.anon) != 0 {
		t.Fatalf("slow bodies hold %d slots", len(rl.anon))
	}
	// A normal request is served while all the slow ones are still trickling.
	r, _ := http.NewRequest("POST", srv.URL+"/api/anon/x", strings.NewReader("{}"))
	r.Header.Set("Origin", "https://anonce.test")
	r.Header.Set("Content-Type", "application/json")
	resp, e := http.DefaultClient.Do(r)
	if e != nil || resp.StatusCode != 200 {
		t.Fatalf("normal request: %v %v", resp, e)
	}
	resp.Body.Close()
	// The slow clients are answered with a timeout instead of waiting for their body.
	for _, c := range conns[:3] {
		c.SetReadDeadline(time.Now().Add(3 * time.Second))
		line, e := bufio.NewReader(c).ReadString('\n')
		if e != nil || !strings.Contains(line, "408") {
			t.Fatalf("slow client got %q, %v", line, e)
		}
	}
	if len(rl.anon) != 0 {
		t.Fatal("slot leaked")
	}
}

func TestRateRecentSuccessfulClientSurvivesDistributedFlood(t *testing.T) {
	s := &Server{cfg: Config{Origin: "https://anonce.test"}}
	m := http.NewServeMux()
	m.HandleFunc("POST /api/member/session", func(w http.ResponseWriter, r *http.Request) {
		if r.Header.Get("Test-Correct") == "yes" {
			w.WriteHeader(200)
		} else {
			w.WriteHeader(401)
		}
	})
	attempt := func(account, ip string, correct bool) int {
		r := apiRequest("POST", "/api/member/session", loginBody(t, account), ip)
		if correct {
			r.Header.Set("Test-Correct", "yes")
		}
		return serveAdmit(s, m, r).Code
	}
	account := protocol.ID()
	if c := attempt(account, "198.51.100.250", true); c != 200 {
		t.Fatal(c)
	}
	for i := range loginAccountBudget {
		if c := attempt(account, "203.0.113."+strconv.Itoa(i), false); c != 401 {
			t.Fatal(i, c)
		}
	}
	if c := attempt(account, "198.51.100.251", true); c != 429 {
		t.Fatal("new client bypassed", c)
	}
	if c := attempt(account, "198.51.100.250", true); c != 200 {
		t.Fatal("recognized client locked out", c)
	}
	for range loginClientBudget {
		if c := attempt(account, "198.51.100.250", false); c != 401 {
			t.Fatal(c)
		}
	}
	if c := attempt(account, "198.51.100.250", true); c != 429 {
		t.Fatal("pair limit bypassed", c)
	}
	// The identical flood also throttles an unknown account for unrecognized clients.
	ghost := protocol.ID()
	for i := range loginAccountBudget {
		if c := attempt(ghost, "192.0.2."+strconv.Itoa(i), false); c != 401 {
			t.Fatal(c)
		}
	}
	if c := attempt(ghost, "198.51.100.252", false); c != 429 {
		t.Fatal("unknown differs", c)
	}
}

func TestRateRecentSuccessExpiryAndCapacity(t *testing.T) {
	r := newRateLimits()
	now := time.Now()
	k := testKey(1)
	r.rememberSuccess(k, now)
	if !r.recognized(k, now) || r.recognized(k, now.Add(recentLoginLifetime)) {
		t.Fatal("expiry")
	}
	for i := range recentLoginCapacity + 10 {
		r.rememberSuccess(testKey(i), now)
	}
	if len(r.good) > recentLoginCapacity {
		t.Fatal("unbounded successful pairs")
	}
}
