// SPDX-License-Identifier: AGPL-3.0-only
package server

import (
	"bytes"
	"crypto/ed25519"
	"crypto/rand"
	"crypto/x509"
	"crypto/x509/pkix"
	"encoding/hex"
	"encoding/json/jsontext"
	"encoding/json/v2"
	"flag"
	"math/big"
	"os"
	"strconv"
	"testing"
	"time"

	"github.com/mandipnotroot/anonce-platform/internal/protocol"
)

func caCert(t *testing.T, tmpl *x509.Certificate, pub ed25519.PublicKey, signer ed25519.PrivateKey) []byte {
	t.Helper()
	tmpl.SerialNumber = big.NewInt(1)
	tmpl.Subject = pkix.Name{CommonName: "fixture"}
	tmpl.NotBefore = time.Now().Add(-time.Hour)
	tmpl.NotAfter = time.Now().Add(time.Hour)
	der, err := x509.CreateCertificate(rand.Reader, tmpl, tmpl, pub, signer)
	if err != nil {
		t.Fatal(err)
	}
	return der
}

func TestCACertificateBinding(t *testing.T) {
	pub, key, _ := ed25519.GenerateKey(rand.Reader)
	otherPub, otherKey, _ := ed25519.GenerateKey(rand.Reader)
	good := func() *x509.Certificate {
		return &x509.Certificate{IsCA: true, BasicConstraintsValid: true, MaxPathLen: 0, MaxPathLenZero: true, KeyUsage: x509.KeyUsageCertSign}
	}
	der := caCert(t, good(), pub, key)
	if err := validateCACertificate(der, key); err != nil {
		t.Fatalf("valid CA rejected: %v", err)
	}
	c, _ := x509.ParseCertificate(der)
	if c.MaxPathLen != 0 || !c.MaxPathLenZero {
		t.Fatal("CA must carry pathlen 0")
	}
	notCA := good()
	notCA.IsCA, notCA.MaxPathLen, notCA.MaxPathLenZero = false, 0, false
	noSign := good()
	noSign.KeyUsage = x509.KeyUsageCRLSign
	noBasic := good()
	noBasic.BasicConstraintsValid = false
	for name, bad := range map[string][]byte{
		"cert for a different key":                  caCert(t, good(), otherPub, otherKey),
		"subject key differs, signed by sealed key": caCert(t, good(), otherPub, key),
		"not a CA":                    caCert(t, notCA, pub, key),
		"no certSign":                 caCert(t, noSign, pub, key),
		"basic constraints not valid": caCert(t, noBasic, pub, key),
		"garbage":                     []byte("not a certificate"),
		"empty":                       nil,
	} {
		t.Run(name, func(t *testing.T) {
			if err := validateCACertificate(bad, key); err == nil {
				t.Fatal("mismatched CA certificate accepted")
			}
		})
	}
}

var updateInviteVector = flag.Bool("update", false, "regenerate the synthetic invite-token vector")

func TestDeriveInviteTokenVector(t *testing.T) {
	const path = "../../testdata/invite-token-v1.json"
	type vector struct {
		License    string `json:"license"`
		V          int    `json:"v"`
		Master     string `json:"master_key_hex"`
		Deployment string `json:"deployment_id_hex"`
		Account    string `json:"account_id"`
		Request    string `json:"request_id"`
		Org        string `json:"org_id"`
		Expires    string `json:"expires_at"`
		Token      string `json:"token_hex"`
	}
	if *updateInviteVector {
		v := vector{
			License: "SPDX-License-Identifier: AGPL-3.0-only", V: 1,
			Master:     hex.EncodeToString(bytes.Repeat([]byte{0x31}, 32)),
			Deployment: hex.EncodeToString(bytes.Repeat([]byte{0x52}, 32)),
			Account:    protocol.B64(bytes.Repeat([]byte{0x11}, 16)),
			Request:    protocol.B64(bytes.Repeat([]byte{0x22}, 16)),
			Org:        protocol.B64(bytes.Repeat([]byte{0x33}, 16)),
			Expires:    "4102444800",
		}
		s := &Server{master: bytes.Repeat([]byte{0x31}, 32), deployment: bytes.Repeat([]byte{0x52}, 32)}
		token, err := s.inviteToken(v.Account, v.Request, v.Org, 4102444800)
		if err != nil {
			t.Fatal(err)
		}
		v.Token = hex.EncodeToString(token)
		data, err := json.Marshal(v, jsontext.WithIndent("  "))
		if err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(path, append(data, '\n'), 0644); err != nil {
			t.Fatal(err)
		}
	}
	data, err := os.ReadFile(path)
	if err != nil {
		t.Fatal(err)
	}
	var v vector
	if err := json.Unmarshal(data, &v); err != nil {
		t.Fatal(err)
	}
	decode := func(s string, n int) []byte {
		t.Helper()
		b, err := hex.DecodeString(s)
		if err != nil || len(b) != n {
			t.Fatalf("invalid vector hex (want %d bytes): %v", n, err)
		}
		return b
	}
	if v.V != 1 {
		t.Fatal("invalid vector version")
	}
	s := &Server{master: decode(v.Master, 32), deployment: decode(v.Deployment, 32)}
	want := decode(v.Token, 32)
	expiry, err := strconv.ParseInt(v.Expires, 10, 64)
	if err != nil {
		t.Fatal(err)
	}
	for range 2 {
		got, err := s.inviteToken(v.Account, v.Request, v.Org, expiry)
		if err != nil || !bytes.Equal(got, want) {
			t.Fatalf("inviteToken vector mismatch: %x (%v)", got, err)
		}
	}
	a, err := protocol.Decode(v.Account, 16)
	if err != nil {
		t.Fatal(err)
	}
	q, err := protocol.Decode(v.Request, 16)
	if err != nil {
		t.Fatal(err)
	}
	o, err := protocol.Decode(v.Org, 16)
	if err != nil {
		t.Fatal(err)
	}
	got, err := s.deriveSecret(protocol.E("invite-token-v1", a, q, o, protocol.U64(uint64(expiry))), 32)
	if err != nil || !bytes.Equal(got, want) {
		t.Fatalf("deriveSecret vector mismatch: %x (%v)", got, err)
	}
	for name, args := range map[string]struct {
		account, request, org string
		expiry                int64
	}{
		"account": {v.Request, v.Request, v.Org, expiry},
		"request": {v.Account, v.Account, v.Org, expiry},
		"org":     {v.Account, v.Request, v.Account, expiry},
		"expiry":  {v.Account, v.Request, v.Org, expiry + 1},
	} {
		t.Run(name, func(t *testing.T) {
			got, err := s.inviteToken(args.account, args.request, args.org, args.expiry)
			if err != nil || bytes.Equal(got, want) {
				t.Fatalf("changed %s did not produce a distinct token: %v", name, err)
			}
		})
	}
}
