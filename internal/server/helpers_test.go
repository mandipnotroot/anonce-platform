// SPDX-License-Identifier: AGPL-3.0-only
package server

import "github.com/mandipnotroot/anonce-platform/internal/protocol"

// mustDecode decodes canonical base64url test fixtures and panics on malformed input.
func mustDecode(s string) []byte {
	b, err := protocol.Decode(s, -1)
	if err != nil {
		panic(err)
	}
	return b
}
