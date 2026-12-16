// SPDX-License-Identifier: AGPL-3.0-only
import test from "node:test";
import assert from "node:assert/strict";
import vm from "node:vm";
import { service } from "../helpers/app-service.js";

const zeroed = (bytes) => bytes.every((byte) => byte === 0);

async function ambiguousCreate() {
  const payloads = [];
  const context = await service({
    request: async (path) => {
      if (path.startsWith("/api/member/reviews/"))
        throw Object.assign(Error("missing"), { code: "NOT_FOUND" });
      return {};
    },
    C: {
      generateRecipientKey: async () => ({ privateKey: new Uint8Array(32) }),
      sealVaultObject: async () => ({}),
      sealReviewContent: async () => ({}),
      validateReviewContent: (content) => content,
    },
  });
  vm.runInContext(`initialize=async()=>({});cacheState=async()=>{};`, context);
  context.setState({
    accountId: "YQ",
    masterKey: new Uint8Array(32).fill(1),
    session: {},
  });
  context.setSigned(async (_path, _action, payload) => {
    payloads.push(payload);
    if (payloads.length === 1)
      throw Object.assign(Error("offline"), { code: "NETWORK_ERROR" });
    return { review_id: payload.review_id };
  });
  await assert.rejects(
    context.lifecycle.createReview({ orgId: "org", title: "T" }),
    { code: "NETWORK_ERROR" },
  );
  const [pending] = context.internals.pendingCreates.values();
  assert.ok(!zeroed(pending.contentKey));
  return { context, payloads, pending };
}

test("a replaced sign-in state keeps the unconfirmed review key for the retry", async () => {
  const { context, payloads, pending } = await ambiguousCreate();
  // Password change or re-login: the old state is wiped and replaced.
  vm.runInContext(
    `wipeState(store.state);store.state={accountId:'YQ',masterKey:new Uint8Array(32).fill(1),session:{}};`,
    context,
  );
  assert.ok(!zeroed(pending.contentKey));
  await context.lifecycle.createReview({ orgId: "org", title: "T" });
  assert.equal(payloads.length, 2);
  assert.equal(payloads[1].request_id, payloads[0].request_id);
  assert.equal(payloads[1].review_id, payloads[0].review_id);
  assert.ok(!zeroed(pending.contentKey));
});

test("logout zeroes unconfirmed review keys in the map and in the signed-in state", async () => {
  const { context, pending } = await ambiguousCreate();
  assert.equal(context.internals.store.state.pendingReviewCreates.org, pending);
  await context.service.logout();
  assert.ok(zeroed(pending.contentKey));
  assert.equal(context.internals.pendingCreates.size, 0);
});
