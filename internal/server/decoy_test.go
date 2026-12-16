// SPDX-License-Identifier: AGPL-3.0-only
package server

import (
	"bytes"
	"crypto/ed25519"
	"crypto/rand"
	"encoding/json"
	"net/http/httptest"
	"slices"
	"strconv"
	"testing"

	"github.com/mandipnotroot/anonce-platform/internal/protocol"
)

func decoyServer(master byte) *Server {
	return &Server{master: bytes.Repeat([]byte{master}, 32), deployment: bytes.Repeat([]byte{0x52}, 32)}
}

// kdfKeys returns the key order of password_kdf as serialized in a params body.
func kdfKeys(t *testing.T, body []byte) []string {
	t.Helper()
	var v struct {
		KDF json.RawMessage `json:"password_kdf"`
	}
	if err := json.Unmarshal(body, &v); err != nil {
		t.Fatal(err)
	}
	d := json.NewDecoder(bytes.NewReader(v.KDF))
	var keys []string
	// Flat object: after the opening brace, tokens alternate key, scalar value.
	if _, err := d.Token(); err != nil {
		t.Fatal(err)
	}
	for d.More() {
		k, err := d.Token()
		if err != nil {
			t.Fatal(err)
		}
		keys = append(keys, k.(string))
		if _, err = d.Token(); err != nil {
			t.Fatal(err)
		}
	}
	return keys
}

func TestDecoyDeterministicAndBound(t *testing.T) {
	a, again := decoyServer(0x41), decoyServer(0x41)
	d := a.decoy("someone@example.test")
	if d2 := again.decoy("someone@example.test"); d2.ID != d.ID || d2.RecoverySalt != d.RecoverySalt || !bytes.Equal(d2.KDF, d.KDF) || d2.Epoch != d.Epoch {
		t.Fatal("decoy is not stable across instances with the same key")
	}
	if o := a.decoy("other@example.test"); o.ID == d.ID || o.RecoverySalt == d.RecoverySalt || bytes.Equal(o.KDF, d.KDF) {
		t.Fatal("decoy does not depend on email")
	}
	if o := decoyServer(0x42).decoy("someone@example.test"); o.ID == d.ID || o.RecoverySalt == d.RecoverySalt || bytes.Equal(o.KDF, d.KDF) {
		t.Fatal("decoy does not depend on server key")
	}
	if d.ID == d.RecoverySalt || len(d.ID) != len(protocol.ID()) || len(d.RecoverySalt) != len(protocol.B64(protocol.Random(32))) {
		t.Fatal("decoy field encodings differ from real accounts")
	}
	var kd kdf
	if err := json.Unmarshal(d.KDF, &kd); err != nil || kd.V != 19 || kd.Memory != 65536 || kd.Iterations != 3 || kd.Parallelism != 1 || kd.Length != 32 || len(kd.Salt) != len(protocol.B64(protocol.Random(16))) {
		t.Fatalf("decoy KDF parameters differ from the browser's: %s %v", d.KDF, err)
	}
	want := []string{"v", "salt", "length", "iterations", "memory_kib", "parallelism"} // jsonb order
	if got := kdfKeys(t, mustJSON(t, map[string]any{"password_kdf": d.KDF})); !slices.Equal(got, want) {
		t.Fatalf("key order %v want %v", got, want)
	}
}

func TestDecoyEpochDistribution(t *testing.T) {
	s := decoyServer(0x43)
	counts := map[int64]int{}
	for range 4000 {
		id := protocol.Random(16)
		e := s.decoyEpoch(id)
		if e != s.decoyEpoch(id) {
			t.Fatal("epoch not deterministic")
		}
		counts[e]++
	}
	if counts[1] < 2600 || counts[1] > 3400 || counts[2] == 0 || counts[3] == 0 {
		t.Fatalf("unexpected epoch distribution: %v", counts)
	}
	for e := range counts {
		if e < 1 || e > 5 {
			t.Fatalf("epoch out of range: %d", e)
		}
	}
}

func mustJSON(t *testing.T, v any) []byte {
	t.Helper()
	b, err := json.Marshal(v)
	if err != nil {
		t.Fatal(err)
	}
	return b
}

