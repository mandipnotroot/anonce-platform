// SPDX-License-Identifier: AGPL-3.0-only
import test from "node:test";
import assert from "node:assert/strict";
import { service } from "../helpers/app-service.js";

test("review keys require authoritative vault and exact review binding", async () => {
  const reviewId = Buffer.alloc(16, 1).toString("base64url"),
    key = Buffer.alloc(32, 2).toString("base64url");
  for (const change of [
    {},
    { review_id: Buffer.alloc(16, 3).toString("base64url") },
    { content_key: "YQ" },
    { extra: true },
  ]) {
    let localReads = 0;
    const context = await service({
      loadSealed: async () => {
        localReads++;
        throw Error("must not read local");
      },
      request: async () => ({ objects: [{ id: reviewId, revision: "1" }] }),
      C: {
        openVaultObject: async () =>
          new TextEncoder().encode(
            JSON.stringify({
              v: 1,
              kind: "review-keys",
              review_id: reviewId,
              content_key: key,
              recipient_private_key: key,
              ...change,
            }),
          ),
      },
    });
    if (Object.keys(change).length)
      await assert.rejects(
        context.service.reviewKeys(reviewId),
        (e) => e.code === "KEY_UNAVAILABLE",
      );
    else
      assert.equal(
        (await context.service.reviewKeys(reviewId)).contentKey.length,
        32,
      );
    assert.equal(localReads, 0);
  }
});
test("missing and unreadable authoritative review keys fail closed", async () => {
  const reviewId = Buffer.alloc(16, 1).toString("base64url");
  for (const objects of [
    [],
    [{ id: reviewId, revision: "2" }],
    [{ id: reviewId, revision: "1" }],
  ]) {
    const context = await service({
      request: async () => ({ objects }),
      C: {
        openVaultObject: async () => {
          throw Error("private provider detail");
        },
      },
    });
    await assert.rejects(
      context.service.reviewKeys(reviewId),
      (e) =>
        e.code === "KEY_UNAVAILABLE" &&
        !e.message.includes("private provider detail"),
    );
  }
});
test("vault keys verify derived identity binding and reject registered encryption mismatch", async () => {
  let verified = 0;
  const publicKey = new Uint8Array(32).fill(4);
  const context = await service({
    C: {
      membershipPublicKey: async () => new Uint8Array(32).fill(3),
      memberEncryptionPublicKey: async () => publicKey,
      verifyMemberEncryptionKeyBinding: async (args) => {
        verified++;
        assert.deepEqual(
          Buffer.from(args.encryptionPublicKey),
          Buffer.from(publicKey),
        );
      },
    },
  });
  context.configureLifecycle();
  const state = {
    accountId: "YQ",
    membershipSeed: new Uint8Array(32),
    encryptionPrivateKey: new Uint8Array(32),
  };
  const vault = {
    encryption_public_key: Buffer.from(publicKey).toString("base64url"),
    encryption_key_signature: "YQ",
  };
  await context.service.validateMemberKeys(state, vault);
  assert.equal(verified, 1);
  await assert.rejects(
    context.service.validateMemberKeys(state, {
      ...vault,
      encryption_public_key: "wrong",
    }),
    { code: "KEY_UNAVAILABLE" },
  );
  assert.equal(verified, 1);
});
