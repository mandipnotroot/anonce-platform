// SPDX-License-Identifier: AGPL-3.0-only
import test from "node:test";
import assert from "node:assert/strict";
import { service } from "../helpers/app-service.js";

const resumable = [401, 403, 408, 429, 500, 503];
const definitive = [400, 404, 409, 410, 422];

async function rejectedPublication(status) {
  const context = await service();
  context.configureLifecycle();
  const pending = { start: { request_id: "start" }, uploaded: 0 };
  const state = { pendingReviewPublishes: { review: pending } };
  context.setState(state);
  context.setSigned(async () => {
    throw Object.assign(Error("rejected"), { status });
  });
  await assert.rejects(context.service.sendPublication("review", pending), {
    status,
  });
  return state;
}

for (const status of resumable)
  test(`publication keeps resumable progress after HTTP ${status}`, async () => {
    const state = await rejectedPublication(status);
    assert.ok(state.pendingReviewPublishes.review);
  });

for (const status of definitive)
  test(`publication drops staged progress after definitive HTTP ${status}`, async () => {
    const state = await rejectedPublication(status);
    assert.equal(state.pendingReviewPublishes.review, undefined);
  });