func TestIntegrationUnknownAccountIndistinguishable(t *testing.T) {
	s := testServer(t)
	h := s.Handler()
	real := newUser(t, s, h)
	var email string
	if err := s.member.QueryRow(t.Context(), "SELECT email FROM member.accounts WHERE id=$1", real.id).Scan(&email); err != nil {
		t.Fatal(err)
	}
	post := func(path string, v any) *httptest.ResponseRecorder { return request(h, "POST", path, v, nil) }
	known := post("/api/member/auth/params", map[string]string{"email": email})
	unknownEmail := "nobody-" + protocol.ID() + "@example.test"
	unknown := post("/api/member/auth/params", map[string]string{"email": unknownEmail})
	kv, uv := result(t, known, 200), result(t, unknown, 200)
	if len(kv) != len(uv) {
		t.Fatalf("shape differs: %s vs %s", known.Body, unknown.Body)
	}
	for k, v := range kv {
		if _, ok := uv[k]; !ok {
			t.Fatalf("missing %s", k)
		}
		if k != "password_kdf" && len(v.(string)) != len(uv[k].(string)) {
			t.Fatalf("length of %s differs", k)
		}
	}
	if !slices.Equal(kdfKeys(t, known.Body.Bytes()), kdfKeys(t, unknown.Body.Bytes())) || len(kdfKeys(t, known.Body.Bytes())) != 6 {
		t.Fatalf("password_kdf serialization differs: %s vs %s", known.Body, unknown.Body)
	}
	// Stable for the same email, and the same across a second instance with the same key.
	if again := post("/api/member/auth/params", map[string]string{"email": unknownEmail}); again.Body.String() != unknown.Body.String() {
		t.Fatal("decoy params changed between requests")
	}
	if other := testServer(t).Handler(); request(other, "POST", "/api/member/auth/params", map[string]string{"email": unknownEmail}, nil).Body.String() != unknown.Body.String() {
		t.Fatal("decoy params differ across instances with the same key")
	}
	if post("/api/member/auth/params", map[string]string{"email": " " + unknownEmail + " "}).Body.String() != unknown.Body.String() {
		t.Fatal("decoy ignores email normalization")
	}

	for _, method := range []string{"login-password", "login-recovery"} {
		t.Run(method, func(t *testing.T) {
			_, pw, _ := ed25519.GenerateKey(rand.Reader)
			_, re, _ := ed25519.GenerateKey(rand.Reader)
			_, mp, _ := ed25519.GenerateKey(rand.Reader)
			ghost := &testUser{id: uv["account_id"].(string), pw: pw, re: re, member: mp}
			// A wrong signature on a real account: right account, unrelated keys.
			wrong := &testUser{id: real.id, pw: pw, re: re, member: mp}
			var codes []int
			var bodies []string
			for _, u := range []*testUser{wrong, ghost} {
				c := post("/api/member/challenges", map[string]string{"account_id": u.id, "action": method, "payload_hash": protocol.B64(protocol.Hash([]byte("x")))})
				cv := result(t, c, 200)
				if u == ghost && cv["credential_epoch"] != uv["credential_epoch"] {
					t.Fatalf("challenge epoch %v disagrees with params %v", cv["credential_epoch"], uv["credential_epoch"])
				}
				p := map[string]string{"request_id": protocol.ID(), "account_id": u.id, "method": method}
				w := post("/api/member/session", signed(t, s, h, u, method, p, true))
				codes, bodies = append(codes, w.Code), append(bodies, w.Body.String())
			}
			if codes[0] != 401 || codes[1] != 401 || bodies[0] != bodies[1] {
				t.Fatalf("unknown vs wrong signature differ: %v %q", codes, bodies)
			}
		})
	}

	// An unknown id that never went through params gets the id-derived epoch.
	id := protocol.ID()
	c := result(t, post("/api/member/challenges", map[string]string{"account_id": id, "action": "login-password", "payload_hash": protocol.B64(protocol.Hash([]byte("y")))}), 200)
	if c["credential_epoch"] != strconv.FormatInt(s.decoyEpoch(mustDecode(id)), 10) {
		t.Fatalf("unexpected decoy epoch %v", c["credential_epoch"])
	}
	// A real login still works.
	loginUser(t, s, h, real, "login-recovery")
}
