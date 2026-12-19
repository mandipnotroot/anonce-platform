// SPDX-License-Identifier: AGPL-3.0-only
package protocol

import (
	"bytes"
	"crypto/rand"
	"crypto/sha256"
	"encoding/base64"
	"encoding/binary"
	"encoding/json"
	"errors"
	"io"
	"reflect"
	"strings"
	"unicode/utf8"
)

var Encoding = base64.RawURLEncoding.Strict()

func B64(b []byte) string { return Encoding.EncodeToString(b) }
func Decode(s string, n int) ([]byte, error) {
	b, e := Encoding.DecodeString(s)
	if e != nil || B64(b) != s || (n >= 0 && len(b) != n) {
		return nil, errors.New("invalid canonical base64url")
	}
	return b, nil
}
func Random(n int) []byte {
	b := make([]byte, n)
	if _, e := rand.Read(b); e != nil {
		panic(e)
	}
	return b
}
func ID() string           { return B64(Random(16)) }
func U64(n uint64) []byte  { return binary.BigEndian.AppendUint64(nil, n) }
func Hash(b []byte) []byte { h := sha256.Sum256(b); return h[:] }
func E(label string, fields ...[]byte) []byte {
	b := append([]byte("ANONCE"), 1)
	b = binary.BigEndian.AppendUint16(b, uint16(len(label)))
	b = append(b, label...)
	b = binary.BigEndian.AppendUint16(b, uint16(len(fields)))
	for _, f := range fields {
		b = binary.BigEndian.AppendUint32(b, uint32(len(f)))
		b = append(b, f...)
	}
	return b
}

// StrictJSON rejects invalid UTF-8, duplicate keys at every depth, object keys
// that match a destination field only case-insensitively, unknown fields and
// trailing values, so Go and browser parsers accept the same documents.
func StrictJSON(b []byte, v any) error {
	if !utf8.Valid(b) {
		return errors.New("invalid UTF-8")
	}
	d := json.NewDecoder(bytes.NewReader(b))
	if err := walk(d); err != nil {
		return err
	}
	if _, err := d.Token(); err != io.EOF {
		return errors.New("trailing JSON")
	}
	d = json.NewDecoder(bytes.NewReader(b))
	d.DisallowUnknownFields()
	if err := d.Decode(v); err != nil {
		return err
	}
	var tree any
	if err := json.Unmarshal(b, &tree); err != nil {
		return err
	}
	return exactCase(tree, reflect.TypeOf(v))
}

var unmarshalerType = reflect.TypeFor[json.Unmarshaler]()

// fieldNames returns the exact JSON names encoding/json would bind in t,
// flattening untagged embedded structs.
func fieldNames(t reflect.Type, into map[string]reflect.Type) {
	for f := range t.Fields() {
		tag, hasTag := f.Tag.Lookup("json")
		name, _, _ := strings.Cut(tag, ",")
		if tag == "-" {
			continue
		}
		if f.Anonymous && name == "" {
			ft := f.Type
			if ft.Kind() == reflect.Pointer {
				ft = ft.Elem()
			}
			if ft.Kind() == reflect.Struct {
				fieldNames(ft, into)
				continue
			}
		}
		if !f.IsExported() {
			continue
		}
		if !hasTag || name == "" {
			name = f.Name
		}
		into[name] = f.Type
	}
}

// exactCase verifies every object key equals a destination field name exactly.
func exactCase(v any, t reflect.Type) error {
	for t.Kind() == reflect.Pointer {
		t = t.Elem()
	}
	if t.Implements(unmarshalerType) || reflect.PointerTo(t).Implements(unmarshalerType) {
		return nil
	}
	switch x := v.(type) {
	case map[string]any:
		switch t.Kind() {
		case reflect.Struct:
			names := map[string]reflect.Type{}
			fieldNames(t, names)
			for k, child := range x {
				ft, ok := names[k]
				if !ok {
					return errors.New("unknown or case-variant JSON key")
				}
				if err := exactCase(child, ft); err != nil {
					return err
				}
			}
		case reflect.Map:
			for _, child := range x {
				if err := exactCase(child, t.Elem()); err != nil {
					return err
				}
			}
		}
	case []any:
		if t.Kind() == reflect.Slice || t.Kind() == reflect.Array {
			for _, child := range x {
				if err := exactCase(child, t.Elem()); err != nil {
					return err
				}
			}
		}
	}
	return nil
}
func walk(d *json.Decoder) error {
	t, e := d.Token()
	if e != nil {
		return e
	}
	delim, ok := t.(json.Delim)
	if !ok {
		return nil
	}
	switch delim {
	case '{':
		seen := map[string]bool{}
		for d.More() {
			k, e := d.Token()
			if e != nil {
				return e
			}
			s, ok := k.(string)
			if !ok || seen[s] {
				return errors.New("duplicate JSON key")
			}
			seen[s] = true
			if e = walk(d); e != nil {
				return e
			}
		}
	case '[':
		for d.More() {
			if e = walk(d); e != nil {
				return e
			}
		}
	default:
		return errors.New("invalid JSON")
	}
	_, e = d.Token()
	return e
}
