// SPDX-License-Identifier: AGPL-3.0-only
import test from "node:test";
import assert from "node:assert/strict";
import vm from "node:vm";
import { service } from "../helpers/app-service.js";

const zeroed = (bytes) => bytes.every((byte) => byte === 0);
const failure = (code, status) => Object.assign(Error(code), { code, status });

for (const code of ["UNAUTHENTICATED", "SESSION_REVOKED"])
  test(`logout treats ${code} from the server as already signed out`, async () => {
    const methods = [];
    const context = await service({
      request: async (path, options) => {
        methods.push(options?.method);
        throw failure(code, 401);
      },
    });
    vm.runInContext(`store.cookieCSRF='old';`, context);
    await context.service.logout();
    assert.deepEqual(methods, ["DELETE"]);
    assert.equal(context.internals.store.cookieCSRF, undefined);
    assert.equal(context.internals.store.state, undefined);
  });

test("logout still reports other revocation failures and keeps the cookie token", async () => {
  const context = await service({
    request: async () => {
      throw failure("NETWORK_ERROR");
    },
  });
  vm.runInContext(`store.cookieCSRF='old';`, context);
  await assert.rejects(context.service.logout(), { code: "NETWORK_ERROR" });
  assert.equal(context.internals.store.cookieCSRF, "old");
});

test("logout wipes unconfirmed review-creation content keys", async () => {
  const context = await service({ request: async () => ({}) });
  const key = new Uint8Array(32).fill(9);
  context.internals.pendingCreates.set("slot", { contentKey: key });
  await context.service.logout();
  assert.equal(context.internals.pendingCreates.size, 0);
  assert.ok(zeroed(key));
});

test("restoring a session without a device cache wipes the derived device key", async () => {
  const key = new Uint8Array(32).fill(4);
  const context = await service({
    request: async () => ({ account_id: "YQ", csrf_token: "token" }),
  });
  context.setState(undefined);
  context.getDeviceRecord = async () => undefined;
  vm.runInContext(
    `initialize=async()=>({});deviceKey=async()=>deviceKeyValue;globalThis.restore=getSession;`,
    Object.assign(context, { deviceKeyValue: key }),
  );
  assert.equal(await context.restore(), null);
  assert.ok(zeroed(key));
});

function loginService({ requests }) {
  const session = { account_id: "YQ", credential_epoch: "1" };
  const derived = {
    authSeed: new Uint8Array(32).fill(1),
    wrapKey: new Uint8Array(32).fill(2),
  };
  return service({
    C: { derivePassword: async () => derived },
    request: async (path, options) => {
      requests.push([path, options]);
      if (path === "/api/member/auth/params")
        return { account_id: "YQ", password_kdf: {} };
      if (path === "/api/member/me") return session;
      throw Error("Unexpected request: " + path);
    },
  }).then((context) => {
    Object.assign(context, { session, derived });
    vm.runInContext(
      `initialize=async()=>({});
      sessionStart=async()=>session;
      vaultOpen=async()=>({masterKey:new Uint8Array(32)});
      cacheState=async()=>{};
      globalThis.signIn=login;`,
      context,
    );
    return context;
  });
}

test("login requests account parameters anonymously and wipes the wrap key", async () => {
  const requests = [];
  const context = await loginService({ requests });
  context.setState(undefined);
  await context.signIn({ email: "member@example.test", password: "secret" });
  const params = requests.find(([path]) => path === "/api/member/auth/params");
  assert.equal(params[1].anonymous, true);
  assert.ok(zeroed(context.derived.wrapKey));
  // The password-equivalent seed is wiped right after sign-in and never kept.
  assert.ok(zeroed(context.derived.authSeed));
  assert.equal(context.internals.store.state.accountId, "YQ");
  assert.ok(!("authSeed" in context.internals.store.state));
  assert.equal(context.internals.store.state.remember, false);
});

test("login wipes the sign-in state it replaces", async () => {
  const context = await loginService({ requests: [] });
  const previous = {
    accountId: "YQ",
    masterKey: new Uint8Array(32).fill(5),
    authSeed: new Uint8Array(32).fill(5),
  };
  context.setState(previous);
  await context.signIn({ email: "member@example.test", password: "secret" });
  assert.ok(zeroed(previous.masterKey));
  assert.ok(zeroed(previous.authSeed));
  assert.notEqual(context.internals.store.state, previous);
});
