// SPDX-License-Identifier: AGPL-3.0-only
package server

import (
	"crypto/ed25519"
	"crypto/hkdf"
	"crypto/hmac"
	"crypto/sha256"
	"encoding/json"
	"strconv"

	"github.com/mandipnotroot/anonce-platform/internal/protocol"
)

// Pre-sign-in endpoints answer for unknown accounts with deterministic decoys so
// that responses do not reveal whether an email or account ID is registered.
// Every decoy value derives from a dedicated HKDF-SHA-256 subkey of the server
// master key; the subkey and its labels are used for nothing else.
const (
	decoyKeyLabel  = "anonce/server/decoy-account/v1"
	decoySignLabel = "anonce/server/decoy-signature/v1"
)

// Browser-generated KDF parameters (web/js/app/vault.js kdf()).
const (
	decoyKDFVersion     = 19
	decoyKDFMemoryKiB   = 65536
	decoyKDFIterations  = 3
	decoyKDFParallelism = 1
	decoyKDFLength      = 32
)

type decoyAccount struct {
	ID           string
	Epoch        int64
	KDF          json.RawMessage
	RecoverySalt string
}

func (s *Server) decoyKey() []byte {
	k, e := hkdf.Key(sha256.New, s.master, s.deployment, decoyKeyLabel, 32)
	if e != nil {
		panic(e) // only possible for an invalid output length
	}
	return k
}

func decoyMAC(key []byte, label string, data []byte) []byte {
	m := hmac.New(sha256.New, key)
	m.Write(protocol.E(label, data))
	return m.Sum(nil)
}

// decoyEpoch derives a credential epoch from the account ID alone, so params and
// challenge agree. It decays geometrically: about 3/4 of IDs yield 1, 3/16 yield
// 2, and so on, capped at 5.
func (s *Server) decoyEpoch(accountID []byte) int64 {
	return decoyEpochFrom(s.decoyKey(), accountID)
}

func decoyEpochFrom(key, accountID []byte) int64 {
	bits := decoyMAC(key, "epoch", accountID)[0]
	epoch := int64(1)
	for i := 0; i < 4 && bits>>(2*i)&3 == 0; i++ {
		epoch++
	}
	return epoch
}

// decoy returns the stable fake account for a normalized email. The KDF JSON is
// emitted in PostgreSQL jsonb key order (length, then bytewise) with the exact
// parameters the browser generates, so it serializes like a stored account.
func (s *Server) decoy(email string) decoyAccount {
	key := s.decoyKey()
	id := decoyMAC(key, "account-id", []byte(email))[:16]
	salt := decoyMAC(key, "kdf-salt", []byte(email))[:16]
	recovery := decoyMAC(key, "recovery-salt", []byte(email))
	kd := `{"v":` + strconv.Itoa(decoyKDFVersion) + `,"salt":"` + protocol.B64(salt) + `","length":` + strconv.Itoa(decoyKDFLength) +
		`,"iterations":` + strconv.Itoa(decoyKDFIterations) + `,"memory_kib":` + strconv.Itoa(decoyKDFMemoryKiB) +
		`,"parallelism":` + strconv.Itoa(decoyKDFParallelism) + `}`
	return decoyAccount{ID: protocol.B64(id), Epoch: decoyEpochFrom(key, id), KDF: json.RawMessage(kd), RecoverySalt: protocol.B64(recovery)}
}

// decoyVerify performs a signature verification that always fails, so unknown
// accounts spend comparable work to a wrong signature on a real account.
func (s *Server) decoyVerify(sig string, msg []byte) {
	seed, e := hkdf.Key(sha256.New, s.master, s.deployment, decoySignLabel, ed25519.SeedSize)
	if e != nil {
		panic(e)
	}
	pub := ed25519.NewKeyFromSeed(seed).Public().(ed25519.PublicKey)
	_ = checkSig(pub, sig, msg)
}
