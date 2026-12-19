// SPDX-License-Identifier: AGPL-3.0-only
import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import {
  trustFingerprintOf,
  groupFingerprint,
} from "../../../web/js/app/session.js";

const vector = JSON.parse(
  await readFile(
    new URL("../../../testdata/trust-fingerprint-v1.json", import.meta.url),
    "utf8",
  ),
);
const fromHex = (hex) => Uint8Array.from(Buffer.from(hex, "hex"));

test("trust fingerprint matches the shared vector", async () => {
  assert.equal(
    await trustFingerprintOf(
      fromHex(vector.deployment_id_hex),
      fromHex(vector.ca_sha256_hex),
    ),
    vector.fingerprint,
  );
});

test("fingerprints are grouped in fours for reading", () => {
  assert.equal(groupFingerprint("abcdefghij"), "abcd efgh ij");
  assert.equal(groupFingerprint(""), "");
});
