// SPDX-License-Identifier: AGPL-3.0-only
package server

import (
	"context"
	"crypto/ed25519"
	"encoding/json"
	"errors"
	"github.com/jackc/pgx/v5/pgconn"
	"github.com/jackc/pgx/v5/pgxpool"
	"github.com/mandipnotroot/anonce-platform/db"
	"github.com/mandipnotroot/anonce-platform/internal/protocol"
	"io"
	"io/fs"
	"log"
	"maps"
	"net/http"
	"net/url"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"time"
)

type Config struct {
	DatabaseURL, AnonymousURL, Origin, KeyFile, WebDir, SourceURL, ReceiptTrustFile string
	Limits                                                                          protocol.Limits
}
type Server struct {
	member, anonymous                    *pgxpool.Pool
	cfg                                  Config
	master, deployment, caDER, receiptID []byte
	ca, receipt                          ed25519.PrivateKey
	receiptTrust                         protocol.ReceiptTrust
	cleanupWake                          chan struct{}
	limitOnce                            sync.Once
	rate                                 *rateLimits
}

// Only registered member operations may spend verified-session capacity.
func memberRateRoute(pattern string) bool {
	switch pattern {
	case "DELETE /api/member/session", "GET /api/member/me", "GET /api/member/vault",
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
		"GET /api/member/reviews/{id}/issuances/{request}", "GET /api/member/reviews/{id}/submissions":
		return true
	}
	return false
}

func sessionChallenge(action string) bool {
	switch action {
	case "vault-write", "password-change", "recovery-rotate", "credential-reset",
		"org-create", "member-add", "member-role", "invite-create", "invite-accept",
		"member-approve", "member-revoke", "certificate-renew", "review-create",
		"review-update", "review-delete", "review-publish", "review-publication-start", "review-publication-envelopes", "review-close", "issue":
		return true
	}
	return false
}

func New(ctx context.Context, c Config) (*Server, error) {
	c.Limits = c.Limits.Effective()
	if err := c.Limits.Validate(); err != nil {
		return nil, err
	}
	u, e := url.Parse(c.Origin)
	if e != nil || u.Scheme != "https" || u.Host == "" || u.Path != "" || u.RawQuery != "" || u.Fragment != "" {
		return nil, errors.New("ANONCE_ORIGIN must be an HTTPS origin")
	}
	if c.SourceURL == "" || c.AnonymousURL == "" || c.DatabaseURL == c.AnonymousURL {
		return nil, errors.New("source URL and distinct database URLs required")
	}
	master, e := readMasterKey(c.KeyFile)
	if e != nil {
		return nil, e
	}
	s := &Server{cfg: c, master: master, cleanupWake: make(chan struct{}, 1)}
	s.member, e = newPool(ctx, c.DatabaseURL, memberRuntimeParams)
	if e != nil {
		return nil, errors.New("invalid member database configuration")
	}
	fail := func(e error) (*Server, error) { s.Close(); return nil, e }
	var role string
	var super bool
	if e = s.member.QueryRow(ctx, "SELECT current_user,rolsuper FROM pg_roles WHERE rolname=current_user").Scan(&role, &super); e != nil {
		return fail(e)
	}
	if role != "anonce_member" || super {
		return fail(errors.New("member connection must use non-superuser anonce_member"))
	}
	if e = db.Init(ctx, s.member); e != nil {
		return fail(e)
	}
	s.anonymous, e = newPool(ctx, c.AnonymousURL, anonymousRuntimeParams)
	if e != nil {
		return fail(errors.New("invalid anonymous database configuration"))
	}
	if e = s.anonymous.QueryRow(ctx, "SELECT current_user,rolsuper FROM pg_roles WHERE rolname=current_user").Scan(&role, &super); e != nil {
		return fail(e)
	}
	if role != "anonce_anon" || super {
		return fail(errors.New("anonymous connection must use non-superuser anonce_anon"))
	}
	var access bool
	if e = s.anonymous.QueryRow(ctx, "SELECT has_schema_privilege(current_user,'member','USAGE')").Scan(&access); e != nil || access {
		return fail(errors.New("anonymous role can access member schema"))
	}
	if e = s.checkAnonymousGrants(ctx); e != nil {
		return fail(e)
	}
	if e = s.initKeys(ctx); e != nil {
		return fail(e)
	}
	if e = s.initReceiptTrust(); e != nil {
		return fail(e)
	}
	return s, nil
}

