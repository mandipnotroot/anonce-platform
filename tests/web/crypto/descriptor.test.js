// SPDX-License-Identifier: AGPL-3.0-only
import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { CryptoError, fromBase64url } from "../../../web/js/crypto/index.js";
import { chacha20poly1305 } from "@noble/ciphers/chacha.js";
import {
  c,
  bytes,
  b64,
  deploymentId,
  accountId,
  reviewId,
  ca,
  init,
  membership,
  certificate,
  recipient,
  contentKey,
  content,
  encrypted_content,
  descriptorJSON,
  descriptorBytes,
  descriptorSignature,
  descriptor,
  importIsolated,
  testdata,
} from "../helpers/crypto-fixtures.js";

test("protocol content byte and count ceilings accept exact boundaries", () => {
  const question = {
    id: "q",
    type: "single",
    label: "界".repeat(666) + "xx",
    required: false,
    choices: Array.from({ length: 100 }, (_, i) => ({
      id: String(i),
      label: "界".repeat(333) + "x",
    })),
  };
  const review = {
    v: 1,
    title: "T",
    description: "x".repeat(65536),
    questions: [question],
  };
  c.validateReviewContent(review);
  for (const changed of [
    { ...question, label: question.label + "x" },
    {
      ...question,
      choices: [...question.choices, { id: "extra", label: "X" }],
    },
    {
      ...question,
      choices: [
        { id: "a", label: "x".repeat(1001) },
        { id: "b", label: "B" },
      ],
    },
  ])
    assert.throws(
      () => c.validateReviewContent({ ...review, questions: [changed] }),
      CryptoError,
    );
  c.validateReviewContent({
    ...review,
    description: "",
    questions: Array.from({ length: 500 }, (_, i) => ({
      id: String(i),
      type: "text",
      label: "Q",
      required: false,
      choices: [],
    })),
  });
  const exact = {
    ...review,
    description: "",
    questions: Array.from({ length: 250 }, (_, i) => ({
      id: String(i),
      type: "text",
      label: "x".repeat(1950),
      required: false,
      choices: [],
    })),
  };
  const remaining =
    c.DEFAULT_LIMITS.max_review_bytes - c.utf8(JSON.stringify(exact)).length;
  exact.description = "x".repeat(remaining);
  c.validateReviewContent(exact);
  assert.throws(
    () =>
      c.validateReviewContent({
        ...exact,
        description: exact.description + "x",
      }),
    CryptoError,
  );
});

test("member content HPKE rejects tampering, transplantation and noncanonical envelopes", async () => {
  const pair = await c.generateMemberEncryptionKeyPair();
  const args = {
    descriptorBytes,
    orgId: accountId,
    reviewId,
    membershipId: accountId,
    encryptionPublicKey: pair.publicKey,
    contentKey,
  };
  const envelope = await c.sealReviewContentKey(args);
  const open = {
    descriptor,
    descriptorBytes,
    membershipId: accountId,
    encryptionPrivateKey: pair.privateKey,
    envelope,
  };
  assert.deepEqual(await c.openReviewContentKey(open), contentKey);
  await assert.rejects(
    c.openReviewContentKey({
      ...open,
      descriptor: structuredClone(descriptor),
    }),
  );
  await assert.rejects(
    c.openReviewContentKey({ ...open, encryptionPrivateKey: bytes(32, 8) }),
  );
  for (const field of [
    "membership_id",
    "encryption_key_id",
    "enc",
    "ciphertext",
  ]) {
    const changed = fromBase64url(envelope[field]);
    changed[0] ^= 1;
    await assert.rejects(
      c.openReviewContentKey({
        ...open,
        envelope: { ...envelope, [field]: b64(changed) },
      }),
    );
    await assert.rejects(
      c.openReviewContentKey({
        ...open,
        envelope: { ...envelope, [field]: envelope[field] + "=" },
      }),
    );
  }
  for (const invalid of [
    { ...envelope, v: 2 },
    { ...envelope, extra: 1 },
    { ...envelope, ciphertext: b64(bytes(47)) },
  ]) {
    await assert.rejects(
      c.openReviewContentKey({ ...open, envelope: invalid }),
    );
  }
  for (const field of [
    "descriptorBytes",
    "orgId",
    "reviewId",
    "membershipId",
  ]) {
    const changed = args[field].slice();
    changed[0] ^= 1;
    const transplanted = await c.sealReviewContentKey({
      ...args,
      [field]: changed,
    });
    await assert.rejects(
      c.openReviewContentKey({ ...open, envelope: transplanted }),
    );
  }
  const wrongContent = await c.sealReviewContentKey({
    ...args,
    contentKey: bytes(32, 8),
  });
  await assert.rejects(
    c.openReviewContentKey({ ...open, envelope: wrongContent }),
  );
  // Independent module instance changes only deployment context.
  const other = await importIsolated();
  await other.initCrypto({ ...init, deploymentId: bytes(32, 9) });
  const foreign = await other.sealReviewContentKey(args);
  await assert.rejects(c.openReviewContentKey({ ...open, envelope: foreign }));
});

