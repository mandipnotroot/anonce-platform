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

for (const membershipId of [undefined, "", "member", b64(32)]) {
  test(`publication rejects invalid certificate membership ID ${String(membershipId)} before keys, cache or mutation`, async () => {
    let keys = 0,
      caches = 0,
      mutations = 0;
    const context = await service({
      request: async () => ({ org_id: "org" }),
    });
    context.configureLifecycle();
    context.setState({
      accountId: "YQ",
      session: { memberships: [{ org_id: "org", id: b64(16) }] },
    });
    context.certificate = { membership_id: membershipId, certificate: "cert" };
    context.countCache = () => caches++;
    vm.runInContext(
      `ensureCertificate=async()=>certificate;cacheState=async()=>countCache();`,
      context,
    );
    context.setReviewKeys(async () => {
      keys++;
      throw Error("must reject before keys");
    });
    context.setSigned(async () => mutations++);
    await assert.rejects(
      context.lifecycle.publishReview({
        reviewId: b64(16),
        expectedRevision: 1,
      }),
      { code: "KEY_UNAVAILABLE" },
    );
    assert.equal(keys, 0);
    assert.equal(caches, 0);
    assert.equal(mutations, 0);
  });
}

for (const fails of [false, true]) {
  test(`publication ${fails ? "error" : "success"} after account switch cannot cache or finalize under B`, async () => {
    const entered = deferred(),
      resume = deferred();
    let mutations = 0,
      caches = 0;
    const context = await service({ request: async () => ({}) });
    context.configureLifecycle();
    context.setSigned(async () => {
      mutations++;
      entered.resolve();
      return resume.promise;
    });
    context.countCache = () => caches++;
    vm.runInContext(`cacheState=async()=>countCache();`, context);
    const work = context.service.sendPublication(b64(16), { start: {} });
    await entered.promise;
    await switchAccount(context);
    if (fails)
      resume.reject(Object.assign(Error("forbidden"), { status: 403 }));
    else
      resume.resolve({
        publication_id: b64(16),
        recipient_count: 1,
        expires_at: "9999999999",
      });
    await assert.rejects(work, { code: "SESSION_CHANGED" });
    assert.equal(mutations, 1);
    assert.equal(caches, 0);
  });
}

test("rate-limited publication batch retains exact payload and cursor for resume", async () => {
  const context = await service();
  context.configureLifecycle();
  const batch = {
    request_id: "batch",
    publication_id: "snapshot",
    content_key_envelopes: [{ ciphertext: "randomized" }],
  };
  const pending = {
    start: { request_id: "start", expected_revision: "2" },
    publicationId: "snapshot",
    count: 2,
    uploaded: 1,
    after: "previous",
    next: null,
    batch,
  };
  const state = { pendingReviewPublishes: { review: pending } };
  context.setState(state);
  let limited = true;
  const sent = [];
  context.setSigned(async (_path, action, body) => {
    if (action === "review-publication-envelopes") {
      sent.push(JSON.stringify(body));
      if (limited) throw Object.assign(Error("rate limit"), { status: 429 });
      return { ok: true };
    }
    return { state: "published" };
  });
  await assert.rejects(context.service.sendPublication("review", pending), {
    status: 429,
  });
  assert.equal(state.pendingReviewPublishes.review, pending);
  assert.equal(pending.batch, batch);
  assert.equal(pending.after, "previous");
  assert.equal(pending.uploaded, 1);
  limited = false;
  await context.service.sendPublication("review", pending);
  assert.equal(sent[0], sent[1]);
  assert.equal(state.pendingReviewPublishes.review, undefined);
});

test("publication rejects an empty snapshot without discarding the exact start", async () => {
  const context = await service();
  context.configureLifecycle();
  const pending = { start: { request_id: "start" }, uploaded: 0 };
  const state = { pendingReviewPublishes: { review: pending } };
  context.setState(state);
  context.setSigned(async () => ({
    publication_id: Buffer.alloc(16, 1).toString("base64url"),
    recipient_count: 0,
    expires_at: "9999999999",
  }));
  await assert.rejects(context.service.sendPublication("review", pending), {
    code: "KEY_UNAVAILABLE",
  });
  assert.equal(pending.publicationId, undefined);
  assert.equal(state.pendingReviewPublishes.review, pending);
});

