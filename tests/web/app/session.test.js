// SPDX-License-Identifier: AGPL-3.0-only
import test from "node:test";
import assert from "node:assert/strict";
import vm from "node:vm";
import * as app from "../../../web/js/app/index.js";
import { b64, deferred, service } from "../helpers/app-service.js";

test("initialization forwards deployed limits and app exposes effective crypto limits", async () => {
  const limits = { max_response_bytes: 1024 };
  let effective;
  const context = await service({
    C: {
      initCrypto: async (options) => {
        effective = options.limits;
      },
      getLimits: () => effective,
    },
    request: async () => ({
      deployment_id: b64(16),
      ca_certificate: "YQ",
      receipt_key_id: b64(32),
      limits,
    }),
  });
  await context.service.initialize();
  assert.equal(effective, limits);
  assert.equal(context.service.getLimits(), limits);
});

test("failed initialization is retryable and publishes no configuration", async () => {
  const served = {
    deployment_id: b64(16),
    ca_certificate: "YQ",
    receipt_key_id: b64(32),
    limits: { max_response_bytes: 1024 },
  };
  let requests = 0,
    inits = 0;
  const context = await service({
    C: {
      initCrypto: async () => {
        if (++inits === 1) throw new Error("rejected");
      },
    },
    request: async () => {
      requests++;
      return served;
    },
  });
  await assert.rejects(context.service.initialize(), { message: "rejected" });
  assert.equal(vm.runInContext("store.config", context), undefined);
  assert.equal(await context.service.initialize(), served);
  assert.equal(vm.runInContext("store.config", context), served);
  assert.equal(await context.service.initialize(), served);
  assert.deepEqual([requests, inits], [2, 2]);
});

test("concurrent initialization shares one request and resolves only after crypto is ready", async () => {
  const served = {
    deployment_id: b64(16),
    ca_certificate: "YQ",
    receipt_key_id: b64(32),
    limits: { max_response_bytes: 1024 },
  };
  const ready = deferred();
  let requests = 0,
    inits = 0;
  const context = await service({
    C: {
      initCrypto: async () => {
        inits++;
        await ready.promise;
      },
    },
    request: async () => {
      requests++;
      return served;
    },
  });
  let settled = 0;
  const first = context.service.initialize().then(() => settled++),
    second = context.service.initialize().then(() => settled++);
  for (let i = 0; i < 50; i++) await Promise.resolve();
  assert.deepEqual([requests, inits, settled], [1, 1, 0]);
  assert.equal(vm.runInContext("store.config", context), undefined);
  ready.resolve();
  await Promise.all([first, second]);
  assert.deepEqual([requests, inits, settled], [1, 1, 2]);
});

test("source link has a safe HTTPS fallback before initialization", () => {
  assert.equal(
    app.getSourceURL(),
    "https://github.com/mandipnotroot/anonce-platform",
  );
  assert.equal(new URL(app.getSourceURL()).protocol, "https:");
});

const memoryStorage = () => {
  const map = new Map();
  return {
    map,
    getItem: (k) => (map.has(k) ? map.get(k) : null),
    setItem: (k, v) => map.set(k, String(v)),
    removeItem: (k) => map.delete(k),
  };
};
const servedConfig = (overrides = {}) => ({
  deployment_id: b64(16),
  ca_certificate: "YQ",
  receipt_key_id: b64(32),
  receipt_keys: [{ receipt_key_id: "k1" }],
  limits: { max_response_bytes: 1024 },
  ...overrides,
});
const pinned = (storage) => JSON.parse(storage.map.get("anonce.trust.v1"));

test("trust anchors are pinned on first use and a rotation only adds receipt keys", async () => {
  const localStorage = memoryStorage();
  let current = servedConfig();
  const context = await service({
    localStorage,
    C: { initCrypto: async () => {} },
    request: async () => current,
  });
  await context.service.initialize();
  assert.equal(pinned(localStorage).v, 1);
  assert.equal(pinned(localStorage).receipt_key_ids.join(), "k1");
  // A later load with a superset of receipt keys re-pins the union.
  vm.runInContext("store.config = undefined", context);
  current = servedConfig({
    deployment_id: current.deployment_id,
    receipt_keys: [{ receipt_key_id: "k2" }, { receipt_key_id: "k1" }],
  });
  await context.service.initialize();
  assert.equal(pinned(localStorage).receipt_key_ids.join(), "k1,k2");
  // Dropping a pinned key is a trust change.
  vm.runInContext("store.config = undefined", context);
  current = servedConfig({
    deployment_id: current.deployment_id,
    receipt_keys: [{ receipt_key_id: "k2" }],
  });
  await assert.rejects(context.service.initialize(), {
    code: "TRUST_ANCHOR_CHANGED",
  });
  assert.equal(vm.runInContext("store.config", context), undefined);
});