test("content key is independent; encryption authenticates context, key and envelope", async () => {
  assert.notDeepEqual(contentKey, recipient.privateKey);
  assert.deepEqual(
    await c.recipientPublicKey({ privateKey: recipient.privateKey }),
    recipient.publicKey,
  );
  const args = { reviewId, orgId: accountId, contentKey, content };
  const first = await c.sealReviewContent(args),
    second = await c.sealReviewContent(args);
  assert.notEqual(first.nonce, second.nonce);
  assert.deepEqual(
    await c.openDraftContent({
      ...args,
      contentKey: b64(contentKey),
      encryptedContent: first,
    }),
    content,
  );
  for (const change of [
    { reviewId: bytes(16, 9) },
    { orgId: bytes(16, 9) },
    { contentKey: recipient.privateKey },
    { contentKey: b64(contentKey) + "=" },
  ]) {
    await assert.rejects(
      c.openDraftContent({ ...args, encryptedContent: first, ...change }),
      CryptoError,
    );
  }
  for (const change of [
    { v: 2 },
    { nonce: "AB" },
    { extra: true },
    { ciphertext: b64(bytes(15)) },
    { ciphertext: b64(bytes(32785)) },
  ]) {
    await assert.rejects(
      c.openDraftContent({
        ...args,
        encryptedContent: { ...first, ...change },
      }),
      CryptoError,
    );
  }
  const tampered = fromBase64url(first.ciphertext);
  tampered[0] ^= 1;
  await assert.rejects(
    c.openDraftContent({
      ...args,
      encryptedContent: { ...first, ciphertext: b64(tampered) },
    }),
    CryptoError,
  );
  const other = await importIsolated();
  await other.initCrypto({ ...init, deploymentId: bytes(32, 99) });
  await assert.rejects(
    other.openDraftContent({ ...args, encryptedContent: first }),
    other.CryptoError,
  );
});

test("content validation enforces exact schema, UTF8 byte bounds and draft versus publication", async () => {
  assert.deepEqual(
    c.validateReviewContent({ ...content, questions: [] }).questions,
    [],
  );
  assert.throws(
    () =>
      c.validateReviewContent({ ...content, questions: [] }, { publish: true }),
    CryptoError,
  );
  const q = content.questions[0];
  const invalid = [
    { ...content, v: 2 },
    { ...content, extra: true },
    { ...content, title: "" },
    { ...content, title: "界".repeat(101) },
    { ...content, title: "\ud800" },
    { ...content, description: "x".repeat(65537) },
    { ...content, questions: Array(501).fill(q) },
    { ...content, questions: [q, q] },
    ...[
      { id: "" },
      { id: "x".repeat(101) },
      { label: "x".repeat(2001) },
      { required: 1 },
      { type: "other" },
      { extra: 1 },
      { choices: [{ id: "a", label: "A" }] },
    ].map((change) => ({ ...content, questions: [{ ...q, ...change }] })),
    {
      ...content,
      questions: [
        {
          ...q,
          type: "single",
          choices: [
            { id: "a", label: "A" },
            { id: "a", label: "B" },
          ],
        },
      ],
    },
    {
      ...content,
      questions: Array.from({ length: 270 }, (_, i) => ({
        ...q,
        id: String(i),
        label: "x".repeat(2000),
      })),
    },
  ];
  for (const value of invalid)
    assert.throws(() => c.validateReviewContent(value), CryptoError);
  const nonce = bytes(12),
    aad = c.encodeContext("review-content", [
      deploymentId,
      accountId,
      reviewId,
      c.u64be(1),
    ]);
  for (const plaintext of [
    c.utf8('{"v":1,"v":1}'),
    new Uint8Array([0xff]),
    c.utf8(JSON.stringify({ ...content, extra: 1 })),
  ]) {
    const encryptedContent = {
      v: 1,
      nonce: b64(nonce),
      ciphertext: b64(
        chacha20poly1305(contentKey, nonce, aad).encrypt(plaintext),
      ),
    };
    await assert.rejects(
      c.openDraftContent({
        reviewId,
        orgId: accountId,
        contentKey,
        encryptedContent,
      }),
      CryptoError,
    );
  }
});

