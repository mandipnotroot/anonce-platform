// SPDX-License-Identifier: AGPL-3.0-only
package server

import (
	"crypto/hmac"
	"crypto/rand"
	"crypto/sha256"
	"encoding/binary"
	"errors"
	"github.com/mandipnotroot/anonce-platform/internal/protocol"
	"io"
	"mime"
	"net"
	"net/http"
	"net/netip"
	"strconv"
	"strings"
	"sync"
	"time"
)

// Rate limiting is per process and in memory. Client keys are derived from the
// Caddy-supplied X-Anonce-Client-IP header with a per-process random HMAC key;
// the address and the derived key are never logged, stored or put in a context.
// Anonymous routes never receive a client key.
const (
	clientIPHeader = "X-Anonce-Client-IP"

	clientBudget       = 1200 // per client key per minute, every non-anonymous /api request
	clientPublicBudget = 300  // per client key per minute, unauthenticated entry points
	registerBudget     = 5    // per client key per hour
	accountBudget      = 600  // per session account per minute
	loginClientBudget  = 10   // failures per (account, client key) per 15 minutes
	loginAccountBudget = 100  // failures per account per 15 minutes
	anonConcurrency    = 32
	anonWait           = 2 * time.Second
	anonBodyDeadline   = 5 * time.Second
	limiterCells       = 1 << 18
)

type limitKey [16]byte

type limiterCell struct {
	count int32
	start time.Time
}

// limiter is a fixed-size array of fixed-window counters indexed by the hashed key.
// allow reserves an attempt and refund returns it, so callers reserve first and
// refund outcomes that should not count. There is no eviction, so nothing an
// attacker sends can reset another key's state; two keys that share a cell only
// make the limit stricter. The per-process random HMAC key hides which cell a key
// maps to.
type limiter struct {
	mu     sync.Mutex
	max    int32
	window time.Duration
	cells  []limiterCell
}

func newLimiter(max int, window time.Duration) *limiter {
	return &limiter{max: int32(max), window: window, cells: make([]limiterCell, limiterCells)}
}

// cell returns the live cell for key, restarting it when its window has passed.
// The caller holds l.mu.
func (l *limiter) cell(key limitKey, now time.Time) *limiterCell {
	c := &l.cells[binary.LittleEndian.Uint32(key[:4])%limiterCells]
	if now.Sub(c.start) > l.window {
		*c = limiterCell{start: now}
	}
	return c
}

// allow reserves one attempt. Rejected requests do not change the counter.
func (l *limiter) allow(key limitKey, now time.Time) (bool, time.Duration) {
	l.mu.Lock()
	defer l.mu.Unlock()
	c := l.cell(key, now)
	if c.count >= l.max {
		return false, c.start.Add(l.window).Sub(now)
	}
	c.count++
	return true, 0
}

// refund returns a reservation that turned out not to be a failure.
func (l *limiter) refund(key limitKey, now time.Time) {
	l.mu.Lock()
	defer l.mu.Unlock()
	if c := l.cell(key, now); c.count > 0 {
		c.count--
	}
}

// used counts live cells (for tests).
func (l *limiter) used(now time.Time) int {
	l.mu.Lock()
	defer l.mu.Unlock()
	n := 0
	for i := range l.cells {
		if l.cells[i].count > 0 && now.Sub(l.cells[i].start) <= l.window {
			n++
		}
	}
	return n
}

type rateLimits struct {
	goodMu                                            sync.Mutex
	good                                              map[limitKey]time.Time
	key                                               [32]byte
	client, public, register, account, loginC, loginA *limiter
	anon                                              chan struct{}
	anonWait, bodyDeadline                            time.Duration
}

