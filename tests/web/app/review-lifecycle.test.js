// SPDX-License-Identifier: AGPL-3.0-only
import test from "node:test";
import assert from "node:assert/strict";
import { b64, service } from "../helpers/app-service.js";

test("encrypted review lifecycle binds separate keys and keeps all content out of server payloads", async () => {
  const orgId = Buffer.alloc(16, 9).toString("base64url"),
    privateKey = new Uint8Array(32).fill(77),
    publicKey = new Uint8Array(32).fill(78);
  const marker = "PRIVATE-TITLE-MARKER",
    description = "PRIVATE-DESCRIPTION-MARKER",
    question = "PRIVATE-QUESTION-MARKER",
    choice = "PRIVATE-CHOICE-MARKER";
  let stored,
    keys,
    content,
    nonce = 0,
    recipientCalls = 0;
  const payloads = [],
    envelopes = [],
    opened = [];
  const clone = (value) => JSON.parse(JSON.stringify(value));
  const serverReview = () => ({
    id: stored.review_id,
    org_id: orgId,
    is_creator: true,
    encrypted_content: stored.encrypted_content,
    state: "draft",
    issuer_key_id: "issuer-key-id",
    issuer_public_key: "issuer-public-key",
    revision: String(envelopes.length),
    max_responses: stored.max_responses,
    opens_at: stored.opens_at ?? null,
    closes_at: stored.closes_at ?? null,
    issued_count: 0,
    accepted_count: 0,
  });
  const context = await service({
    request: async (path) => {
      if (path.includes("/content-recipients"))
        return { items: [{ membership_id: orgId }], next: null };
      if (path === "/api/member/vault")
        return { objects: [stored.vault_write.object] };
      return serverReview();
    },
    C: {
      verifyContentRecipient: async ({ recipient }) => recipient,
      sealReviewContentKey: async () => ({ ciphertext: "opaque-key" }),
      validateReviewContent: (value) => clone(value),
      generateRecipientKey: async () => {
        recipientCalls++;
        return { privateKey, publicKey };
      },
      sealVaultObject: async (options) => {
        keys = JSON.parse(new TextDecoder().decode(options.plaintext));
        assert.equal(options.revision, "1");
        assert.equal(
          Buffer.from(options.objectId).toString("base64url"),
          keys.review_id,
        );
        return {
          v: 1,
          id: keys.review_id,
          revision: "1",
          nonce: "vault-nonce",
          ciphertext: "opaque-vault",
        };
      },
      openVaultObject: async () =>
        new TextEncoder().encode(JSON.stringify(keys)),
      sealReviewContent: async (options) => {
        content = clone(options.content);
        assert.equal(
          Buffer.from(options.contentKey).toString("base64url"),
          keys.content_key,
        );
        assert.equal(
          Buffer.from(options.reviewId).toString("base64url"),
          keys.review_id,
        );
        assert.equal(Buffer.from(options.orgId).toString("base64url"), orgId);
        const envelope = {
          v: 1,
          nonce: String(++nonce),
          ciphertext: "opaque-content",
        };
        envelopes.push(envelope);
        return envelope;
      },
      openDraftContent: async (options) => {
        opened.push(options);
        return clone(content);
      },
      recipientPublicKey: async ({ privateKey: raw }) => {
        assert.deepEqual(Buffer.from(raw), Buffer.from(privateKey));
        return publicKey;
      },
      signDescriptor: async ({ descriptorBytes }) => {
        const descriptor = JSON.parse(
          new TextDecoder().decode(descriptorBytes),
        );
        assert.equal(descriptor.v, 3);
        assert.deepEqual(
          Object.keys(descriptor).sort(),
          [
            "v",
            "deployment_id",
            "review_id",
            "org_id",
            "reviewer_membership_id",
            "reviewer_certificate",
            "encrypted_content",
            "recipient_public_key",
            "issuer_key_id",
            "issuer_public_key",
          ].sort(),
        );
        assert.equal(descriptor.reviewer_membership_id, b64(16));
        assert.deepEqual(descriptor.encrypted_content, envelopes.at(-1));
        assert.equal(
          descriptor.recipient_public_key,
          Buffer.from(publicKey).toString("base64url"),
        );
        return new Uint8Array(64);
      },
    },
  });
  context.configureLifecycle();
  context.setSigned(async (_path, action, payload) => {
    payloads.push({ action, payload: clone(payload) });
    if (action === "review-create") {
      stored = clone(payload);
      throw Error("uncertain create");
    }
    if (action === "review-update") stored = { ...stored, ...clone(payload) };
    if (action === "review-publication-start")
      return {
        publication_id: orgId,
        recipient_count: 1,
        expires_at: "9999999999",
      };
    if (action === "review-publish") return { state: "published" };
    if (action === "review-publication-envelopes") return { ok: true };
    return serverReview();
  });
  await assert.rejects(
    context.lifecycle.createReview({ orgId, title: marker, maxResponses: 4 }),
    /uncertain create/,
  );
  const created = await context.lifecycle.createReview({
    orgId,
    title: "must not create another review",
    maxResponses: 4,
  });
  assert.equal(created.title, marker);
  const create = payloads[0].payload;
  assert.deepEqual(
    Object.keys(create).sort(),
    [
      "request_id",
      "review_id",
      "encrypted_content",
      "max_responses",
      "vault_write",
    ].sort(),
  );
  assert.equal(keys.review_id, create.review_id);
  assert.equal(keys.kind, "review-keys");
  assert.equal(keys.v, 1);
  assert.notEqual(keys.content_key, keys.recipient_private_key);
  assert.equal(
    keys.recipient_private_key,
    Buffer.from(privateKey).toString("base64url"),
  );
  await context.lifecycle.updateReview({
    reviewId: create.review_id,
    expectedRevision: "1",
    title: marker,
    description,
    questions: [
      {
        type: "single",
        text: question,
        required: true,
        options: [choice, "OTHER-PRIVATE-CHOICE"],
      },
    ],
    maxResponses: 5,
  });
  assert.equal(envelopes.length, 2);
  assert.notEqual(envelopes[0].nonce, envelopes[1].nonce);
  const update = payloads[1].payload;
  assert.deepEqual(
    Object.keys(update).sort(),
    [
      "request_id",
      "expected_revision",
      "encrypted_content",
      "max_responses",
      "opens_at",
      "closes_at",
    ].sort(),
  );
  await context.lifecycle.publishReview({
    reviewId: create.review_id,
    expectedRevision: "2",
  });
  const publish = payloads[2].payload;
  assert.deepEqual(
    Object.keys(publish).sort(),
    [
      "request_id",
      "expected_revision",
      "descriptor",
      "descriptor_signature",
    ].sort(),
  );
  assert.equal(recipientCalls, 1);
  assert.equal(opened.length, 3);
  assert.equal(envelopes.length, 2);
  for (const { payload } of payloads)
    for (const secret of [
      marker,
      description,
      question,
      choice,
      keys.content_key,
      keys.recipient_private_key,
    ])
      assert.ok(!JSON.stringify(payload).includes(secret));
});
