// SPDX-License-Identifier: AGPL-3.0-only
import test from "node:test";
import assert from "node:assert/strict";
import { CryptoError } from "../../../web/js/crypto/index.js";
import { c, bytes, b64, accountId } from "../helpers/crypto-fixtures.js";

test("BIP39 exactly12 words, checksum, entropy recovery and domain separation", async () => {
  const recovery = await c.generateRecovery();
  assert.equal(recovery.words.split(" ").length, 12);
  assert.equal(recovery.entropy.length, 16);
  const args = { words: recovery.words, accountId, recoverySalt: bytes(32) };
  const keys = await c.deriveRecovery(args);
  assert.deepEqual(await c.deriveRecovery(args), keys);
  assert.notDeepEqual(keys.authSeed, keys.wrapKey);
  assert.notDeepEqual(
    (await c.deriveRecovery({ ...args, accountId: bytes(16, 2) })).authSeed,
    keys.authSeed,
  );
  for (const words of [
    "abandon ".repeat(11) + "abandon",
    recovery.words + " abandon",
    recovery.words.toUpperCase(),
    " " + recovery.words,
  ]) {
    await assert.rejects(c.deriveRecovery({ ...args, words }), CryptoError);
  }
});

test("password Argon2id, separate auth/wrap contexts and account separation", async () => {
  const kdf = {
    v: 19,
    salt: b64(bytes(16, 3)),
    memory_kib: 65536,
    iterations: 3,
    parallelism: 1,
    length: 32,
  };
  const args = { password: "example password", accountId, kdf };
  const keys = await c.derivePassword(args);
  assert.equal(keys.authSeed.length, 32);
  assert.notDeepEqual(keys.authSeed, keys.wrapKey);
  assert.deepEqual(await c.derivePassword(args), keys);
  assert.notDeepEqual(
    (await c.derivePassword({ ...args, password: "different" })).authSeed,
    keys.authSeed,
  );
  assert.notDeepEqual(
    (await c.derivePassword({ ...args, accountId: bytes(16, 2) })).authSeed,
    keys.authSeed,
  );
  await assert.rejects(
    c.derivePassword({ ...args, kdf: { ...kdf, memory_kib: 1 } }),
    CryptoError,
  );
});
