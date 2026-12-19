// SPDX-License-Identifier: AGPL-3.0-only
package protocol

import (
	"crypto/ecdh"
	"crypto/ed25519"
	"encoding/hex"
	"encoding/json"
	"flag"
	"os"
	"path/filepath"
	"reflect"
	"strconv"
	"testing"
)

// Shared Go/JS test vectors. Run `go test ./internal/protocol -run Vectors -update`
// to regenerate; inputs below are fixed, so output is deterministic. The
// committed files are the reference that both languages verify.
var update = flag.Bool("update", false, "rewrite testdata vectors")

func seq(n int, start byte) []byte {
	b := make([]byte, n)
	for i := range b {
		b[i] = start + byte(i)
	}
	return b
}
func hx(b []byte) string { return hex.EncodeToString(b) }

type ctxCase struct {
	Name    string   `json:"name"`
	Label   string   `json:"label"`
	Fields  []string `json:"fields_hex"`
	Encoded string   `json:"encoded_hex"`
}

func buildEncodingVector() map[string]any {
	cases := []struct {
		name, label string
		fields      [][]byte
	}{
		{"no fields", "x", nil},
		{"empty field", "empty", [][]byte{{}}},
		{"u64 max and text", "interop", [][]byte{{}, []byte("deployment"), U64(18446744073709551615)}},
		{"label with spaces", "a label with spaces", [][]byte{seq(3, 0), seq(300, 0)}},
		{"single byte", "x", [][]byte{{1}}},
	}
	out := []ctxCase{}
	for _, c := range cases {
		hf := []string{}
		for _, f := range c.fields {
			hf = append(hf, hx(f))
		}
		out = append(out, ctxCase{c.name, c.label, hf, hx(E(c.label, c.fields...))})
	}
	return map[string]any{"v": 1, "cases": out}
}

func buildChallengeVector() map[string]any {
	deployment, account, cid := seq(32, 0), seq(16, 0x40), seq(16, 0x60)
	nonce, payload := seq(32, 0x80), []byte(`{"request_id":"example"}`)
	seed := seq(32, 0xa0)
	origin, action := "https://anonce.test", "review-create"
	const epoch, expires = 5, 4102444800
	hash := Hash(payload)
	transcript := E("challenge", deployment, []byte(origin), account, cid, []byte(action), U64(epoch), hash, nonce, U64(expires))
	key := ed25519.NewKeyFromSeed(seed)
	return map[string]any{
		"v": 1, "deployment_id_hex": hx(deployment), "origin": origin, "account_id_hex": hx(account),
		"challenge_id_hex": hx(cid), "action": action, "credential_epoch": strconv.Itoa(epoch),
		"payload_hex": hx(payload), "payload_hash_hex": hx(hash), "nonce_hex": hx(nonce),
		"expires_at": strconv.Itoa(expires), "seed_hex": hx(seed),
		"public_key_hex": hx(key.Public().(ed25519.PublicKey)), "transcript_hex": hx(transcript),
		"signature_hex": hx(ed25519.Sign(key, transcript)),
	}
}

func buildAuthorizationVector() map[string]any {
	deployment, rid, dh, kid := seq(32, 0), seq(16, 0x10), seq(32, 0x20), seq(32, 0x40)
	serial, prefix32 := seq(32, 0x60), seq(32, 0x80)
	enc, ct := seq(32, 0xa0), seq(64, 0xc0)
	sig := seq(384, 0x11) // placeholder bytes; this vector fixes framing, not RSA validity
	authPrefix := E("authorization", deployment, rid, dh, kid, make([]byte, 32))
	token := E("authorization", deployment, rid, dh, kid, serial)
	prepared := append(append([]byte{}, prefix32...), token...)
	respHash, err := ResponseHash(deployment, rid, dh, kid, enc, ct)
	if err != nil {
		panic(err)
	}
	return map[string]any{
		"v": 1, "deployment_id_hex": hx(deployment), "review_id_hex": hx(rid), "descriptor_hash_hex": hx(dh),
		"issuer_key_id_hex": hx(kid), "serial_hex": hx(serial), "message_prefix_hex": hx(prefix32),
		"authorization_prefix_hex": hx(authPrefix), "authorization_message_hex": hx(token),
		"prepared_message_hex": hx(prepared), "token_hash_hex": hx(Hash(E("token", rid, kid, serial))),
		"signature_hex": hx(sig), "enc_hex": hx(enc), "ciphertext_hex": hx(ct),
		"submission_hash_hex": hx(Hash(E("submission", rid, kid, prepared, sig, enc, ct))),
		"response_hash_hex":   hx(respHash),
	}
}

func buildBindingVector() map[string]any {
	deployment, account := seq(32, 0), seq(16, 0x40)
	seed, encPriv := seq(32, 0x50), seq(32, 0x70)
	key := ed25519.NewKeyFromSeed(seed)
	pub := key.Public().(ed25519.PublicKey)
	x, err := ecdh.X25519().NewPrivateKey(encPriv)
	if err != nil {
		panic(err)
	}
	encPub := x.PublicKey().Bytes()
	msg := E("member-encryption-key", deployment, account, pub, encPub, U64(1))
	return map[string]any{
		"v": 1, "deployment_id_hex": hx(deployment), "account_id_hex": hx(account),
		"membership_seed_hex": hx(seed), "membership_public_key_hex": hx(pub),
		"encryption_private_key_hex": hx(encPriv), "encryption_public_key_hex": hx(encPub),
		"message_hex": hx(msg), "signature_hex": hx(ed25519.Sign(key, msg)),
	}
}

func buildTrustVector() map[string]any {
	deployment := seq(32, 0)
	der := seq(200, 0x30) // stand-in bytes; only SHA-256(DER) is consumed
	caHash := Hash(der)
	msg := E("trust-anchors-v1", deployment, caHash)
	return map[string]any{
		"v": 1, "deployment_id_hex": hx(deployment), "ca_der_hex": hx(der), "ca_sha256_hex": hx(caHash),
		"message_hex": hx(msg), "fingerprint": B64(Hash(msg)),
	}
}

func TestVectors(t *testing.T) {
	for name, build := range map[string]func() map[string]any{
		"encoding-context-v1.json":   buildEncodingVector,
		"challenge-v1.json":          buildChallengeVector,
		"authorization-v1.json":      buildAuthorizationVector,
		"member-key-binding-v1.json": buildBindingVector,
		"trust-fingerprint-v1.json":  buildTrustVector,
	} {
		t.Run(name, func(t *testing.T) {
			want, err := json.MarshalIndent(build(), "", "  ")
			if err != nil {
				t.Fatal(err)
			}
			want = append(want, '\n')
			path := filepath.Join("..", "..", "testdata", name)
			if *update {
				if err = os.WriteFile(path, want, 0o644); err != nil {
					t.Fatal(err)
				}
				return
			}
			got, err := os.ReadFile(path)
			if err != nil {
				t.Fatal(err)
			}
			var a, b any
			if json.Unmarshal(got, &a) != nil || json.Unmarshal(want, &b) != nil || !reflect.DeepEqual(a, b) {
				t.Fatalf("%s differs from the Go construction; run with -update if the change is intended", name)
			}
		})
	}
}
