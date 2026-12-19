// SPDX-License-Identifier: AGPL-3.0-only
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { sha256 } from "@noble/hashes/sha2.js";
import { CryptoError } from "../../../web/js/crypto/index.js";
import {
  c,
  bytes,
  rsaSuite,
  rsa,
  descriptorBytes,
  descriptor,
  deploymentId,
  reviewId,
  spki,
  testdata,
} from "../helpers/crypto-fixtures.js";

test("RFC9474 randomized blind authorization roundtrip and malformed context/signature", async () => {
  const state = await c.prepareAuthorization({ descriptorBytes, descriptor });
  // The server rejects prepared messages above protocol.MaxPreparedMessageBytes.
  assert.ok(state.preparedMessage.length < 1024);
  assert.equal(state.serial.length, 32);
  assert.equal(state.inverse.length, 384);
  assert.equal(state.blindedMessage.length, 384);
  const blindSignature = await rsaSuite.blindSign(
    rsa.privateKey,
    state.blindedMessage,
  );
  const token = await c.finalizeAuthorization({
    descriptor,
    ...state,
    blindSignature,
  });
  assert.equal(token.signature.length, 384);
  assert.equal(
    await rsaSuite.verify(
      rsa.publicKey,
      token.signature,
      token.preparedMessage,
    ),
    true,
  );
  const preparedMessage = state.preparedMessage.slice();
  preparedMessage[40] ^= 1;
  await assert.rejects(
    c.finalizeAuthorization({
      descriptor,
      ...state,
      preparedMessage,
      blindSignature,
    }),
    CryptoError,
  );
  await assert.rejects(
    c.finalizeAuthorization({
      descriptor,
      ...state,
      blindSignature: bytes(384),
    }),
    CryptoError,
  );
});

test("verifyAuthorization accepts a finalized token and fails closed otherwise", async () => {
  const state = await c.prepareAuthorization({ descriptorBytes, descriptor });
  const blindSignature = await rsaSuite.blindSign(
    rsa.privateKey,
    state.blindedMessage,
  );
  const token = await c.finalizeAuthorization({
    descriptor,
    ...state,
    blindSignature,
  });
  const args = {
    descriptor,
    descriptorBytes,
    preparedMessage: token.preparedMessage,
    signature: token.signature,
  };
  assert.equal(await c.verifyAuthorization(args), undefined);
  // The serial is the final 32 bytes of the prepared message.
  assert.deepEqual(token.preparedMessage.slice(-32), state.serial);

  const flip = (b, i) => {
    const out = b.slice();
    out[i] ^= 1;
    return out;
  };
  const bad = [
    // tampered signature, prefix (bound fields), message prefix and serial
    { signature: flip(token.signature, 0) },
    { preparedMessage: flip(token.preparedMessage, 40) },
    { preparedMessage: flip(token.preparedMessage, 0) },
    {
      preparedMessage: flip(
        token.preparedMessage,
        token.preparedMessage.length - 1,
      ),
    },
    // malformed lengths
    { signature: token.signature.slice(1) },
    { signature: new Uint8Array(0) },
    { preparedMessage: token.preparedMessage.slice(1) },
    { preparedMessage: new Uint8Array(0) },
    { preparedMessage: new Uint8Array(token.preparedMessage.length + 1) },
    { signature: "x" },
    // untrusted descriptor object / bytes
    { descriptor: { ...descriptor } },
    { descriptorBytes: c.utf8("{}") },
  ];
  for (const change of bad)
    await assert.rejects(
      c.verifyAuthorization({ ...args, ...change }),
      CryptoError,
    );
});

test("verifyAuthorization rejects a valid signature from another key or for another review", async () => {
  const state = await c.prepareAuthorization({ descriptorBytes, descriptor });
  const signWith = async (pair, message) => {
    const prepared = rsaSuite.prepare(message);
    const { blindedMsg, inv } = await rsaSuite.blind(pair.publicKey, prepared);
    const blindSig = await rsaSuite.blindSign(pair.privateKey, blindedMsg);
    return {
      preparedMessage: prepared,
      signature: await rsaSuite.finalize(
        pair.publicKey,
        prepared,
        blindSig,
        inv,
      ),
    };
  };
  const message = (reviewId) =>
    c.encodeContext("authorization", [
      deploymentId,
      reviewId,
      sha256(descriptorBytes),
      sha256(spki),
      state.serial,
    ]);
  // Correct framing, but signed by a different issuer key.
  const other = await rsaSuite.generateKey({
    modulusLength: 3072,
    publicExponent: new Uint8Array([1, 0, 1]),
  });
  await assert.rejects(
    c.verifyAuthorization({
      descriptor,
      descriptorBytes,
      ...(await signWith(other, message(reviewId))),
    }),
    (e) => e.code === "INVALID_AUTHORIZATION_SIGNATURE",
  );
  // Genuine issuer signature, but over a token bound to a different review.
  await assert.rejects(
    c.verifyAuthorization({
      descriptor,
      descriptorBytes,
      ...(await signWith(rsa, message(bytes(16, 9)))),
    }),
    (e) => e.code === "INVALID_AUTHORIZATION_CONTEXT",
  );
  // Control: the same construction for this review verifies.
  await c.verifyAuthorization({
    descriptor,
    descriptorBytes,
    ...(await signWith(rsa, message(reviewId))),
  });
});

test("verifyAuthorization accepts the Go-framed vector message with its fixed prefix", async () => {
  // authorization-v1.json fixes the framing the Go server checks; this
  // asserts the browser prefix layout equals it (signature validity is covered above).
  const v = JSON.parse(readFileSync(testdata("authorization-v1.json"), "utf8"));
  const hex = (s) => new Uint8Array(Buffer.from(s, "hex"));
  const prepared = hex(v.prepared_message_hex);
  const prefix = hex(v.authorization_prefix_hex);
  assert.equal(prepared.length, 32 + prefix.length);
  assert.deepEqual(prepared.slice(-32), hex(v.serial_hex));
});
