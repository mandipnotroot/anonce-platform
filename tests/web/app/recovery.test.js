// SPDX-License-Identifier: AGPL-3.0-only
import test from "node:test";
import assert from "node:assert/strict";
import vm from "node:vm";
import { service } from "../helpers/app-service.js";

const zeroed = (bytes) => bytes.every((byte) => byte === 0);
const words = Array(12).fill("abandon").join(" ");

async function recoveryService({ resetFails = false } = {}) {
  const session = { account_id: "YQ", credential_epoch: "2", csrf_token: "c" };
  const recovered = {
    masterKey: new Uint8Array(32).fill(1),
    membershipSeed: new Uint8Array(32).fill(1),
    encryptionPrivateKey: new Uint8Array(32).fill(1),
  };
  const old = {
    authSeed: new Uint8Array(32).fill(2),
    wrapKey: new Uint8Array(32).fill(2),
  };
  const fresh = {
    authSeed: new Uint8Array(32).fill(3),
    wrapKey: new Uint8Array(32).fill(3),
  };
  const entropy = new Uint8Array(16).fill(4);
  const requests = [],
    signed = [],
    csrf = [];
  const context = await service({
    C: {
      deriveRecovery: async () => old,
      derivePassword: async () => fresh,
      generateRecovery: async () => ({ words, entropy }),
      authenticationPublicKey: async () => new Uint8Array(32),
      passwordMetadataHash: async () => new Uint8Array(32),
      recoveryMetadataHash: async () => new Uint8Array(32),
      wrapVaultMaster: async () => ({ ciphertext: "wrapped" }),
    },
    setCSRF: (value) => csrf.push(value),
    request: async (path, options) => {
      requests.push([path, options]);
      if (path === "/api/member/auth/params")
        return { account_id: "YQ", password_kdf: {}, recovery_salt: "YQ" };
      if (path === "/api/member/me") return session;
      throw Error("Unexpected request: " + path);
    },
  });
  context.setState(undefined);
  context.setSigned(async (path, _action, _payload, _seeds, _m, _g, signer) => {
    signed.push({ path, state: context.internals.store.state, signer });
    if (resetFails) throw Object.assign(Error("rejected"), { status: 409 });
    return {};
  });
  Object.assign(context, { session, recovered });
  vm.runInContext(
    `initialize=async()=>({});
    sessionStart=async()=>{setSessionCSRF(session.csrf_token);return session;};
    vaultOpen=async()=>recovered;
    cacheState=async()=>{};
    globalThis.recoverAccount=recover;`,
    context,
  );
  return { context, requests, signed, csrf, recovered, old, fresh, entropy };
}

test("failed credential reset publishes no signed-in state and wipes recovered keys", async () => {
  const { context, signed, csrf, recovered, old, fresh, entropy } =
    await recoveryService({ resetFails: true });
  await assert.rejects(
    context.recoverAccount({
      email: "member@example.test",
      words,
      newPassword: "new password",
    }),
    { status: 409 },
  );
  assert.equal(signed.length, 1);
  assert.equal(context.internals.store.state, undefined);
  assert.equal(csrf.at(-1), undefined);
  for (const secret of [
    recovered.masterKey,
    recovered.membershipSeed,
    recovered.encryptionPrivateKey,
    old.authSeed,
    old.wrapKey,
    fresh.wrapKey,
    entropy,
  ])
    assert.ok(zeroed(secret));
});

test("recovery publishes no state before the reset commits and requests parameters anonymously", async () => {
  const { context, requests, signed, recovered, old, fresh, entropy } =
    await recoveryService();
  const result = await context.recoverAccount({
    email: "member@example.test",
    words,
    newPassword: "new password",
  });
  assert.equal(signed.length, 1);
  assert.equal(signed[0].state, undefined);
  assert.equal(signed[0].signer, "YQ");
  assert.equal(result.session.accountId, "YQ");
  assert.equal(context.internals.store.state.accountId, "YQ");
  const params = requests.filter(([p]) => p === "/api/member/auth/params");
  assert.ok(params.length >= 1);
  assert.ok(params.every(([, options]) => options.anonymous === true));
  for (const secret of [
    recovered.masterKey,
    old.wrapKey,
    fresh.wrapKey,
    entropy,
  ])
    assert.ok(zeroed(secret));
});