// Timeouts bound lock waits and abandoned transactions so one slow client cannot hold the pools.
var (
	memberRuntimeParams    = map[string]string{"statement_timeout": "15s", "lock_timeout": "5s", "idle_in_transaction_session_timeout": "15s"}
	anonymousRuntimeParams = map[string]string{"statement_timeout": "5s", "lock_timeout": "2s", "idle_in_transaction_session_timeout": "5s"}
)

func newPool(ctx context.Context, url string, params map[string]string) (*pgxpool.Pool, error) {
	cfg, e := pgxpool.ParseConfig(url)
	if e != nil {
		// The parse error can echo the URL, which carries credentials.
		return nil, errors.New("invalid database URL")
	}
	if cfg.ConnConfig.RuntimeParams == nil {
		cfg.ConnConfig.RuntimeParams = map[string]string{}
	}
	maps.Copy(cfg.ConnConfig.RuntimeParams, params)
	return pgxpool.NewWithConfig(ctx, cfg)
}

// anonymousReadable is the exact set of columns the anonymous role may read; it may write nothing.
var anonymousReadable = map[string]bool{
	"reviews.id": true, "reviews.issuer_key_id": true, "reviews.issuer_public": true, "reviews.descriptor": true,
	"reviews.descriptor_hash": true, "reviews.descriptor_signature": true, "reviews.state": true,
	"submissions.review_id": true, "submissions.issuer_key_id": true, "submissions.token_hash": true, "submissions.receipt": true,
}

// checkAnonymousGrants verifies every column of the anon schema against the contract
// instead of probing single columns, and that no write privilege exists.
func (s *Server) checkAnonymousGrants(ctx context.Context) error {
	rows, e := s.anonymous.Query(ctx, `SELECT c.relname||'.'||a.attname,
 has_column_privilege(current_user,c.oid,a.attnum,'SELECT'),
 has_column_privilege(current_user,c.oid,a.attnum,'INSERT,UPDATE,REFERENCES'),
 has_table_privilege(current_user,c.oid,'INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER')
 FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace JOIN pg_attribute a ON a.attrelid=c.oid
 WHERE n.nspname='anon' AND c.relkind IN ('r','p','v','m','f') AND a.attnum>0 AND NOT a.attisdropped`)
	if e != nil {
		return e
	}
	defer rows.Close()
	seen := map[string]bool{}
	for rows.Next() {
		var name string
		var read, write, tableWrite bool
		if e = rows.Scan(&name, &read, &write, &tableWrite); e != nil {
			return e
		}
		seen[name] = true
		if read != anonymousReadable[name] || write || tableWrite {
			return errors.New("anonymous role grants differ from the contract on anon." + name)
		}
	}
	if e = rows.Err(); e != nil {
		return e
	}
	for name := range anonymousReadable {
		if !seen[name] {
			return errors.New("anon." + name + " is missing")
		}
	}
	return nil
}
func (s *Server) Close() {
	if s.member != nil {
		s.member.Close()
	}
	if s.anonymous != nil {
		s.anonymous.Close()
	}
}
func write(w http.ResponseWriter, status int, v any) {
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(status)
	json.NewEncoder(w).Encode(v)
}

type problem struct {
	status int
	code   string
}

func (p problem) Error() string { return p.code }
func bad(code string) error     { return problem{400, code} }
func fail(w http.ResponseWriter, e error) {
	status, code := 500, "internal_error"
	if p, ok := errors.AsType[problem](e); ok {
		status, code = p.status, p.code
	}
	if pg, ok := errors.AsType[*pgconn.PgError](e); ok {
		switch pg.Code {
		case "23505":
			status, code = 409, "conflict"
			if pg.ConstraintName == "accounts_email_key" {
				code = "email_exists"
			}
		case "P0002":
			status, code = 404, "not_found"
		case "55000":
			status, code = 410, "closed"
		case "22023":
			status, code = 400, "invalid_submission"
		case "55P03", "57014", "25P03":
			// Lock, statement and idle-transaction timeouts mean the database is saturated.
			status, code = 503, "server_busy"
		}
	}
	if code == "server_busy" && w.Header().Get("Retry-After") == "" {
		w.Header().Set("Retry-After", "2")
	}
	write(w, status, map[string]any{"error": map[string]string{"code": code, "message": strings.ReplaceAll(code, "_", " ")}})
}

