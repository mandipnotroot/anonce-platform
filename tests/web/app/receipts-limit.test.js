// SPDX-License-Identifier: AGPL-3.0-only
import test from "node:test";
import assert from "node:assert/strict";
import { pendingFixture, service } from "../helpers/app-service.js";

const full = () =>
  Object.assign(Error("response limit"), {
    code: "QUOTA_EXHAUSTED",
    status: 409,
  });

async function pendingContext({
  error = full(),
  submitted = false,
  receipt,
  cached = false,
} = {}) {
  const descriptor = {
    deployment_id: "YQ",
    review_id: pendingFixture().reviewId,
    issuer_key_id: "Yg",
  };
  const remote = {
    ...pendingFixture(),
    issuancePayload: {},
    ...(submitted
      ? {
          submission: {
            review_id: pendingFixture().reviewId,
            issuer_key_id: descriptor.issuer_key_id,
            enc: pendingFixture().encrypted.enc,
            ciphertext: pendingFixture().encrypted.ciphertext,
          },
        }
      : {}),
  };
  let saved = { ...structuredClone(remote), ...(cached ? { receipt } : {}) };
  const paths = [],
    timers = [],
    issues = [],
    writes = [];
  let verifies = 0;
  const connect = async () => {
    const c = await service({
      loadSealed: async () => structuredClone(saved),
      saveSealed: async ({ value }) => {
        saved = structuredClone(value);
        writes.push(saved);
      },
      allEncrypted: async () => [
        { id: saved.pendingId, ciphertext: "sealed-local", record: saved },
      ],
      setTimeout: (fn, ms) => timers.push({ fn, ms }) && timers.length,
      request: async (path, options) => {
        paths.push(path);
        if (path === "/api/member/vault") {
          assert.equal(options, undefined);
          return {
            objects: [
              {
                id: remote.pendingId,
                ciphertext: "sealed-remote",
                record: remote,
              },
            ],
          };
        }
        assert.equal(options.anonymous, true);
        if (path === "/api/anon/receipts/lookup" && receipt) return receipt;
        throw error;
      },
      C: {
        verifyDescriptor: async () => descriptor,
        openVaultObject: async ({ object }) =>
          new TextEncoder().encode(JSON.stringify(object.record)),
        hashBytes: async () => new Uint8Array(32),
        responseHash: async () => new Uint8Array(32),
        getReceiptTrust: () => ({}),
        verifyReceipt: async ({ receipt: candidate }) => {
          verifies++;
          assert.equal(candidate.receipt_id, receipt.receipt_id);
          return candidate;
        },
      },
    });
    c.setSigned(async (path) => {
      issues.push(path);
      throw error;
    });
    return c;
  };
  return {
    c: await connect(),
    connect,
    saved: () => saved,
    verifies: () => verifies,
    paths,
    issues,
    writes,
    timers,
    pendingId: remote.pendingId,
  };
}

for (const resume of [false, true]) {
  test(`definitive issuance limit removes an existing pending response (${resume ? "resume" : "check and retry"})`, async () => {
    const h = await pendingContext();
    assert.equal((await h.c.service.listPendingResponses()).items.length, 1);
    if (resume) await h.c.service.processDueSubmissions();
    else {
      assert.equal(
        (await h.c.service.lookupReceipt({ pendingId: h.pendingId })).status,
        "pending",
      );
      const result = await h.c.service.submitResponse({
        pendingId: h.pendingId,
      });
      assert.equal(result.status, "limit_reached");
      assert.equal(result.pendingId, h.pendingId);
    }
    assert.equal(h.saved().terminal, "limit_reached");
    assert.equal(h.writes.length, 1, "terminal state is sealed locally");
    assert.equal(h.timers.length, 0);
    assert.equal(h.issues.length, 1);
    assert.equal(
      h.paths.some((p) => p.startsWith("/api/anon/")),
      false,
    );
    assert.equal((await h.c.service.listPendingResponses()).items.length, 0);
    assert.equal(
      (await h.c.service.lookupReceipt({ pendingId: h.pendingId })).status,
      "limit_reached",
    );
    await h.c.service.submitResponse({ pendingId: h.pendingId });
    await h.c.service.processDueSubmissions();
    assert.equal(h.issues.length, 1);
    // The older server copy must not resurrect the local terminal record.
    const reload = await h.connect();
    assert.equal((await reload.service.listPendingResponses()).items.length, 0);
    await reload.service.processDueSubmissions();
    assert.equal(
      (await reload.service.lookupReceipt({ pendingId: h.pendingId })).status,
      "limit_reached",
    );
    assert.equal(h.issues.length, 1);
  });
}

for (const error of [
  Object.assign(Error("rate limited"), { code: "RATE_LIMITED", status: 429 }),
  Object.assign(Error("rate quota"), { code: "QUOTA_EXHAUSTED", status: 429 }),
  Object.assign(Error("busy"), { code: "SERVER_BUSY", status: 503 }),
  Object.assign(Error("offline"), { code: "NETWORK_ERROR" }),
  Object.assign(Error("storage"), {
    code: "ACCOUNT_STORAGE_LIMIT",
    status: 409,
  }),
  Object.assign(Error("conflict"), { code: "CONFLICT", status: 409 }),
]) {
  test(`issuance ${error.code} is not a definitive response limit`, async () => {
    const h = await pendingContext({ error });
    const attempt = h.c.service.submitResponse({ pendingId: h.pendingId });
    if (error.status === 409) await assert.rejects(attempt);
    else {
      assert.equal((await attempt).status, "pending");
      assert.equal(h.timers.length, 1);
      assert.ok(h.saved().retryAfter > Date.now());
    }
    assert.equal(h.saved().terminal, undefined);
    assert.equal((await h.c.service.listPendingResponses()).items.length, 1);
  });
}

test("a definitive limit clears retry state after a transient issuance failure", async () => {
  const h = await pendingContext({
    error: Object.assign(Error("offline"), { code: "NETWORK_ERROR" }),
  });
  await h.c.service.submitResponse({ pendingId: h.pendingId });
  assert.equal(h.timers.length, 1);
  assert.equal(h.saved().retryAttempts, 1);
  const retryTime = h.saved().retryAfter;
  h.c.Date = { now: () => retryTime };
  h.c.setSigned(async () => {
    throw full();
  });
  const result = await h.c.service.submitResponse({ pendingId: h.pendingId });
  assert.equal(result.status, "limit_reached");
  assert.equal(h.saved().retryAttempts, undefined);
  assert.equal(h.saved().retryAfter, undefined);
  assert.equal((await h.c.service.listPendingResponses()).items.length, 0);
  await h.c.service.processDueSubmissions();
  assert.equal(h.timers.length, 1, "no additional retry was scheduled");
});

test("a submission rejection cannot discard a response whose receipt can be recovered", async () => {
  const receipt = { receipt_id: "accepted" };
  const h = await pendingContext({ submitted: true, receipt });
  await assert.rejects(h.c.service.submitResponse({ pendingId: h.pendingId }), {
    code: "QUOTA_EXHAUSTED",
  });
  assert.equal(h.saved().terminal, undefined);
  assert.equal(h.issues.length, 0);
  const accepted = await h.c.service.lookupReceipt({ pendingId: h.pendingId });
  assert.equal(accepted.status, "accepted");
  assert.equal(h.verifies(), 1);
  assert.equal((await h.c.service.listPendingResponses()).items.length, 0);
  assert.equal(
    (await h.c.service.submitResponse({ pendingId: h.pendingId })).status,
    "accepted",
  );
  assert.equal(h.verifies(), 2, "cached receipts are still verified");
});
