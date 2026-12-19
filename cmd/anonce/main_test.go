// SPDX-License-Identifier: AGPL-3.0-only
package main

import (
	"bytes"
	"context"
	"errors"
	"log"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

func TestShutdownHTTPClosesActiveConnectionsOnDeadline(t *testing.T) {
	started := make(chan struct{})
	canceled := make(chan struct{})
	release := make(chan struct{})
	h := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		close(started)
		select {
		case <-r.Context().Done():
			close(canceled)
		case <-release:
		}
	}))
	defer h.Close()
	defer close(release)

	requestDone := make(chan error, 1)
	go func() {
		response, err := h.Client().Get(h.URL)
		if err == nil {
			response.Body.Close()
		}
		requestDone <- err
	}()
	select {
	case <-started:
	case <-time.After(5 * time.Second):
		t.Fatal("handler did not start")
	}

	// An expired deadline makes the shutdown failure deterministic without sleeping.
	ctx, cancel := context.WithDeadline(context.Background(), time.Now().Add(-time.Second))
	defer cancel()
	if err := shutdownHTTP(ctx, h.Config); !errors.Is(err, context.DeadlineExceeded) {
		t.Fatalf("shutdown error = %v, want context.DeadlineExceeded", err)
	}
	select {
	case <-canceled:
	case <-time.After(5 * time.Second):
		t.Fatal("forced close did not cancel the active request")
	}
	select {
	case err := <-requestDone:
		if err == nil {
			t.Fatal("active request unexpectedly succeeded")
		}
	case <-time.After(5 * time.Second):
		t.Fatal("forced close did not terminate the client request")
	}
}

func TestShutdownHTTPGraceful(t *testing.T) {
	h := httptest.NewServer(http.HandlerFunc(func(http.ResponseWriter, *http.Request) {}))
	defer h.Close()
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	if err := shutdownHTTP(ctx, h.Config); err != nil {
		t.Fatalf("shutdown error = %v", err)
	}
}

func lookupFrom(m map[string]string) func(string) (string, bool) {
	return func(k string) (string, bool) { v, ok := m[k]; return v, ok }
}

func TestSecretEnv(t *testing.T) {
	dir := t.TempDir()
	write := func(name, content string) string {
		p := filepath.Join(dir, name)
		if err := os.WriteFile(p, []byte(content), 0o600); err != nil {
			t.Fatal(err)
		}
		return p
	}
	ok := write("ok", "postgres://u:p@h/db\n")
	for _, tc := range []struct {
		name string
		env  map[string]string
		want string
		fail bool
	}{
		{"plain", map[string]string{"X": "plain"}, "plain", false},
		{"unset", map[string]string{}, "", false},
		{"file", map[string]string{"X_FILE": ok}, "postgres://u:p@h/db", false},
		{"one newline only", map[string]string{"X_FILE": write("two", "v\n\n")}, "v\n", false},
		{"no newline", map[string]string{"X_FILE": write("raw", "v")}, "v", false},
		{"both", map[string]string{"X": "a", "X_FILE": ok}, "", true},
		{"both empty plain", map[string]string{"X": "", "X_FILE": ok}, "", true},
		{"empty path", map[string]string{"X_FILE": ""}, "", true},
		{"missing", map[string]string{"X_FILE": filepath.Join(dir, "missing")}, "", true},
		{"directory", map[string]string{"X_FILE": dir}, "", true},
		{"empty file", map[string]string{"X_FILE": write("empty", "\n")}, "", true},
		{"too large", map[string]string{"X_FILE": write("big", strings.Repeat("a", 4097))}, "", true},
		{"max size", map[string]string{"X_FILE": write("max", strings.Repeat("a", 4096))}, strings.Repeat("a", 4096), false},
	} {
		t.Run(tc.name, func(t *testing.T) {
			got, err := secretEnv(lookupFrom(tc.env), "X")
			if (err != nil) != tc.fail || got != tc.want {
				t.Fatalf("got %q, %v", got, err)
			}
			if err != nil && strings.Contains(err.Error(), "postgres://") {
				t.Fatal("error leaks the secret")
			}
		})
	}
}

func TestGenericLogOmitsDetails(t *testing.T) {
	var out bytes.Buffer
	log.SetOutput(&out)
	defer log.SetOutput(os.Stderr)
	l := log.New(genericLog{}, "", 0)
	l.Printf("http: panic serving %s: %v", "203.0.113.9:4444", "user@example.test")
	if got := out.String(); strings.Contains(got, "203.0.113") || strings.Contains(got, "example.test") || got == "" {
		t.Fatalf("log %q", got)
	}
}
