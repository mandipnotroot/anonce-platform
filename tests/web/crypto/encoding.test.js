// SPDX-License-Identifier: AGPL-3.0-only
import test from "node:test";
import assert from "node:assert/strict";
import {
  CryptoError,
  toBase64url,
  fromBase64url,
} from "../../../web/js/crypto/index.js";
import { sha256 } from "@noble/hashes/sha2.js";
import { c, bytes } from "../helpers/crypto-fixtures.js";

test("base64url is unpadded and canonical", () => {
  const bytes = new Uint8Array([0, 255, 254, 128]);
  assert.equal(toBase64url(bytes), "AP_-gA");
  assert.deepEqual(fromBase64url("AP_-gA"), bytes);
  assert.deepEqual(fromBase64url(""), new Uint8Array());
  for (const input of ["A", "AB", "AB==", "a+b/", "AA\n", " AA", null]) {
    assert.throws(() => fromBase64url(input), CryptoError);
  }
});

test("framing exact lengths and unsigned integers", () => {
  assert.equal(
    Buffer.from(c.encodeContext("x", [new Uint8Array([2])])).toString("hex"),
    "414e4f4e43450100017800010000000102",
  );
  assert.equal(
    Buffer.from(c.u64be("18446744073709551615")).toString("hex"),
    "ffffffffffffffff",
  );
  for (const n of ["01", "-1", "18446744073709551616", 1.5])
    assert.throws(() => c.u64be(n), CryptoError);
});

test("hashBytes is SHA-256 over exact bytes and rejects non-byte input", async () => {
  const input = new Uint8Array([1, 2, 3]);
  assert.deepEqual(await c.hashBytes(input), sha256(input));
  await assert.rejects(c.hashBytes("text"), CryptoError);
});