// recoverRequest turns a handler panic into a generic 500. Nothing about the
// request or the panic value is logged, because either may carry identifying data.
func recoverRequest(w http.ResponseWriter) {
	v := recover()
	if v == nil {
		return
	}
	if v == http.ErrAbortHandler {
		panic(v)
	}
	log.Print("request handler panic recovered")
	fail(w, problem{500, "internal_error"})
}
func body(r *http.Request, v any) error {
	b, e := io.ReadAll(r.Body)
	if e != nil {
		if _, ok := errors.AsType[*http.MaxBytesError](e); ok {
			return problem{413, "body_too_large"}
		}
		return bad("invalid_body")
	}
	if e = protocol.StrictJSON(b, v); e != nil {
		return bad("invalid_json")
	}
	return nil
}
func (s *Server) Handler() http.Handler {
	m := http.NewServeMux()
	m.HandleFunc("GET /healthz", func(w http.ResponseWriter, r *http.Request) { write(w, 200, map[string]string{"status": "ok"}) })
	m.HandleFunc("GET /readyz", func(w http.ResponseWriter, r *http.Request) {
		ctx, c := context.WithTimeout(r.Context(), 2*time.Second)
		defer c()
		if e := s.member.Ping(ctx); e != nil {
			fail(w, problem{503, "unavailable"})
			return
		}
		if e := s.anonymous.Ping(ctx); e != nil {
			fail(w, problem{503, "unavailable"})
			return
		}
		write(w, 200, map[string]string{"status": "ready"})
	})
	m.HandleFunc("GET /api/public/config", func(w http.ResponseWriter, r *http.Request) {
		write(w, 200, map[string]any{"v": 2, "deployment_id": protocol.B64(s.deployment), "origin": s.cfg.Origin, "ca_certificate": protocol.B64(s.caDER), "receipt_keys": s.receiptTrust.ReceiptKeys, "receipt_key_id": protocol.B64(s.receiptID), "source_url": s.cfg.SourceURL, "limits": s.cfg.Limits.Public()})
	})
	m.HandleFunc("GET /api/public/reviews/{id}", s.publicReview)
	m.HandleFunc("POST /api/anon/submissions", s.submit)
	m.HandleFunc("POST /api/anon/receipts/lookup", s.lookup)
	s.authRoutes(m)
	s.orgRoutes(m)
	s.reviewRoutes(m)
	m.HandleFunc("/api/", func(w http.ResponseWriter, r *http.Request) { fail(w, problem{404, "not_found"}) })
	m.HandleFunc("/", func(w http.ResponseWriter, r *http.Request) {
		if r.Method != "GET" && r.Method != "HEAD" {
			fail(w, problem{405, "method_not_allowed"})
			return
		}
		p := strings.TrimPrefix(filepath.Clean("/"+r.URL.Path), "/")
		if p == "" {
			p = "index.html"
		}
		if !fs.ValidPath(p) {
			http.NotFound(w, r)
			return
		}
		f := filepath.Join(s.cfg.WebDir, p)
		st, e := os.Stat(f)
		if e != nil || st.IsDir() {
			f = filepath.Join(s.cfg.WebDir, "index.html")
		}
		http.ServeFile(w, r, f)
	})
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		defer recoverRequest(w)
		w.Header().Set("Content-Security-Policy", "default-src 'self'; script-src 'self' 'wasm-unsafe-eval'; style-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'")
		w.Header().Set("X-Content-Type-Options", "nosniff")
		w.Header().Set("Referrer-Policy", "no-referrer")
		w.Header().Set("Cache-Control", "no-store")
		w.Header().Set("Permissions-Policy", "camera=(), microphone=(), geolocation=()")
		w.Header().Set("Strict-Transport-Security", "max-age=31536000")
		if strings.HasPrefix(r.URL.Path, "/api/") {
			next, done, ok := s.admit(w, r, m)
			if !ok {
				return
			}
			defer done()
			w = next
		}
		m.ServeHTTP(w, r)
	})
}