test("verified descriptor must be opened; signed data and internal content remain separate", async () => {
  const fresh = await c.verifyDescriptor({
    descriptorBytes,
    signature: descriptorSignature,
    expectedReviewId: reviewId,
  });
  const args = {
    descriptorBytes,
    descriptor: fresh,
    answers: { q1: "answer" },
  };
  await assert.rejects(
    c.encryptResponse(args),
    (e) => e.code === "CONTENT_NOT_OPENED",
  );
  await assert.rejects(
    c.decryptResponse({
      ...args,
      recipientPrivateKey: recipient.privateKey,
      enc: bytes(32),
      ciphertext: bytes(16),
    }),
    (e) => e.code === "CONTENT_NOT_OPENED",
  );
  await assert.rejects(
    c.openDescriptorContent({ descriptor: structuredClone(fresh), contentKey }),
    CryptoError,
  );
  const opened = await c.openDescriptorContent({
    descriptor: fresh,
    contentKey,
  });
  assert.deepEqual(fresh, descriptorJSON);
  opened.questions[0].required = false;
  await assert.rejects(
    c.encryptResponse({ ...args, answers: {} }),
    (e) => e.code === "MISSING_ANSWER",
  );
  const sealed = await c.encryptResponse(args);
  await assert.rejects(
    c.decryptResponse({ ...args, ...sealed, recipientPrivateKey: contentKey }),
    (e) => e.code === "RECIPIENT_KEY_MISMATCH",
  );
  fresh.encrypted_content.nonce = b64(bytes(12));
  await assert.rejects(
    c.openDescriptorContent({ descriptor: fresh, contentKey }),
    (e) => e.code === "UNVERIFIED_DESCRIPTOR",
  );
  await assert.rejects(
    c.encryptResponse(args),
    (e) => e.code === "UNVERIFIED_DESCRIPTOR",
  );
});

test("shared deterministic review-content inputs decrypt with fixed nonce and key", async () => {
  const vector = JSON.parse(
    await readFile(testdata("review-content-v1.json"), "utf8"),
  );
  const hex = (value) => new Uint8Array(Buffer.from(value, "hex"));
  const aad = c.encodeContext("review-content", [
    hex(vector.deployment_id_hex),
    hex(vector.org_id_hex),
    hex(vector.review_id_hex),
    c.u64be(1),
  ]);
  const ciphertext = chacha20poly1305(
    hex(vector.key_hex),
    hex(vector.nonce_hex),
    aad,
  ).encrypt(c.utf8(JSON.stringify(vector.content)));
  assert.equal(Buffer.from(aad).toString("hex"), vector.aad_hex);
  assert.equal(Buffer.from(ciphertext).toString("hex"), vector.ciphertext_hex);
  assert.deepEqual(
    await c.openDraftContent({
      reviewId: hex(vector.review_id_hex),
      orgId: hex(vector.org_id_hex),
      contentKey: hex(vector.key_hex),
      encryptedContent: {
        v: 1,
        nonce: b64(hex(vector.nonce_hex)),
        ciphertext: b64(ciphertext),
      },
    }),
    vector.content,
  );
});

test("descriptor certificate verification, strict schema, signature and review binding", async () => {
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
  await assert.rejects(
    c.verifyDescriptor({
      descriptorBytes,
      signature: descriptorSignature,
      expectedReviewId: bytes(16, 7),
    }),
    CryptoError,
  );
  const wrong = descriptorSignature.slice();
  wrong[0] ^= 1;
  await assert.rejects(
    c.verifyDescriptor({
      descriptorBytes,
      signature: wrong,
      expectedReviewId: reviewId,
    }),
    CryptoError,
  );
  for (const data of [
    { ...descriptorJSON, v: 1 },
    { ...descriptorJSON, v: 2 },
    { ...descriptorJSON, title: "leak" },
    ...["reviewer_account_id", "max_responses", "opens_at", "closes_at"].map(
      (key) => ({ ...descriptorJSON, [key]: null }),
    ),
    { ...descriptorJSON, suite: "alternate" },
    { ...descriptorJSON, reviewer_membership_id: b64(bytes(16, 4)) },
  ]) {
    const bytes = c.utf8(JSON.stringify(data));
    const signature = await c.signDescriptor({
      descriptorBytes: bytes,
      membershipSeed: membership.seed,
    });
    await assert.rejects(
      c.verifyDescriptor({
        descriptorBytes: bytes,
        signature,
        expectedReviewId: reviewId,
      }),
      CryptoError,
    );
  }
  const duplicate = c.utf8(
    JSON.stringify(descriptorJSON).replace('"v":3', '"v":3,"v":3'),
  );
  await assert.rejects(
    c.verifyDescriptor({
      descriptorBytes: duplicate,
      signature: descriptorSignature,
      expectedReviewId: reviewId,
    }),
    (e) => e.code === "DUPLICATE_JSON_FIELD",
  );
});

test("expired CA and leaf retain historical descriptor verification/decryption, not forged signatures", async () => {
  assert.ok(
    ca.notAfter.getTime() < Date.now() &&
      certificate.notAfter.getTime() < Date.now(),
  );
  const historical = await c.verifyDescriptor({
    descriptorBytes,
    signature: descriptorSignature,
    expectedReviewId: reviewId,
  });
  await c.openDescriptorContent({ descriptor: historical, contentKey });
  const sealed = await c.encryptResponse({
    descriptorBytes,
    descriptor: historical,
    answers: { q1: "Historical response" },
  });
  assert.equal(
    (
      await c.decryptResponse({
        descriptorBytes,
        descriptor: historical,
        recipientPrivateKey: recipient.privateKey,
        ...sealed,
      })
    ).answers.q1,
    "Historical response",
  );
  const bad = descriptorSignature.slice();
  bad[0] ^= 1;
  await assert.rejects(
    c.verifyDescriptor({
      descriptorBytes,
      signature: bad,
      expectedReviewId: reviewId,
    }),
    CryptoError,
  );
});