func newRateLimits() *rateLimits {
	r := &rateLimits{
		good:     make(map[limitKey]time.Time),
		client:   newLimiter(clientBudget, time.Minute),
		public:   newLimiter(clientPublicBudget, time.Minute),
		register: newLimiter(registerBudget, time.Hour),
		account:  newLimiter(accountBudget, time.Minute),
		loginC:   newLimiter(loginClientBudget, 15*time.Minute),
		loginA:   newLimiter(loginAccountBudget, 15*time.Minute),
		anon:     make(chan struct{}, anonConcurrency),
		anonWait: anonWait, bodyDeadline: anonBodyDeadline,
	}
	if _, e := rand.Read(r.key[:]); e != nil {
		panic("random source unavailable")
	}
	return r
}

const (
	recentLoginLifetime = 12 * time.Hour
	recentLoginCapacity = 65536
)

// recognized remembers only HMAC-derived pairs, never account IDs or addresses.
// Expiry, capacity eviction and process restarts can remove this exemption.
func (r *rateLimits) recognized(pair limitKey, now time.Time) bool {
	r.goodMu.Lock()
	defer r.goodMu.Unlock()
	until, ok := r.good[pair]
	if ok && !now.Before(until) {
		delete(r.good, pair)
		return false
	}
	return ok
}

func (r *rateLimits) rememberSuccess(pair limitKey, now time.Time) {
	r.goodMu.Lock()
	defer r.goodMu.Unlock()
	if len(r.good) >= recentLoginCapacity {
		var oldest limitKey
		var expiry time.Time
		for k, until := range r.good {
			if !now.Before(until) {
				delete(r.good, k)
			} else if expiry.IsZero() || until.Before(expiry) {
				oldest, expiry = k, until
			}
		}
		if len(r.good) >= recentLoginCapacity {
			delete(r.good, oldest)
		}
	}
	r.good[pair] = now.Add(recentLoginLifetime)
}

func (s *Server) limits() *rateLimits {
	s.limitOnce.Do(func() { s.rate = newRateLimits() })
	return s.rate
}

func (r *rateLimits) derive(label string, parts ...[]byte) limitKey {
	m := hmac.New(sha256.New, r.key[:])
	m.Write([]byte(label))
	for _, p := range parts {
		m.Write([]byte{0})
		m.Write(p)
	}
	var k limitKey
	copy(k[:], m.Sum(nil))
	return k
}

// clientKey normalises the address (IPv6 to its /64) and hashes it.
// Missing or unparsable values share one key.
func (r *rateLimits) clientKey(value string) limitKey {
	addr := "unknown"
	if a, e := netip.ParseAddr(strings.TrimSpace(value)); e == nil {
		a = a.WithZone("").Unmap()
		if a.Is6() {
			a = netip.PrefixFrom(a, 64).Masked().Addr()
		}
		addr = a.String()
	}
	return r.derive("client", []byte(addr))
}

// acquireAnonymous bounds in-flight anonymous requests without any per-client state.
func (r *rateLimits) acquireAnonymous(done <-chan struct{}) bool {
	select {
	case r.anon <- struct{}{}:
		return true
	default:
	}
	t := time.NewTimer(r.anonWait)
	defer t.Stop()
	select {
	case r.anon <- struct{}{}:
		return true
	case <-t.C:
	case <-done:
	}
	return false
}

func (r *rateLimits) releaseAnonymous() { <-r.anon }

func retryAfter(d time.Duration) string {
	return strconv.Itoa(max(1, int((d+time.Second-1)/time.Second)))
}

func rateLimited(w http.ResponseWriter, d time.Duration) {
	w.Header().Set("Retry-After", retryAfter(d))
	fail(w, problem{429, "rate_limited"})
}

// statusRecorder lets the login limiter observe the outcome without a second channel to the handler.
type statusRecorder struct {
	http.ResponseWriter
	status int
}

func (w *statusRecorder) WriteHeader(code int) {
	if w.status == 0 {
		w.status = code
	}
	w.ResponseWriter.WriteHeader(code)
}

func (w *statusRecorder) Write(b []byte) (int, error) {
	if w.status == 0 {
		w.status = http.StatusOK
	}
	return w.ResponseWriter.Write(b)
}

