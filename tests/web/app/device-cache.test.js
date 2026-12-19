// SPDX-License-Identifier: AGPL-3.0-only
import test from "node:test";
import assert from "node:assert/strict";
import { b64, pendingFixture, service } from "../helpers/app-service.js";

const state = (extra = {}) => ({
  accountId: "YQ",
  email: "member@example.test",
  session: { credential_epoch: "3", csrf_token: "secret-csrf" },
  params: {
    password_kdf: {},
    recovery_salt: "YQ",
    account_id: "YQ",
    credential_epoch: "3",
    extra: "dropped",
  },
  masterKey: new Uint8Array(32),
  membershipSeed: new Uint8Array(32),
  encryptionPrivateKey: new Uint8Array(32),
  authSeed: new Uint8Array(32),
  vault: { objects: [] },
  cacheExpiresAt: 1000,
  ...extra,
});
const plain = (value) => JSON.parse(JSON.stringify(value));

test("device cache plaintext is the exact allowlist", async () => {
  const c = await service();
  const out = plain(c.service.deviceCachePlaintext(state()));
  assert.deepEqual(Object.keys(out).sort(), [
    "accountId",
    "credentialEpoch",
    "email",
    "encryptionPrivateKey",
    "expiresAt",
    "masterKey",
    "membershipSeed",
    "params",
    "pendingReviewCreates",
    "pendingReviewPublishes",
    "v",
  ]);
  assert.equal(out.v, 2);
  assert.deepEqual(Object.keys(out.params).sort(), [
    "account_id",
    "credential_epoch",
    "password_kdf",
    "recovery_salt",
  ]);
  assert.ok(!JSON.stringify(out).includes("secret-csrf"));
});

test("device cache validation rejects extra keys, expiry and bad shapes", async () => {
  const c = await service();
  const now = 1_000_000;
  const good = () => ({
    ...plain(c.service.deviceCachePlaintext(state())),
    masterKey: "YQ",
    membershipSeed: "YQ",
    encryptionPrivateKey: "YQ",
    expiresAt: now + 1000,
  });
  assert.ok(c.service.checkDeviceCache(good(), now));
  assert.equal(
    c.service.checkDeviceCache({ ...good(), authSeed: "YQ" }, now),
    undefined,
  );
  assert.equal(
    c.service.checkDeviceCache({ ...good(), expiresAt: now }, now),
    undefined,
  );
  assert.equal(
    c.service.checkDeviceCache(
      { ...good(), expiresAt: now + 13 * 3600000 },
      now,
    ),
    undefined,
  );
  assert.equal(c.service.checkDeviceCache({ ...good(), v: 1 }, now), undefined);
  assert.equal(
    c.service.checkDeviceCache(
      { ...good(), params: { password_kdf: {}, x: 1 } },
      now,
    ),
    undefined,
  );
  assert.equal(c.service.checkDeviceCache(null, now), undefined);
});

test("nothing is persisted unless the member opted in", async () => {
  let puts = 0;
  const c = await service({ putDeviceRecord: async () => puts++ });
  const s = state({ remember: false });
  c.setState(s);
  await c.service.cacheState(s);
  assert.equal(puts, 0);
});

test("serialised cache plaintext is zeroed after sealing", async () => {
  let seen;
  const c = await service({
    C: {
      sealDeviceCache: async ({ plaintext }) => {
        seen = plaintext;
        assert.ok(plaintext.some((byte) => byte !== 0));
        return { v: 2 };
      },
    },
  });
  const { vm } = { vm: await import("node:vm") };
  c.stored = state({ remember: true });
  vm.default.runInContext(
    `deviceKey = async () => new Uint8Array(32);
    putDeviceRecord = async () => {};
    store.state = stored; cacheState(stored)`,
    c,
  );
  await new Promise((resolve) => setTimeout(resolve, 20));
  assert.ok(seen);
  assert.ok(seen.every((byte) => byte === 0));
});
