// SPDX-License-Identifier: AGPL-3.0-only
package main

import (
	"context"
	"errors"
	"github.com/mandipnotroot/anonce-platform/internal/protocol"
	"github.com/mandipnotroot/anonce-platform/internal/server"
	"io"
	"log"
	"net/http"
	"os"
	"os/signal"
	"strings"
	"syscall"
	"time"
)

func main() {
	if e := run(); e != nil {
		log.Print("anonce failed: ", e)
		os.Exit(1)
	}
}
func run() error {
	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer stop()
	limits, e := protocol.LimitsFromEnv(os.LookupEnv)
	if e != nil {
		return e
	}
	databaseURL, e := secretEnv(os.LookupEnv, "DATABASE_URL")
	if e != nil {
		return e
	}
	anonymousURL, e := secretEnv(os.LookupEnv, "ANON_DATABASE_URL")
	if e != nil {
		return e
	}
	s, e := server.New(ctx, server.Config{Limits: limits, DatabaseURL: databaseURL, AnonymousURL: anonymousURL, Origin: os.Getenv("ANONCE_ORIGIN"), KeyFile: os.Getenv("ANONCE_KEY_FILE"), WebDir: os.Getenv("ANONCE_WEB_DIR"), SourceURL: os.Getenv("ANONCE_SOURCE_URL"), ReceiptTrustFile: os.Getenv("ANONCE_RECEIPT_TRUST_FILE")})
	if e != nil {
		return e
	}
	defer s.Close()
	// Deferred after Close so the worker finishes before the pools are closed.
	defer s.StartCleanup(ctx)()
	addr := os.Getenv("ANONCE_ADDR")
	if addr == "" {
		addr = ":8080"
	}
	h := &http.Server{Addr: addr, Handler: s.Handler(), ReadHeaderTimeout: 5 * time.Second, ReadTimeout: 30 * time.Second, WriteTimeout: 30 * time.Second, IdleTimeout: 60 * time.Second, MaxHeaderBytes: 16384, ErrorLog: log.New(genericLog{}, "", 0)}
	done := make(chan error, 1)
	go func() { done <- h.ListenAndServe() }()
	select {
	case e = <-done:
		if e == http.ErrServerClosed {
			return nil
		}
		return e
	case <-ctx.Done():
		c, cancel := context.WithTimeout(context.Background(), 15*time.Second)
		defer cancel()
		return shutdownHTTP(c, h)
	}
}

// genericLog replaces net/http's error log. Its messages can carry remote
// addresses and request details, so only a fixed line is written.
type genericLog struct{}

func (genericLog) Write(p []byte) (int, error) {
	log.Print("http server error (details omitted)")
	return len(p), nil
}

const maxSecretFileBytes = 4096

// secretEnv returns NAME, or the contents of the file named by NAME_FILE.
// Setting both is an error. File contents must be a regular file of at most
// 4096 bytes; one trailing newline is removed.
func secretEnv(lookup func(string) (string, bool), name string) (string, error) {
	value, plain := lookup(name)
	path, file := lookup(name + "_FILE")
	switch {
	case plain && file:
		return "", errors.New(name + " and " + name + "_FILE are mutually exclusive")
	case !file:
		return value, nil
	case path == "":
		return "", errors.New(name + "_FILE is empty")
	}
	f, e := os.Open(path)
	if e != nil {
		return "", errors.New(name + "_FILE cannot be opened")
	}
	defer f.Close()
	st, e := f.Stat()
	if e != nil || !st.Mode().IsRegular() {
		return "", errors.New(name + "_FILE must be a regular file")
	}
	b, e := io.ReadAll(io.LimitReader(f, maxSecretFileBytes+1))
	if e != nil {
		return "", errors.New(name + "_FILE cannot be read")
	}
	if len(b) > maxSecretFileBytes {
		return "", errors.New(name + "_FILE exceeds 4096 bytes")
	}
	v := strings.TrimSuffix(string(b), "\n")
	if v == "" {
		return "", errors.New(name + "_FILE is empty")
	}
	return v, nil
}

func shutdownHTTP(ctx context.Context, h *http.Server) error {
	if err := h.Shutdown(ctx); err != nil {
		// Close active connections before the caller closes the database pools.
		_ = h.Close()
		return err
	}
	return nil
}
