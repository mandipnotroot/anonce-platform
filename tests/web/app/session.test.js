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
  for (let i = 0; i < 10; i++) await Promise.resolve();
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
