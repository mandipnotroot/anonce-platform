// SPDX-License-Identifier: AGPL-3.0-only
import test from "node:test";
import assert from "node:assert/strict";
import vm from "node:vm";
import { b64, service } from "../helpers/app-service.js";

const review = (extra = {}) => ({
  review_id: b64(16),
  org_id: "org",
  state: "published",
  ...extra,
});
async function reviewService(failure, items = [review()]) {
  const context = await service({
    request: async (path) =>
      path.endsWith("/reviews") ? { items, next: null } : items[0],
  });
  context.failure = failure;
  vm.runInContext(
    `initialize=async()=>({});
    publicDescriptor=async()=>{throw failure;};
    globalThis.reviews={getReview,listReviews};`,
    context,
  );
  return context;
}
const transient = [
  Object.assign(Error("offline"), { code: "NETWORK_ERROR" }),
  Object.assign(Error("down"), { code: "REQUEST_FAILED", status: 503 }),
];

for (const failure of transient) {
  test(`getReview rethrows transient ${failure.code} instead of reporting a locked review`, async () => {
    const context = await reviewService(failure);
    await assert.rejects(context.reviews.getReview({ reviewId: b64(16) }), {
      code: failure.code,
    });
  });
  test(`listReviews keeps the list when one review hits transient ${failure.code}`, async () => {
    const context = await reviewService(failure, [review(), review()]);
    const list = await context.reviews.listReviews({ orgId: "org" });
    assert.equal(list.items.length, 2);
    assert.equal(
      list.items.map((item) => item.contentState).join(),
      "locked,locked",
    );
  });
}

test("getReview still reports a permanently unreadable review as locked", async () => {
  const context = await reviewService(Error("unverifiable descriptor"));
  const view = await context.reviews.getReview({ reviewId: b64(16) });
  assert.equal(view.contentState, "locked");
});
