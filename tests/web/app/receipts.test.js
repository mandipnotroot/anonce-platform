// SPDX-License-Identifier: AGPL-3.0-only
import test from "node:test";
import assert from "node:assert/strict";
import vm from "node:vm";
import {
  b64,
  deferred,
  pendingFixture,
  service,
  switchAccount,
} from "../helpers/app-service.js";

test("consecutive transient sends grow the retry window until terminal completion", async () => {
  const timers = [];
  let posts = 0,
    closed = false;
  const context = await service({
    loadSealed: async () => ({
      ...pendingFixture(),
      submission: {},
    }),
    request: async () => {
      posts++;
      throw Object.assign(Error("unavailable"), {
        code: closed ? "CLOSED" : "NETWORK_ERROR",
      });
    },
    C: { verifyDescriptor: async () => ({}) },
  });
  let now = 1000000;
  context.Date = { now: () => now };
  context.crypto.getRandomValues = (word) => word.fill(240000);
  context.setTimeout = (fn, ms) => timers.push({ fn, ms }) && timers.length;
  context.clearTimeout = () => {};
  const pendingId = b64(16);
  for (const window of [30000, 60000, 120000]) {
    await context.service.submitResponse({ pendingId });
    assert.equal(timers.at(-1).ms, 240000 % (window + 1));
    await context.service.submitResponse({ pendingId });
    assert.equal(posts, timers.length, "manual calls must respect backoff");
    now += timers.at(-1).ms;
  }
  assert.equal(
    vm.runInContext("attempts.get(" + JSON.stringify(pendingId) + ")", context),
    3,
  );
  closed = true;
  assert.equal(
    (await context.service.submitResponse({ pendingId })).status,
    "closed",
  );
  assert.equal(vm.runInContext("attempts.size", context), 0);
});

for (const method of ["submitResponse", "lookupReceipt"]) {
  for (const fails of [false, true]) {
    test(`${method} rejects stale anonymous ${fails ? "error" : "receipt"} without saving to B`, async () => {
      const entered = deferred(),
        resume = deferred();
      let writes = 0;
      const context = await service({
        loadSealed: async () => ({
          ...pendingFixture(),
          submission: {},
        }),
        saveSealed: async () => writes++,
        request: async (path, options) => {
          if (!path.startsWith("/api/anon/")) return {};
          assert.equal(options.anonymous, true);
          entered.resolve();
          return resume.promise;
        },
        C: { verifyDescriptor: async () => ({}) },
      });
      const work = context.service[method]({ pendingId: b64(16) });
      await entered.promise;
      await switchAccount(context);
      if (fails)
        resume.reject(
          Object.assign(Error("offline"), { code: "NETWORK_ERROR" }),
        );
      else resume.resolve({});
      await assert.rejects(work, { code: "SESSION_CHANGED" });
      assert.equal(writes, 0);
    });
  }
}

