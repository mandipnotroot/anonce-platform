// SPDX-License-Identifier: AGPL-3.0-only
package protocol

import "testing"

func TestLimitsFromEnv(t *testing.T) {
	l, err := LimitsFromEnv(func(string) (string, bool) { return "", false })
	if err != nil || l != Defaults() {
		t.Fatalf("defaults: %v %v", l, err)
	}
	for _, name := range []string{"ANONCE_MAX_QUESTIONS", "ANONCE_MAX_REVIEW_BYTES", "ANONCE_MAX_DESCRIPTION_BYTES", "ANONCE_MAX_RESPONSE_BYTES"} {
		for _, raw := range []string{"", "abc", "0", "-1", "999999999999999999999999", "1048577"} {
			_, err := LimitsFromEnv(func(key string) (string, bool) { return raw, key == name })
			if err == nil {
				t.Errorf("%s=%q accepted", name, raw)
			}
		}
	}
	settings := map[string]string{"ANONCE_MAX_QUESTIONS": "1", "ANONCE_MAX_REVIEW_BYTES": "1024", "ANONCE_MAX_DESCRIPTION_BYTES": "1", "ANONCE_MAX_RESPONSE_BYTES": "4096"}
	l, err = LimitsFromEnv(func(k string) (string, bool) { v, ok := settings[k]; return v, ok })
	if err != nil || l != (Limits{1, 1024, 1, 4096}) {
		t.Fatalf("minimum: %v %v", l, err)
	}
	for _, raw := range []string{"1024", "4095", "4097", "100000", "524289"} {
		settings["ANONCE_MAX_RESPONSE_BYTES"] = raw
		if _, err := LimitsFromEnv(func(k string) (string, bool) { v, ok := settings[k]; return v, ok }); err == nil {
			t.Errorf("max_response_bytes=%s accepted outside padding classes", raw)
		}
	}
	settings["ANONCE_MAX_RESPONSE_BYTES"] = "262144"
	if _, err := LimitsFromEnv(func(k string) (string, bool) { v, ok := settings[k]; return v, ok }); err != nil {
		t.Fatalf("class value rejected: %v", err)
	}
	settings["ANONCE_MAX_DESCRIPTION_BYTES"] = "1025"
	if _, err := LimitsFromEnv(func(k string) (string, bool) { v, ok := settings[k]; return v, ok }); err == nil {
		t.Fatal("description exceeds review")
	}
}

func TestResponsePaddedSize(t *testing.T) {
	for _, c := range []struct {
		size, limit, want int
		ok                bool
	}{
		{1, 524288, 4096, true}, {4096, 524288, 4096, true}, {4097, 524288, 16384, true},
		{65537, 524288, 262144, true}, {262145, 524288, 524288, true},
		{4097, 4096, 16384, false}, {300000, 262144, 524288, false}, {524289, 524288, 0, false},
	} {
		got, ok := ResponsePaddedSize(c.size, c.limit)
		if got != c.want || ok != c.ok {
			t.Errorf("size %d limit %d: got %d %v", c.size, c.limit, got, ok)
		}
	}
}