// loginPayload is the signed login request body; the limiter and the handler parse the same shape.
type loginPayload struct {
	Request string `json:"request_id"`
	Account string `json:"account_id"`
	Method  string `json:"method"`
}

// admit applies the request-level gates and limiters for every /api request.
// It returns the writer to hand to the handler and a function to run afterwards.
// The client key lives only inside this call and the returned closure.
func (s *Server) admit(w http.ResponseWriter, r *http.Request, m *http.ServeMux) (http.ResponseWriter, func(), bool) {
	rl := s.limits()
	nothing := func() {}
	if strings.HasPrefix(r.URL.Path, "/api/anon/") {
		// Anonymous routes get no client key: the header is dropped unread.
		r.Header.Del(clientIPHeader)
		// Gates and the bounded body read happen before a slot is taken, under a short
		// read deadline, so slow clients never hold the processing slots.
		if e := s.gate(w, r, true); e != nil {
			fail(w, e)
			return w, nothing, false
		}
		if e := readAnonymousBody(w, r, rl.bodyDeadline); e != nil {
			fail(w, e)
			return w, nothing, false
		}
		if !rl.acquireAnonymous(r.Context().Done()) {
			fail(w, problem{503, "server_busy"})
			return w, nothing, false
		}
		return w, rl.releaseAnonymous, true
	}
	client := rl.clientKey(r.Header.Get(clientIPHeader))
	r.Header.Del(clientIPHeader)
	now := time.Now()
	// Charged first: before any gate, session lookup or body parse.
	if ok, wait := rl.client.allow(client, now); !ok {
		rateLimited(w, wait)
		return w, nothing, false
	}
	if e := s.gate(w, r, false); e != nil {
		fail(w, e)
		return w, nothing, false
	}
	_, pattern := m.Handler(r)
	public := strings.HasPrefix(r.URL.Path, "/api/public/")
	eligible := memberRateRoute(pattern)
	switch pattern {
	case "POST /api/member/auth/params", "POST /api/member/register", "POST /api/member/session":
		public = true
	}
	var after func()
	switch pattern {
	case "POST /api/member/register":
		if ok, wait := rl.register.allow(client, now); !ok {
			rateLimited(w, wait)
			return w, nothing, false
		}
	case "POST /api/member/challenges":
		// Parse only the bounded body, then restore it for the existing handler.
		b, e := io.ReadAll(r.Body)
		if e != nil {
			if _, ok := errors.AsType[*http.MaxBytesError](e); ok {
				fail(w, problem{413, "body_too_large"})
			} else {
				fail(w, bad("invalid_body"))
			}
			return w, nothing, false
		}
		var p challengeRequest
		if e = protocol.StrictJSON(b, &p); e != nil {
			fail(w, bad("invalid_json"))
			return w, nothing, false
		}
		r.Body = ioBody(b)
		eligible = sessionChallenge(p.Action)
		public = !eligible
	}
	if public {
		if ok, wait := rl.public.allow(client, now); !ok {
			rateLimited(w, wait)
			return w, nothing, false
		}
	}
	if pattern == "POST /api/member/session" {
		var ok bool
		if w, after, ok = s.loginGuard(w, r, client, now); !ok {
			return w, nothing, false
		}
	}
	if eligible {
		if a, e := s.session(r); e == nil {
			if ok, wait := rl.account.allow(rl.derive("account", []byte(a.Account)), now); !ok {
				rateLimited(w, wait)
				return w, nothing, false
			}
		}
	}
	if after == nil {
		after = nothing
	}
	return w, after, true
}