test("frozen publication bounds pages and crypto concurrency and retries exact unacknowledged batches", async () => {
  const ids = Array.from({ length: 201 }, (_, i) => {
    const value = Buffer.alloc(16);
    value.writeUInt32BE(i + 1, 12);
    return value.toString("base64url");
  }).sort();
  const paths = [],
    batches = [];
  let inflight = 0,
    peak = 0,
    calls = 0;
  const context = await service({
    request: async (path) => {
      paths.push(path);
      const url = new URL(path, "https://example.test");
      assert.equal(url.searchParams.get("publication_id"), ids[0]);
      const after = url.searchParams.get("after");
      const offset = after ? ids.indexOf(after) + 1 : 0;
      const page = ids.slice(offset, offset + 100);
      return {
        items: page.map((membership_id) => ({ membership_id })),
        next: offset + page.length < ids.length ? page.at(-1) : null,
      };
    },
    C: {
      verifyContentRecipient: async ({ recipient }) => ({
        membershipId: recipient.membership_id,
        encryptionPublicKey: new Uint8Array(32),
      }),
      sealReviewContentKey: async ({ membershipId }) => {
        peak = Math.max(peak, ++inflight);
        await Promise.resolve();
        inflight--;
        return { membership_id: membershipId, ciphertext: `random-${++calls}` };
      },
    },
  });
  context.configureLifecycle();
  context.setReviewKeys(async () => ({ contentKey: new Uint8Array(32) }));
  const pending = {
    start: { descriptor: "YQ", expected_revision: "2" },
    orgId: "YQ",
    uploaded: 0,
  };
  const state = { pendingReviewPublishes: { review: pending } };
  context.setState(state);
  let malformed = true;
  context.setSigned(async (_path, action, payload) => {
    if (action === "review-publication-start")
      return {
        publication_id: ids[0],
        recipient_count: 201,
        expires_at: "9999999999",
      };
    if (action === "review-publication-envelopes") {
      batches.push(JSON.stringify(payload));
      if (malformed) return {};
      return { ok: true };
    }
    assert.deepEqual(Object.keys(payload).sort(), [
      "expected_revision",
      "publication_id",
      "request_id",
    ]);
    return { state: "published" };
  });
  await assert.rejects(context.service.sendPublication("review", pending));
  assert.equal(pending.uploaded, 0);
  assert.equal(calls, 100);
  malformed = false;
  await context.service.sendPublication("review", pending);
  assert.equal(batches[0], batches[1]);
  assert.deepEqual(
    batches.slice(1).map((b) => JSON.parse(b).content_key_envelopes.length),
    [100, 100, 1],
  );
  assert.equal(paths.length, 3);
  assert.equal(calls, 201);
  assert.ok(peak <= 8);
  assert.equal(state.pendingReviewPublishes.review, undefined);
});

for (const change of ["generation", "owner"]) {
  test(`publication ignores a delayed start after session ${change} changes`, async () => {
    const context = await service();
    context.configureLifecycle();
    const pending = { start: { request_id: b64(16) }, uploaded: 0 };
    const owner = { pendingReviewPublishes: { review: pending } };
    context.setState(owner);
    const start = deferred();
    context.setSigned(() => start.promise);
    const sending = context.service.sendPublication("review", pending);
    if (change === "generation")
      vm.runInContext("store.generation++;", context);
    else context.setState({ pendingReviewPublishes: {} });
    start.resolve({
      publication_id: b64(16),
      recipient_count: 1,
      expires_at: "9999999999",
    });
    await assert.rejects(sending, { code: "SESSION_CHANGED" });
    assert.equal(pending.publicationId, undefined);
    assert.equal(owner.pendingReviewPublishes.review, pending);
  });
}

