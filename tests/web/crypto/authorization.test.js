// SPDX-License-Identifier: AGPL-3.0-only
import test from "node:test";
import assert from "node:assert/strict";
import { CryptoError } from "../../../web/js/crypto/index.js";
import {
  c,
  bytes,
  rsaSuite,
  rsa,
  descriptorBytes,
  descriptor,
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
