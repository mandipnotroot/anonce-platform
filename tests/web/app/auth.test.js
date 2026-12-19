// SPDX-License-Identifier: AGPL-3.0-only
import test from "node:test";
import assert from "node:assert/strict";
import vm from "node:vm";
import {
  b64,
  deferred,
  service,
  switchAccount,
} from "../helpers/app-service.js";

test("session start and invite use canonical bare response fields", async () => {
  const context = await service();
  const session = { account_id: b64(16), csrf_token: b64(32) };
  context.response = session;
  vm.runInContext(
    `initialize=async()=>{}; signed=async()=>response;
     globalThis.start=()=>sessionStart(response.account_id,new Uint8Array(32),"login-password",store.generation);
     globalThis.invite=()=>createInvite({orgId:"org",role:"reviewer",expiresAt:2000000000});`,
    context,
  );
  assert.equal(await context.start(), session);
  context.response = { token: "canonical" };
  assert.equal((await context.invite()).token, "canonical");
});

test("registration canceled during credentials cannot register or start a fresh login", async () => {
  const entered = deferred(),
    resume = deferred();
  let logins = 0,
    registrations = 0;
  const context = await service({
    request: async () => ({}),
    C: {
      generateMembershipKey: async () => ({}),
      generateMemberEncryptionKeyPair: async () => ({}),
    },
  });
  context.configureLifecycle();
  context.setCredentials(async () => {
    entered.resolve();
    return resume.promise;
  });
  context.setSigned(async () => registrations++);
  context.setLogin(async () => logins++);
  const work = context.service.register({
    email: "a@example.test",
    password: "test",
  });
  await entered.promise;
  await switchAccount(context);
  resume.resolve({});
  await assert.rejects(work, { code: "SESSION_CHANGED" });
  assert.equal(logins, 0);
  assert.equal(registrations, 0);
});

async function authService(overrides = {}) {
  const context = await service(overrides);
  vm.runInContext(
    `initialize=async()=>({});
    cacheState=async()=>{};
    globalThis.auth={getSession,login,recover,logout,sessionStart,loginAfterCredentialChange};
    globalThis.inspect=()=>({state:store.state,generation:store.generation});`,
    context,
  );
  return context;
}

test("stale session lookup cannot restore CSRF after logout", async () => {
  const lookup = deferred(),
    entered = deferred();
  let csrf;
  const context = await authService({
    setCSRF: (value) => {
      csrf = value;
    },
    request: (path) => {
      if (path === "/api/member/me") {
        entered.resolve();
        return lookup.promise;
      }
      return Promise.resolve();
    },
  });
  context.setState(undefined);
  const pending = context.auth.getSession();
  await entered.promise;
  await context.auth.logout();
  lookup.resolve({ account_id: "YQ", csrf_token: "stale" });
  assert.equal(await pending, null);
  assert.equal(context.inspect().state, undefined);
  assert.equal(csrf, undefined);
});

test("delayed logout keeps newer login state and CSRF", async () => {
  const revocation = deferred(),
    entered = deferred();
  const deleted = [];
  let csrf = "old",
    revocationCSRF;
  const context = await authService({
    setCSRF: (value) => {
      csrf = value;
    },
    deleteDeviceRecord: async (key) => {
      deleted.push(key);
    },
    request: () => {
      revocationCSRF = csrf;
      entered.resolve();
      return revocation.promise;
    },
  });
  vm.runInContext(`store.cookieCSRF='old';setSessionCSRF('old');`, context);
  const old = context.inspect().state;
  const pending = context.auth.logout();
  assert.equal(context.inspect().state, undefined);
  assert.equal(csrf, undefined);
  await entered.promise;
  assert.equal(revocationCSRF, "old");
  assert.ok(old.masterKey.every((value) => value === 0));
  vm.runInContext(
    `store.generation++;store.state={accountId:'Yg'};setSessionCSRF('new');`,
    context,
  );
  revocation.resolve();
  await pending;
  assert.equal(context.inspect().state.accountId, "Yg");
  assert.equal(csrf, "new");
  assert.deepEqual(deleted.sort(), ["cache:YQ", "key:YQ"]);
});

