// SPDX-License-Identifier: AGPL-3.0-only
import test from "node:test";
import assert from "node:assert/strict";
import { CryptoError, fromBase64url } from "../../../web/js/crypto/index.js";
import { c, bytes, b64, accountId } from "../helpers/crypto-fixtures.js";

test("vault wraps and objects authenticate all context and reject tamper", async () => {
  const args = {
    accountId,
    kind: "password",
    wrapperId: bytes(16, 3),
    metadataHash: bytes(32, 4),
    wrapKey: bytes(32, 5),
    masterKey: bytes(32, 6),
  };
  const wrapper = await c.wrapVaultMaster(args);
  assert.deepEqual(
    await c.unwrapVaultMaster({ ...args, wrapper }),
    args.masterKey,
  );
  for (const change of [
    { accountId: bytes(16, 2) },
    { kind: "recovery" },
    { metadataHash: bytes(32, 2) },
    { wrapKey: bytes(32, 2) },
  ]) {
    await assert.rejects(
      c.unwrapVaultMaster({ ...args, wrapper, ...change }),
      CryptoError,
    );
  }
  const ct = fromBase64url(wrapper.ciphertext);
  ct[0] ^= 1;
  await assert.rejects(
    c.unwrapVaultMaster({
      ...args,
      wrapper: { ...wrapper, ciphertext: b64(ct) },
    }),
    CryptoError,
  );
  const objectArgs = {
    accountId,
    masterKey: args.masterKey,
    objectId: bytes(16, 8),
    revision: "1",
    plaintext: c.utf8("private"),
  };
  const object = await c.sealVaultObject(objectArgs);
  assert.deepEqual(
    await c.openVaultObject({ ...objectArgs, object }),
    objectArgs.plaintext,
  );
  await assert.rejects(
    c.openVaultObject({ ...objectArgs, object: { ...object, revision: "2" } }),
    CryptoError,
  );
  await assert.rejects(
    c.openVaultObject({
      ...objectArgs,
      object: { ...object, id: b64(bytes(16, 9)) },
    }),
    CryptoError,
  );
});

test("device cache v2 binds deployment, account, credential epoch and format version", async () => {
  const args = {
    key: bytes(32, 7),
    accountId,
    credentialEpoch: "4",
    plaintext: c.utf8("cache"),
  };
  const object = await c.sealDeviceCache(args);
  assert.equal(object.v, 2);
  assert.deepEqual(
    await c.openDeviceCache({ ...args, object }),
    args.plaintext,
  );
  for (const change of [
    { accountId: bytes(16, 8) },
    { credentialEpoch: "5" },
    { key: bytes(32, 8) },
    { object: { ...object, v: 1 } },
  ]) {
    await assert.rejects(
      c.openDeviceCache({ ...args, object, ...change }),
      CryptoError,
    );
  }
  await assert.rejects(
    c.sealDeviceCache({ ...args, credentialEpoch: "-1" }),
    CryptoError,
  );
});
