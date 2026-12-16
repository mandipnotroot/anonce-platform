// SPDX-License-Identifier: AGPL-3.0-only
import test from "node:test";
import assert from "node:assert/strict";
import { service } from "../helpers/app-service.js";

const failure = (code, status) => Object.assign(Error(code), { code, status });

// Records the request_id of each signed mutation and fails with `outcomes[i]`.
async function recordingService(outcomes) {
  const context = await service({ request: async () => ({}) });
  const seen = [];
  context.setSigned(async (path, action, payload) => {
    seen.push({ path, action, payload });
    const outcome = outcomes[seen.length - 1];
    if (outcome instanceof Error) throw outcome;
    return outcome;
  });
  return { context, seen };
}

test("identical mutation retried after a lost response reuses its request id and returns the replayed result", async () => {
  const { context, seen } = await recordingService([
    failure("NETWORK_ERROR"),
    { org_id: "replayed" },
  ]);
  await assert.rejects(context.mutations.createOrganization({ name: "Org" }), {
    code: "NETWORK_ERROR",
  });
  const result = await context.mutations.createOrganization({ name: "Org" });
  assert.equal(result.org_id, "replayed");
  assert.equal(seen.length, 2);
  assert.equal(seen[1].payload.request_id, seen[0].payload.request_id);
  assert.deepEqual(seen[1].payload, seen[0].payload);
});

test("ambiguous server errors keep the request id for the retry", async () => {
  for (const status of [500, 502, 503]) {
    const { context, seen } = await recordingService([
      failure("REQUEST_FAILED", status),
      {},
    ]);
    await assert.rejects(
      context.mutations.addMember({ orgId: "o", email: "a@b.test", role: "r" }),
      { status },
    );
    await context.mutations.addMember({
      orgId: "o",
      email: "a@b.test",
      role: "r",
    });
    assert.equal(seen[1].payload.request_id, seen[0].payload.request_id);
  }
});

test("success and definitive rejections drop the request id", async () => {
  for (const outcome of [{}, failure("INVALID_NAME", 400)]) {
    const { context, seen } = await recordingService([
      failure("NETWORK_ERROR"),
      outcome,
      {},
    ]);
    await assert.rejects(context.mutations.createOrganization({ name: "O" }));
    await context.mutations.createOrganization({ name: "O" }).catch(() => {});
    await context.mutations.createOrganization({ name: "O" });
    assert.equal(seen[1].payload.request_id, seen[0].payload.request_id);
    assert.notEqual(seen[2].payload.request_id, seen[1].payload.request_id);
  }
});

test("a changed payload or path never reuses a pending request id", async () => {
  const { context, seen } = await recordingService([
    failure("NETWORK_ERROR"),
    {},
    {},
  ]);
  await assert.rejects(context.mutations.createOrganization({ name: "One" }));
  await context.mutations.createOrganization({ name: "Two" });
  await context.mutations.closeReview({ reviewId: "r", expectedRevision: 1 });
  assert.equal(new Set(seen.map((s) => s.payload.request_id)).size, 3);
});

test("sign-out forgets retry identifiers", async () => {
  const { context } = await recordingService([failure("NETWORK_ERROR")]);
  await assert.rejects(context.mutations.createOrganization({ name: "Org" }));
  assert.equal(context.internals.store.requestIds.size, 1);
  await context.service.logout();
  assert.equal(context.internals.store.requestIds.size, 0);
});

test("member listing sends the encoded cursor and returns the server cursor", async () => {
  const paths = [];
  const context = await service({
    request: async (path) => {
      paths.push(path);
      return {
        items: [{ id: "m" }],
        next: path.includes("after") ? null : "n+",
      };
    },
  });
  const first = await context.mutations.listMembers({ orgId: "org" });
  assert.deepEqual(JSON.parse(JSON.stringify(first)), {
    items: [{ id: "m" }],
    next: "n+",
  });
  const second = await context.mutations.listMembers({
    orgId: "org",
    after: first.next,
  });
  assert.equal(second.next, null);
  assert.deepEqual(paths, [
    "/api/member/orgs/org/members",
    "/api/member/orgs/org/members?after=n%2B",
  ]);
});