test("session POST waits for logout response and same-account cache cleanup", async () => {
  const response = deferred(),
    cleanup = deferred(),
    deleting = deferred(),
    post = deferred();
  const events = [];
  let cookie = "old",
    csrf;
  const context = await authService({
    setCSRF: (value) => {
      csrf = value;
    },
    request: async () => {
      events.push(["DELETE", cookie, csrf]);
      await response.promise;
      cookie = undefined;
      events.push(["expired"]);
    },
    deleteDeviceRecord: async () => {
      deleting.resolve();
      await cleanup.promise;
      events.push(["cleanup"]);
    },
  });
  vm.runInContext(`store.cookieCSRF='old';setSessionCSRF('old');`, context);
  context.setSigned(async () => {
    events.push(["POST"]);
    cookie = "new";
    post.resolve();
    return { account_id: "YQ", csrf_token: "new" };
  });
  const logout = context.auth.logout();
  await deleting.promise;
  const login = context.auth.sessionStart(
    "YQ",
    new Uint8Array(32),
    "login-password",
    1,
  );
  response.resolve();
  await response.promise;
  assert.equal(
    events.some(([event]) => event === "POST"),
    false,
  );
  cleanup.resolve();
  await logout;
  await post.promise;
  await login;
  assert.equal(cookie, "new");
  assert.equal(csrf, "new");
  assert.deepEqual(events[0], ["DELETE", "old", "old"]);
  assert.deepEqual(events.at(-1), ["POST"]);
  assert.equal(events.filter(([event]) => event === "cleanup").length, 2);
});

test("logout waits for in-flight POST and revokes its cookie with response CSRF", async () => {
  const response = deferred(),
    dispatched = deferred();
  let cookie, csrf, revoked;
  const context = await authService({
    setCSRF: (value) => {
      csrf = value;
    },
    request: async () => {
      revoked = { cookie, csrf };
      cookie = undefined;
    },
  });
  context.setSigned(async () => {
    dispatched.resolve();
    await response.promise;
    cookie = "stale-login";
    return { csrf_token: "stale-login-csrf" };
  });
  const login = context.auth.sessionStart(
    "YQ",
    new Uint8Array(32),
    "login-password",
    0,
  );
  const rejected = assert.rejects(login, { code: "SESSION_CHANGED" });
  await dispatched.promise;
  const logout = context.auth.logout();
  assert.equal(revoked, undefined);
  response.resolve();
  await Promise.all([rejected, logout]);
  assert.deepEqual(revoked, {
    cookie: "stale-login",
    csrf: "stale-login-csrf",
  });
  assert.equal(cookie, undefined);
  assert.equal(csrf, undefined);
  assert.equal(context.inspect().state, undefined);
});

test("rejected logout drains only after cleanup and permits later session POST", async () => {
  const cleanup = deferred(),
    deleting = deferred();
  const context = await authService({
    request: async () => {
      throw Error("revocation failed");
    },
    deleteDeviceRecord: async () => {
      deleting.resolve();
      await cleanup.promise;
    },
  });
  let posts = 0;
  context.setSigned(async () => {
    posts++;
    return { csrf_token: "new" };
  });
  const logout = context.auth.logout();
  const rejected = assert.rejects(logout, /revocation failed/);
  await deleting.promise;
  const login = context.auth.sessionStart(
    "YQ",
    new Uint8Array(32),
    "login-password",
    1,
  );
  assert.equal(posts, 0);
  cleanup.resolve();
  await rejected;
  await login;
  assert.equal(posts, 1);
});

test("queued canceled session POST never dispatches", async () => {
  const response = deferred(),
    entered = deferred();
  const context = await authService({
    request: () => {
      entered.resolve();
      return response.promise;
    },
  });
  let posts = 0;
  context.setSigned(async () => {
    posts++;
    return {};
  });
  const firstLogout = context.auth.logout();
  await entered.promise;
  const login = context.auth.sessionStart(
    "YQ",
    new Uint8Array(32),
    "login-password",
    1,
  );
  const rejected = assert.rejects(login, { code: "SESSION_CHANGED" });
  const secondLogout = context.auth.logout();
  response.resolve();
  await Promise.all([firstLogout, rejected, secondLogout]);
  assert.equal(posts, 0);
});

for (const operation of ["login", "recover"]) {
  test(`${operation} cannot install stale keys after logout`, async () => {
    const opened = deferred(),
      entered = deferred();
    const context = await authService({
      C: {
        derivePassword: async () => ({ authSeed: new Uint8Array(32) }),
        deriveRecovery: async () => ({ authSeed: new Uint8Array(32) }),
      },
      request: async () => ({ account_id: "YQ", recovery_salt: "YQ" }),
    });
    context.opened = opened.promise;
    context.entered = entered.resolve;
    vm.runInContext(
      `sessionStart=async()=>({account_id:'YQ'});
      vaultOpen=()=>{entered();return opened;};`,
      context,
    );
    const pending = context.auth[operation]({ email: "member@example.test" });
    await entered.promise;
    await context.auth.logout();
    const masterKey = new Uint8Array(32).fill(7);
    opened.resolve({ masterKey });
    await assert.rejects(pending, { code: "SESSION_CHANGED" });
    assert.equal(context.inspect().state, undefined);
    assert.ok(masterKey.every((value) => value === 0));
  });
}

test("stale session start cannot replace newer CSRF", async () => {
  const result = deferred(),
    entered = deferred();
  let csrf;
  const context = await authService({
    setCSRF: (value) => {
      csrf = value;
    },
  });
  context.setSigned(() => {
    entered.resolve();
    return result.promise;
  });
  const pending = context.auth.sessionStart(
    "YQ",
    new Uint8Array(32),
    "login-password",
    0,
  );
  await entered.promise;
  vm.runInContext(`store.generation++;setCSRF('new');`, context);
  result.resolve({ csrf_token: "stale" });
  await assert.rejects(pending, { code: "SESSION_CHANGED" });
  assert.equal(csrf, "new");
});