test("a changed deployment or CA blocks configuration until explicitly accepted", async () => {
  for (const change of [
    { deployment_id: Buffer.alloc(16, 9).toString("base64url") },
    { ca_certificate: "Yg" },
  ]) {
    const localStorage = memoryStorage();
    const first = servedConfig();
    let current = first,
      configured = 0;
    const context = await service({
      localStorage,
      C: {
        initCrypto: async () => {
          configured++;
        },
      },
      request: async () => current,
    });
    await context.service.initialize();
    const before = localStorage.map.get("anonce.trust.v1");
    vm.runInContext("store.config = undefined", context);
    current = { ...first, ...change };
    const configuredBefore = configured;
    await assert.rejects(context.service.initialize(), {
      code: "TRUST_ANCHOR_CHANGED",
    });
    // Crypto is never configured with unpinned anchors; the pin is untouched.
    assert.equal(configured, configuredBefore);
    assert.equal(localStorage.map.get("anonce.trust.v1"), before);
    const shown = vm.runInContext("trustChange()", context);
    assert.ok(shown.pinned && shown.served && shown.pinned !== shown.served);
    // Accepting a fingerprint other than the shown one is refused.
    await assert.rejects(vm.runInContext("acceptTrustAnchor", context)("x"), {
      code: "TRUST_ANCHOR_CHANGED",
    });
    assert.equal(localStorage.map.get("anonce.trust.v1"), before);
    await vm.runInContext("acceptTrustAnchor", context)(shown.served);
    assert.equal(vm.runInContext("store.config", context), current);
    assert.equal(vm.runInContext("trustFingerprint()", context), shown.served);
    assert.notEqual(localStorage.map.get("anonce.trust.v1"), before);
    assert.equal(vm.runInContext("trustChange()", context), undefined);
  }
});

test("accepting fails closed: shown X, served Y during accept, Z on reload", async () => {
  const localStorage = memoryStorage();
  const original = servedConfig();
  const x = servedConfig({ ca_certificate: "Yg" }),
    y = servedConfig({ ca_certificate: "Yw" }),
    z = servedConfig({ ca_certificate: "ZA" });
  let current = original;
  const context = await service({
    localStorage,
    C: { initCrypto: async () => {} },
    request: async () => {
      if (current instanceof Error) throw current;
      return current;
    },
  });
  await context.service.initialize();
  const oldPin = localStorage.map.get("anonce.trust.v1");
  vm.runInContext("store.config = undefined", context);
  current = { ...original, ...x };
  await assert.rejects(context.service.initialize(), {
    code: "TRUST_ANCHOR_CHANGED",
  });
  const shown = vm.runInContext("trustChange()", context).served;
  const accept = vm.runInContext("acceptTrustAnchor", context);
  // The server now presents Y: nothing is pinned, the screen stays.
  current = { ...original, ...y };
  await assert.rejects(accept(shown), { code: "TRUST_ANCHOR_CHANGED" });
  assert.equal(localStorage.map.get("anonce.trust.v1"), oldPin);
  assert.notEqual(vm.runInContext("trustChange()", context).served, shown);
  // A network failure during accept also keeps the old pin.
  current = new Error("offline");
  await assert.rejects(
    accept(vm.runInContext("trustChange()", context).served),
  );
  assert.equal(localStorage.map.get("anonce.trust.v1"), oldPin);
  // Reload serving Z still blocks; Z was never pinned.
  current = { ...original, ...z };
  await assert.rejects(context.service.initialize(), {
    code: "TRUST_ANCHOR_CHANGED",
  });
  assert.equal(localStorage.map.get("anonce.trust.v1"), oldPin);
  assert.equal(vm.runInContext("store.config", context), undefined);
});

test("a failed pin write during accept keeps the old pin and the block", async () => {
  const localStorage = memoryStorage();
  const original = servedConfig();
  let current = original;
  const context = await service({
    localStorage,
    C: { initCrypto: async () => {} },
    request: async () => current,
  });
  await context.service.initialize();
  const oldPin = localStorage.map.get("anonce.trust.v1");
  vm.runInContext("store.config = undefined", context);
  current = { ...original, ca_certificate: "Yg" };
  await assert.rejects(context.service.initialize());
  const shown = vm.runInContext("trustChange()", context).served;
  localStorage.setItem = () => {
    throw new Error("quota");
  };
  await assert.rejects(vm.runInContext("acceptTrustAnchor", context)(shown), {
    code: "TRUST_ANCHOR_CHANGED",
  });
  assert.equal(localStorage.map.get("anonce.trust.v1"), oldPin);
  assert.ok(vm.runInContext("trustChange()", context));
});