const portableReceipt = {
  v: 2,
  deployment_id: "YQ",
  receipt_id: "Yg",
  review_id: "Yw",
  descriptor_hash: "ZA",
  issuer_key_id: "ZQ",
  response_hash: "Zg",
  accepted_at: "1735689600",
  receipt_key_id: "Zw",
  signature: "aA",
};
const portableTrust = {
  v: 1,
  deployment_id: "YQ",
  receipt_key_id: "Zw",
  receipt_keys: [{ receipt_key_id: "Zw", receipt_public_key: "aQ" }],
};
test("cached and lookup receipts reverify descriptor, envelope and every expected context", async () => {
  for (const method of ["submitResponse", "lookupReceipt"])
    for (const cached of [false, true]) {
      let checks = 0,
        descriptors = 0;
      const pending = {
        pendingId: "Yg",
        reviewId: "Yw",
        descriptor: "e30",
        descriptorSignature: "YQ",
        revision: 1,
        encrypted: { enc: "YQ", ciphertext: "Yg" },
        submission: {
          review_id: "Yw",
          issuer_key_id: "ZQ",
          enc: "YQ",
          ciphertext: "Yg",
        },
        authorization: { serial: "secret" },
        ...(cached ? { receipt: portableReceipt } : {}),
      };
      const context = await service({
        loadSealed: async () => pending,
        request: async () => portableReceipt,
        C: {
          verifyDescriptor: async ({ expectedReviewId }) => {
            descriptors++;
            assert.equal(
              Buffer.from(expectedReviewId).toString("base64url"),
              "Yw",
            );
            return {
              deployment_id: "YQ",
              review_id: "Yw",
              issuer_key_id: "ZQ",
            };
          },
          hashBytes: async (value) => {
            assert.equal(Buffer.from(value).toString(), "{}");
            return new Uint8Array(32).fill(1);
          },
          responseHash: async (options) => {
            assert.equal(
              Buffer.from(options.ciphertext).toString("base64url"),
              "Yg",
            );
            return new Uint8Array(32).fill(2);
          },
          getReceiptTrust: () => portableTrust,
          verifyReceipt: async (options) => {
            checks++;
            for (const field of [
              "expectedDeploymentId",
              "expectedReviewId",
              "expectedDescriptorHash",
              "expectedIssuerKeyId",
              "expectedResponseHash",
            ])
              assert.ok(options[field] instanceof Uint8Array);
            throw Error("receipt mismatch");
          },
        },
      });
      await assert.rejects(
        context.service[method]({ pendingId: "Yg" }),
        /receipt mismatch/,
      );
      assert.equal(checks, 1);
      assert.ok(descriptors >= 1);
      pending.submission.ciphertext = "tampered";
      await assert.rejects(
        context.service[method]({ pendingId: "Yg" }),
        (e) => e.code === "INVALID_RECEIPT",
      );
    }
});
test("reviewer rejects receipt and identifier mismatches before decrypting", async () => {
  for (const badSignature of [false, true]) {
    let decrypts = 0;
    const context = await service({
      C: {
        openDescriptorContent: async () => ({ questions: [] }),
        verifyDescriptor: async () => ({
          deployment_id: "YQ",
          review_id: "Yw",
          issuer_key_id: "ZQ",
        }),
        hashBytes: async () => new Uint8Array(32),
        responseHash: async () => new Uint8Array(32),
        getReceiptTrust: () => portableTrust,
        verifyReceipt: async () => {
          if (badSignature) throw Error("signature");
          return { ...portableReceipt, receipt_id: "different" };
        },
        openVaultObject: async () =>
          new TextEncoder().encode(
            JSON.stringify({
              kind: "recipient",
              reviewId: "Yw",
              privateKey: "YQ",
            }),
          ),
        decryptResponse: async () => {
          decrypts++;
        },
      },
      request: async (path) =>
        path.startsWith("/api/public/")
          ? { descriptor: "e30", descriptor_signature: "YQ" }
          : path === "/api/member/vault"
            ? { objects: [{}] }
            : {
                items: [
                  {
                    id: "Yg",
                    accepted_at: "1735689600",
                    enc: "YQ",
                    ciphertext: "Yg",
                    receipt: {
                      ...portableReceipt,
                      // Matches the mocked descriptor hash, so only the
                      // signature or identifier can be at fault.
                      descriptor_hash: Buffer.alloc(32).toString("base64url"),
                    },
                  },
                ],
              },
    });
    context.setReviewKeys(async () => ({
      privateKey: new Uint8Array(32),
      contentKey: new Uint8Array(32),
    }));
    const result = await context.service.listResponses({ reviewId: "Yw" });
    assert.equal(decrypts, 0);
    assert.equal(result.items[0].acceptedAt, null);
    assert.equal(result.items[0].status, "invalid");
    assert.equal(result.items[0].answers.length, 0);
  }
});

test("concurrent and manual retries share a send and respect failure backoff", async () => {
  const timers = [];
  let posts = 0;
  const gate = deferred();
  let saved = { ...pendingFixture(), submission: {} };
  const context = await service({
    loadSealed: async () => structuredClone(saved),
    saveSealed: async ({ value }) => {
      saved = structuredClone(value);
    },
    request: async (path) => {
      assert.equal(path, "/api/anon/submissions");
      posts++;
      await gate.promise;
      throw Object.assign(Error("offline"), { code: "NETWORK_ERROR" });
    },
    C: { verifyDescriptor: async () => ({}) },
  });
  let now = 1000000;
  context.Date = { now: () => now };
  context.setTimeout = (fn, ms) => timers.push({ fn, ms }) && timers.length;
  context.clearTimeout = () => {};
  const pendingId = b64(16);
  const a = context.service.submitResponse({ pendingId });
  const b = context.service.submitResponse({ pendingId });
  gate.resolve();
  await Promise.all([a, b]);
  assert.equal(posts, 1);
  assert.equal(timers.length, 1);
  await context.service.submitResponse({ pendingId });
  assert.equal(posts, 1, "manual retry cannot bypass backoff");
  assert.equal(saved.retryAttempts, 1);
  assert.equal(saved.retryAfter, now + timers[0].ms);
  // Local retry metadata survives a queue restart and remains binding.
  context.service.stopQueue();
  await context.service.submitResponse({ pendingId });
  assert.equal(posts, 1);
  now = saved.retryAfter;
  await context.service.submitResponse({ pendingId });
  assert.equal(posts, 2);
  assert.equal(saved.retryAttempts, 2);
});