test("credential reauthentication failure cannot clear newer state", async () => {
  const result = deferred();
  const context = await authService();
  context.result = result.promise;
  vm.runInContext(`login=()=>{store.generation++;return result;};`, context);
  const pending = context.auth.loginAfterCredentialChange({}, 0);
  vm.runInContext(`store.generation++;store.state={accountId:'new'};`, context);
  result.reject(Error("old login failed"));
  await assert.rejects(pending, { code: "SESSION_CHANGED" });
  assert.equal(context.inspect().state.accountId, "new");
});

test("session restoration completing validation after logout stays detached", async () => {
  const validation = deferred(),
    entered = deferred();
  let csrf;
  const context = await authService({
    setCSRF: (value) => {
      csrf = value;
    },
    request: async () => ({
      account_id: "YQ",
      credential_epoch: "1",
      csrf_token: "old",
    }),
    C: {
      openDeviceCache: async () =>
        new TextEncoder().encode(
          JSON.stringify({
            v: 2,
            accountId: "YQ",
            email: "member@example.test",
            credentialEpoch: "1",
            expiresAt: Date.now() + 3600000,
            params: {
              password_kdf: {},
              recovery_salt: "YQ",
              account_id: "YQ",
              credential_epoch: "1",
            },
            masterKey: "YQ",
            membershipSeed: "YQ",
            encryptionPrivateKey: "YQ",
            pendingReviewCreates: {},
            pendingReviewPublishes: {},
          }),
        ),
    },
  });
  context.validation = validation.promise;
  context.entered = entered.resolve;
  vm.runInContext(
    `store.state=undefined;deviceKey=async()=>new Uint8Array(32);
    globalThis.getDeviceRecord=async()=>({});
    validateMemberKeys=()=>{entered();return validation;};`,
    context,
  );
  const pending = context.auth.getSession();
  await entered.promise;
  await context.auth.logout();
  validation.resolve();
  assert.equal(await pending, null);
  assert.equal(context.inspect().state, undefined);
  assert.equal(csrf, undefined);
});

test("registration sends independent encryption key binding and versioned membership vault", async () => {
  const membership = {
    seed: new Uint8Array(32).fill(1),
    publicKey: new Uint8Array(32).fill(2),
  };
  const encryption = {
    privateKey: new Uint8Array(32).fill(3),
    publicKey: new Uint8Array(32).fill(4),
  };
  const signature = new Uint8Array(64).fill(5);
  const expectedSeed = Buffer.from(membership.seed).toString("base64url"),
    expectedPrivate = Buffer.from(encryption.privateKey).toString("base64url");
  let plaintext, binding, payload;
  const context = await service({
    C: {
      generateMembershipKey: async () => membership,
      generateMemberEncryptionKeyPair: async () => encryption,
      sealVaultObject: async (args) => {
        plaintext = JSON.parse(new TextDecoder().decode(args.plaintext));
        return {};
      },
      authenticationPublicKey: async () => new Uint8Array(32),
      signMemberEncryptionKeyBinding: async (args) => {
        binding = args;
        return signature;
      },
      passwordMetadataHash: async () => new Uint8Array(32),
      recoveryMetadataHash: async () => new Uint8Array(32),
      wrapVaultMaster: async () => ({}),
    },
  });
  context.configureLifecycle();
  context.setCredentials(async () => ({
    passwordKdf: {},
    recoverySalt: new Uint8Array(32),
    recovery: { words: "word word" },
    p: {},
    r: {},
  }));
  context.setSigned(async (_path, action, value) => {
    assert.equal(action, "register");
    payload = value;
  });
  context.setLogin(async () => ({}));
  await context.service.register({
    email: "member@example.test",
    password: "password",
  });
  assert.equal(payload.encryption_public_key, encryption.publicKey);
  assert.equal(payload.encryption_key_signature, signature);
  assert.equal(binding.membershipSeed, membership.seed);
  assert.equal(binding.membershipPublicKey, membership.publicKey);
  assert.equal(binding.encryptionPublicKey, encryption.publicKey);
  assert.equal(
    Buffer.from(binding.accountId).toString("base64url"),
    payload.account_id,
  );
  assert.deepEqual(plaintext, {
    v: 1,
    kind: "membership",
    encryption_private_key: expectedPrivate,
    seed: expectedSeed,
  });
  // Registration secrets are wiped once registration finishes.
  assert.ok(membership.seed.every((byte) => byte === 0));
  assert.ok(encryption.privateKey.every((byte) => byte === 0));
  assert.equal(Object.hasOwn(payload, "encryption_private_key"), false);
});
