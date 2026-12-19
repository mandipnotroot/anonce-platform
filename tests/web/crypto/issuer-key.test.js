// SPDX-License-Identifier: AGPL-3.0-only
import test from "node:test";
import assert from "node:assert/strict";
import { sha256 } from "@noble/hashes/sha2.js";
import { RSABSSA } from "@cloudflare/blindrsa-ts";
import { CryptoError } from "../../../web/js/crypto/index.js";
import { c, b64, spki } from "../helpers/crypto-fixtures.js";

test("creator-side issuer key validation accepts RSA-3072/e=65537 and rejects the rest", async () => {
  const good = { issuerKeyId: b64(sha256(spki)), issuerPublicKey: b64(spki) };
  assert.equal(await c.validateIssuerKey(good), true);
  // Key ID not bound to the SPKI.
  await assert.rejects(
    c.validateIssuerKey({ ...good, issuerKeyId: b64(new Uint8Array(32)) }),
    CryptoError,
  );
  // Malformed SPKI with a matching ID.
  const junk = new Uint8Array(64).fill(7);
  await assert.rejects(
    c.validateIssuerKey({
      issuerKeyId: b64(sha256(junk)),
      issuerPublicKey: b64(junk),
    }),
    CryptoError,
  );
  // Wrong modulus size with a matching ID.
  const small = await RSABSSA.SHA384.PSS.Randomized().generateKey({
    modulusLength: 2048,
    publicExponent: new Uint8Array([1, 0, 1]),
  });
  const smallSpki = new Uint8Array(
    await crypto.subtle.exportKey("spki", small.publicKey),
  );
  await assert.rejects(
    c.validateIssuerKey({
      issuerKeyId: b64(sha256(smallSpki)),
      issuerPublicKey: b64(smallSpki),
    }),
    CryptoError,
  );
});