test("submission sends immediately after authorization and reports closure", async () => {
  const events = [];
  const p = pendingFixture();
  const context = await service({
    loadSealed: async () => p,
    request: async (path, options) => {
      events.push(path);
      assert.equal(path, "/api/anon/submissions");
      assert.equal(options.anonymous, true);
      throw Object.assign(Error("closed"), { code: "CLOSED" });
    },
  });
  vm.runInContext(
    `finishPending = async p => { p.submission = {}; return p; }`,
    context,
  );
  const result = await context.service.submitResponse({
    pendingId: p.pendingId,
  });
  assert.equal(result.status, "closed");
  assert.equal(events.length, 1);
});

test("resume sends pending submissions and respects persisted retry deadlines", async () => {
  const p = {
    ...pendingFixture(),
    submission: {},
  };
  let sends = 0;
  const timers = [];
  const context = await service({
    loadSealed: async () => p,
    request: async () => {
      sends++;
      throw Object.assign(Error("offline"), { code: "NETWORK_ERROR" });
    },
    C: { verifyDescriptor: async () => ({}) },
  });
  context.restored = p;
  vm.runInContext(`collectPending = async () => [restored]`, context);
  context.setTimeout = (fn, ms) => timers.push({ fn, ms }) && timers.length;
  context.clearTimeout = () => {};
  await context.service.processDueSubmissions();
  assert.equal(sends, 1);
  assert.ok(p.retryAfter > Date.now());
  context.service.stopQueue();
  await context.service.processDueSubmissions();
  assert.equal(
    sends,
    1,
    "restore must not skip an actual failure's retry deadline",
  );
  assert.equal(timers.length, 2);
});

test("lookup reads receipt status without sending a submission", async () => {
  const p = {
    ...pendingFixture(),
    submission: {},
  };
  const paths = [];
  const context = await service({
    loadSealed: async () => p,
    request: async (path) => {
      paths.push(path);
      throw Object.assign(Error("not found"), { code: "NOT_FOUND" });
    },
  });
  const result = await context.service.lookupReceipt({
    pendingId: p.pendingId,
  });
  assert.equal(result.status, "pending");
  assert.equal(paths.join(), "/api/anon/receipts/lookup");
});

test("restored issuance completes authorization and sends immediately", async () => {
  const events = [],
    receipt = { receipt_id: "accepted" };
  const p = { ...pendingFixture(), issuancePayload: {} };
  const context = await service({
    loadSealed: async () => p,
    request: async (path, options) => {
      events.push("anonymous");
      assert.equal(path, "/api/anon/submissions");
      assert.equal(options.anonymous, true);
      return receipt;
    },
    setTimeout: () =>
      assert.fail("successful submission must complete immediately"),
  });
  context.restored = p;
  context.events = events;
  vm.runInContext(
    `collectPending = async () => [restored];
    finishPending = async p => { events.push("authorized"); p.submission = {}; return p; };
    checkedReceipt = async (p, receipt) => ({status: "accepted", receipt});`,
    context,
  );
  await context.service.processDueSubmissions();
  assert.equal(events.join(), "authorized,anonymous");
});

test("pending lists report pending and closed submissions", async () => {
  const context = await service();
  context.records = [
    { ...pendingFixture(), submission: {} },
    { ...pendingFixture(), terminal: "closed" },
    { ...pendingFixture(), retryAfter: Date.now() + 600000, retryAttempts: 2 },
    { ...pendingFixture(), receipt: {} },
  ];
  vm.runInContext("collectPending = async () => records", context);
  const result = await context.service.listPendingResponses();
  assert.equal(
    Array.from(result.items, (p) => p.status).join(),
    "pending,closed,pending",
  );
});