// gate enforces the credential-free anonymous routes, origin and media type.
func readAnonymousBody(w http.ResponseWriter, r *http.Request, deadline time.Duration) error {
	// Unsupported writers (tests) simply have no deadline.
	_ = http.NewResponseController(w).SetReadDeadline(time.Now().Add(deadline))
	b, e := io.ReadAll(r.Body)
	if e != nil {
		if _, ok := errors.AsType[*http.MaxBytesError](e); ok {
			return problem{413, "body_too_large"}
		}
		if ne, ok := errors.AsType[net.Error](e); ok && ne.Timeout() {
			return problem{408, "request_timeout"}
		}
		return bad("invalid_body")
	}
	_ = http.NewResponseController(w).SetReadDeadline(time.Time{})
	r.Body = ioBody(b)
	return nil
}

func (s *Server) gate(w http.ResponseWriter, r *http.Request, anonymous bool) error {
	limit := int64(protocol.AnonymousRequestBytes)
	if strings.HasPrefix(r.URL.Path, "/api/member/") {
		limit = 2304 * 1024
	}
	r.Body = http.MaxBytesReader(w, r.Body, limit)
	if anonymous || strings.HasPrefix(r.URL.Path, "/api/public/") {
		if r.Header.Get("Cookie") != "" || r.Header.Get("Authorization") != "" {
			return problem{400, "credentials_forbidden"}
		}
	}
	if r.Method != "GET" && r.Method != "HEAD" {
		if r.Header.Get("Origin") != s.cfg.Origin {
			return problem{403, "origin_required"}
		}
		media, _, err := mime.ParseMediaType(r.Header.Get("Content-Type"))
		if err != nil || media != "application/json" {
			return problem{415, "json_required"}
		}
	}
	return nil
}

// loginGuard reserves one attempt on the account+client and the account windows
// before any signature work, so a parallel burst cannot overshoot either budget.
// When either window is exhausted it answers 429 (refunding the other window).
// After the handler runs, the reservation is kept only for a 401 outcome and
// refunded for every other status. Unknown accounts take the same path, so the
// limiter reveals nothing about existence.
func (s *Server) loginGuard(w http.ResponseWriter, r *http.Request, client limitKey, now time.Time) (http.ResponseWriter, func(), bool) {
	rl := s.limits()
	b, e := io.ReadAll(r.Body)
	if e != nil {
		if _, ok := errors.AsType[*http.MaxBytesError](e); ok {
			fail(w, problem{413, "body_too_large"})
		} else {
			fail(w, bad("invalid_body"))
		}
		return w, nil, false
	}
	r.Body = ioBody(b)
	var env envelope
	var p loginPayload
	if protocol.StrictJSON(b, &env) != nil {
		return w, nil, true
	}
	payload, e := protocol.Decode(env.Payload, -1)
	if e != nil || protocol.StrictJSON(payload, &p) != nil {
		return w, nil, true
	}
	if _, e = protocol.Decode(p.Account, 16); e != nil {
		return w, nil, true
	}
	byAccount := rl.derive("login-account", []byte(p.Account))
	byPair := rl.derive("login-pair", []byte(p.Account), client[:])
	// Attempts are reserved before verification, so a parallel burst cannot overshoot
	// the budgets; anything that is not a 401 is refunded afterwards.
	if ok, wait := rl.loginC.allow(byPair, now); !ok {
		rateLimited(w, wait)
		return w, nil, false
	}
	// Recently successful pairs bypass only the account-wide window. Their pair
	// window and all client limits remain enforced. Unrecognized clients follow
	// precisely the same path for real accounts and decoys.
	reservedAccount := !rl.recognized(byPair, now)
	if reservedAccount {
		if ok, wait := rl.loginA.allow(byAccount, now); !ok {
			rl.loginC.refund(byPair, now)
			rateLimited(w, wait)
			return w, nil, false
		}
	}
	rec := &statusRecorder{ResponseWriter: w}
	return rec, func() {
		if rec.status != http.StatusUnauthorized {
			t := time.Now()
			rl.loginC.refund(byPair, t)
			if reservedAccount {
				rl.loginA.refund(byAccount, t)
			}
			if rec.status == http.StatusOK {
				rl.rememberSuccess(byPair, t)
			}
		}
	}, true
}
