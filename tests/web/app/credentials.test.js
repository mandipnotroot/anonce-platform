// SPDX-License-Identifier: AGPL-3.0-only
import test from "node:test";
import assert from "node:assert/strict";
import vm from "node:vm";
import { deferred, service } from "../helpers/app-service.js";

test("logout during recovery credential derivation prevents reset and auto-login", async () => {
  const derived = deferred(),
    entered = deferred();
  const { context, mutations } = await credentialService();
  context.derived = derived.promise;
  context.entered = entered.resolve;
  vm.runInContext(
    `credentials=()=>{entered();return derived;};
    globalThis.endSession=logout;
    request=async()=>({account_id:'YQ',recovery_salt:'YQ'});`,
    context,
  );
  const pending = context.credentialOperations.recover({
    email: "member@example.test",
  });
  await entered.promise;
  await context.endSession();
  derived.resolve({});
  await assert.rejects(pending, { code: "SESSION_CHANGED" });
  assert.deepEqual(mutations, []);
  assert.equal(context.hasActiveState(), false);
});

async function credentialService({ mutationFails = false, loginFailure } = {}) {
  const words = Array(12).fill("abandon");
  const session = { account_id: "YQ", credential_epoch: "2" };
  const mutations = [];
  const context = await service({
    C: {
      derivePassword: async () => ({ authSeed: new Uint8Array(32) }),
      deriveRecovery: async () => ({ authSeed: new Uint8Array(32) }),
      generateRecovery: async () => ({ words: words.join(" ") }),
      authenticationPublicKey: async () => new Uint8Array(32),
      passwordMetadataHash: async () => new Uint8Array(32),
      recoveryMetadataHash: async () => new Uint8Array(32),
      wrapVaultMaster: async () => ({ ciphertext: "wrapped" }),
    },
    request: async (path) => {
      if (path === "/api/member/auth/params") {
        if (loginFailure === "request" && mutations.length)
          throw Error("private login failure");
        return { account_id: "YQ", password_kdf: {}, recovery_salt: "YQ" };
      }
      if (path === "/api/member/me") return session;
      throw Error("Unexpected request: " + path);
    },
  });
  context.setSigned(async (path) => {
    mutations.push(path);
    if (mutationFails) throw Error("mutation rejected");
    return {};
  });
  context.credentialSession = session;
  context.failCache = loginFailure === "cache";
  vm.runInContext(
    `initialize=async()=>({});
    sessionStart=async()=>credentialSession;
    vaultOpen=async()=>({masterKey:new Uint8Array(32)});
    cacheState=async()=>{if(failCache)throw Error('private cache failure');};
    store.state={accountId:'YQ',remember:true,email:'member@example.test',masterKey:new Uint8Array(32),params:{password_kdf:{}},session:credentialSession};
    globalThis.credentialOperations={changePassword,rotateRecovery,recover};
    globalThis.hasActiveState=()=>Boolean(store.state);`,
    context,
  );
  return { context, mutations, words, session };
}

for (const operation of ["changePassword", "rotateRecovery", "recover"]) {
  const options = {
    email: "member@example.test",
    currentPassword: "old password",
    newPassword: "new password",
    words: Array(12).fill("old").join(" "),
  };
  for (const loginFailure of ["request", "cache"]) {
    // Recovery never opts in to the device cache, so it has no cache to fail.
    if (loginFailure === "cache" && operation === "recover") continue;
    test(`${operation} preserves committed result after ${loginFailure} login failure`, async () => {
      const { context, mutations, words } = await credentialService({
        loginFailure,
      });
      const result = await context.credentialOperations[operation](options);
      assert.deepEqual(JSON.parse(JSON.stringify(result)), {
        ...(operation === "changePassword"
          ? {}
          : { session: null, recoveryWords: words }),
        reauthenticationRequired: true,
      });
      assert.equal(mutations.length, 1);
      assert.equal(context.hasActiveState(), false);
    });
  }
  test(`${operation} rejects uncommitted mutation without returning recovery words`, async () => {
    const { context, mutations } = await credentialService({
      mutationFails: true,
    });
    await assert.rejects(
      context.credentialOperations[operation](options),
      /mutation rejected/,
    );
    assert.equal(mutations.length, 1);
  });
  test(`${operation} keeps successful return shape`, async () => {
    const { context, session, words } = await credentialService();
    const result = await context.credentialOperations[operation](options);
    const expectedSession = {
      ...session,
      accountId: "YQ",
      email: options.email,
    };
    assert.deepEqual(
      JSON.parse(JSON.stringify(result)),
      operation === "changePassword"
        ? expectedSession
        : { session: expectedSession, recoveryWords: words },
    );
    assert.equal(context.hasActiveState(), true);
  });
}

test("recovery with an unknown email or a wrong phrase gives one non-revealing message", async () => {
  // Both end in the same 401 invalid_credentials from the session request.
  const { context } = await credentialService();
  vm.runInContext(
    `globalThis.APIError=class extends Error{constructor(code,message,fields,status){super(message);this.code=code;this.status=status}};
    sessionStart=async()=>{throw Object.assign(new Error("Email or password is incorrect."),{code:"INVALID_CREDENTIALS",status:401})};`,
    context,
  );
  const input = { email: "nobody@example.test", words: "x", newPassword: "y" };
  const failures = [];
  for (let attempt = 0; attempt < 2; attempt++)
    failures.push(
      await context.credentialOperations.recover(input).catch((e) => e),
    );
  for (const failure of failures) {
    assert.equal(failure.code, "INVALID_CREDENTIALS");
    assert.equal(failure.status, 401);
    assert.equal(failure.message, "Email or recovery phrase is incorrect.");
    assert.doesNotMatch(failure.message, /password|account|exist|found/i);
  }
});

test("a malformed recovery phrase is explained locally without a server request", async () => {
  const { context, mutations } = await credentialService();
  vm.runInContext(
    `globalThis.APIError=class extends Error{constructor(code,message){super(message);this.code=code}};
    C.deriveRecovery=async()=>{throw Object.assign(new Error("INVALID_RECOVERY"),{name:"CryptoError",code:"INVALID_RECOVERY"})};`,
    context,
  );
  await assert.rejects(
    context.credentialOperations.recover({
      email: "member@example.test",
      words: "one two",
      newPassword: "long enough password",
    }),
    (e) =>
      e.message ===
      "Enter all 12 words of your recovery phrase, separated by single spaces.",
  );
  assert.deepEqual(mutations, []);
});