test("a removed receipt key is reported as the reason and pin state is honest", async () => {
  const localStorage = memoryStorage();
  const base = servedConfig({
    receipt_keys: [{ receipt_key_id: "k1" }, { receipt_key_id: "k2" }],
  });
  let current = base;
  const context = await service({
    localStorage,
    C: { initCrypto: async () => {} },
    request: async () => current,
  });
  await context.service.initialize();
  assert.equal(vm.runInContext("trustPinState()", context), "first-use");
  vm.runInContext("store.config = undefined", context);
  current = { ...base, receipt_keys: [{ receipt_key_id: "k1" }] };
  await assert.rejects(context.service.initialize());
  const change = vm.runInContext("trustChange()", context);
  assert.equal(change.reason, "receipt-key-removed");
  assert.equal(change.pinned, change.served);
  const blocked = await service({
    C: { initCrypto: async () => {} },
    request: async () => base,
  });
  await blocked.service.initialize();
  assert.equal(vm.runInContext("trustPinState()", blocked), "unavailable");
});

test("an unreadable pin fails closed and storage failures do not block", async () => {
  const localStorage = memoryStorage();
  localStorage.map.set("anonce.trust.v1", "{broken");
  const context = await service({
    localStorage,
    C: { initCrypto: async () => {} },
    request: async () => servedConfig(),
  });
  await assert.rejects(context.service.initialize(), {
    code: "TRUST_ANCHOR_CHANGED",
  });
  const throwing = {
    getItem: () => {
      throw new Error("denied");
    },
    setItem: () => {
      throw new Error("denied");
    },
    removeItem: () => {},
  };
  const open = await service({
    localStorage: throwing,
    C: { initCrypto: async () => {} },
    request: async () => servedConfig(),
  });
  await open.service.initialize();
  assert.ok(vm.runInContext("store.config", open));
});

test("a configuration crypto rejects is never pinned", async () => {
  const localStorage = memoryStorage();
  const context = await service({
    localStorage,
    C: {
      initCrypto: async () => {
        throw new Error("INVALID_RECEIPT_KEY");
      },
    },
    request: async () => servedConfig(),
  });
  await assert.rejects(context.service.initialize(), {
    message: "INVALID_RECEIPT_KEY",
  });
  assert.equal(localStorage.map.has("anonce.trust.v1"), false);
  assert.equal(vm.runInContext("trustFingerprint()", context), undefined);
  // A later valid configuration still pins and works.
  const good = await service({
    localStorage,
    C: { initCrypto: async () => {} },
    request: async () => servedConfig(),
  });
  await good.service.initialize();
  assert.ok(localStorage.map.has("anonce.trust.v1"));
});

test("a configuration rejected by crypto leaves no pin and no trust state", async () => {
  const localStorage = memoryStorage();
  let reject = true;
  const context = await service({
    localStorage,
    C: {
      initCrypto: async () => {
        if (reject) throw new Error("INVALID_RECEIPT_KEY");
      },
    },
    request: async () => servedConfig(),
  });
  await assert.rejects(context.service.initialize(), /INVALID_RECEIPT_KEY/);
  assert.equal(localStorage.map.has("anonce.trust.v1"), false);
  assert.equal(vm.runInContext("trustFingerprint()", context), undefined);
  // The same server then pins normally once crypto accepts it.
  reject = false;
  await context.service.initialize();
  assert.equal(pinned(localStorage).v, 1);
  // A grown key set rejected by crypto does not enter the pin either.
  vm.runInContext("store.config = undefined", context);
  reject = true;
  const before = localStorage.map.get("anonce.trust.v1");
  const grown = servedConfig({
    deployment_id: pinned(localStorage).deployment_id,
    receipt_keys: [{ receipt_key_id: "k1" }, { receipt_key_id: "junk" }],
  });
  const original = context.request;
  vm.runInContext(
    "request = async () => (" + JSON.stringify(grown) + ")",
    context,
  );
  void original;
  await assert.rejects(context.service.initialize());
  assert.equal(localStorage.map.get("anonce.trust.v1"), before);
});