test("recipient directory fetches all pages and rejects duplicate IDs and repeated cursors", async () => {
  const first = Buffer.alloc(16, 1).toString("base64url");
  const second = Buffer.alloc(16, 2).toString("base64url");
  const paths = [];
  const context = await service({
    request: async (path) => {
      paths.push(path);
      return paths.length === 1
        ? { items: [{ membership_id: first }], next: first }
        : { items: [{ membership_id: second }], next: null };
    },
    C: { verifyContentRecipient: async ({ recipient }) => recipient },
  });
  assert.equal(
    (
      await context.service.contentRecipients(
        "review",
        "YQ",
        "snapshot",
        undefined,
        2,
      )
    ).recipients.length,
    1,
  );
  await context.service.contentRecipients("review", "YQ", "snapshot", first, 1);
  assert.ok(paths[1].endsWith("&after=" + first));
  for (const page of [
    { items: [{ membership_id: first }, { membership_id: first }], next: null },
    { items: [{ membership_id: first }], next: "bad" },
    { items: [{ membership_id: first }], next: null },
    { items: [], next: first },
    { items: Array(101).fill({ membership_id: first }), next: first },
    {
      items: [{ membership_id: first }, { membership_id: second }],
      next: second,
    },
  ]) {
    const invalid = await service({
      request: async () => page,
      C: { verifyContentRecipient: async ({ recipient }) => recipient },
    });
    await assert.rejects(
      invalid.service.contentRecipients(
        "review",
        "YQ",
        "snapshot",
        undefined,
        2,
      ),
      {
        code: "KEY_UNAVAILABLE",
      },
    );
  }
});
test("publication clears definitive failures and preserves uncertain start payloads", async () => {
  const context = await service();
  context.configureLifecycle();
  const payload = { start: { request_id: "first", expected_revision: "2" } };
  const state = { pendingReviewPublishes: { review: payload } };
  context.setState(state);
  const sent = [];
  context.setSigned(async (_path, _action, body) => {
    sent.push(body);
    throw Object.assign(Error("expired"), { status: 410 });
  });
  await assert.rejects(context.service.sendPublication("review", payload), {
    status: 410,
  });
  assert.deepEqual(sent, [payload.start]);
  assert.equal(state.pendingReviewPublishes.review, undefined);
  state.pendingReviewPublishes.review = payload;
  context.setSigned(async (_path, _action, body) => {
    assert.equal(body, payload.start);
    throw Object.assign(Error("network"), { code: "NETWORK_ERROR" });
  });
  await assert.rejects(context.service.sendPublication("review", payload), {
    code: "NETWORK_ERROR",
  });
  assert.equal(state.pendingReviewPublishes.review, payload);
});
test("rejected publication rebuilds corrected revision while unknown outcomes retry exact bytes", async () => {
  const context = await service({
    request: async (path) =>
      path.includes("content-recipients")
        ? {
            items: [
              { membership_id: Buffer.alloc(16, 1).toString("base64url") },
            ],
            next: null,
          }
        : {
            org_id: "YQ",
            encrypted_content: {},
            issuer_key_id: "issuer",
            issuer_public_key: "public",
          },
    C: {
      verifyContentRecipient: async ({ recipient }) => recipient,
      sealReviewContentKey: async () => ({ ciphertext: "opaque-key" }),
      openDraftContent: async () => ({}),
      validateReviewContent: () => {},
      recipientPublicKey: async () => new Uint8Array(32),
      signDescriptor: async () => new Uint8Array(64),
    },
  });
  context.configureLifecycle();
  context.setReviewKeys(async () => ({
    contentKey: new Uint8Array(32),
    privateKey: new Uint8Array(32),
  }));
  const state = { accountId: "YQ", membershipSeed: new Uint8Array(32) };
  context.setState(state);
  const sent = [];
  let error = Object.assign(Error("revision"), {
    code: "REVISION_CONFLICT",
    status: 409,
  });
  context.setSigned(async (_path, _action, payload) => {
    sent.push(payload);
    if (error) throw error;
    return _action === "review-publication-start"
      ? {
          publication_id: Buffer.alloc(16, 1).toString("base64url"),
          recipient_count: 1,
          expires_at: "9999999999",
        }
      : _action === "review-publication-envelopes"
        ? { ok: true }
        : { state: "published" };
  });
  await assert.rejects(
    context.lifecycle.publishReview({ reviewId: "Yg", expectedRevision: "1" }),
    { status: 409 },
  );
  assert.equal(state.pendingReviewPublishes.Yg, undefined);
  error = Object.assign(Error("unknown"), {
    code: "REQUEST_FAILED",
    status: 503,
  });
  await assert.rejects(
    context.lifecycle.publishReview({ reviewId: "Yg", expectedRevision: "2" }),
    { status: 503 },
  );
  assert.equal(sent[1].expected_revision, "2");
  assert.notEqual(sent[0].request_id, sent[1].request_id);
  assert.equal(state.pendingReviewPublishes.Yg.start, sent[1]);
  error = Object.assign(Error("reply"), { code: "INVALID_RESPONSE" });
  await assert.rejects(
    context.lifecycle.publishReview({ reviewId: "Yg", expectedRevision: "3" }),
    { code: "INVALID_RESPONSE" },
  );
  assert.equal(sent[2], sent[1]);
  error = undefined;
  await context.lifecycle.publishReview({
    reviewId: "Yg",
    expectedRevision: "3",
  });
  assert.equal(sent[3], sent[1]);
  assert.equal(state.pendingReviewPublishes.Yg, undefined);
});
