// SPDX-License-Identifier: AGPL-3.0-only
import test from "node:test";
import assert from "node:assert/strict";
import {
  c,
  bytes,
  accountId,
  reviewId,
  init,
  contentKey,
  content,
  importIsolated,
} from "../helpers/crypto-fixtures.js";

test("limits require the complete safe public contract and return frozen copies", async () => {
  const isolated = await importIsolated();
  assert.throws(() => isolated.getLimits(), { message: "NOT_INITIALIZED" });
  await assert.rejects(isolated.initCrypto({ ...init, limits: undefined }), {
    message: "INVALID_LIMITS",
  });
  assert.throws(() => isolated.getLimits(), { message: "NOT_INITIALIZED" });
  assert.equal(c.MAX_TITLE_BYTES, 300);
  assert.ok(Object.isFrozen(c.DEFAULT_LIMITS));
  const limits = {
    ...c.DEFAULT_LIMITS,
    max_questions: 2,
    max_review_bytes: 2048,
    max_description_bytes: 12,
    max_response_bytes: 4096,
  };
  await isolated.initCrypto({ ...init, limits });
  limits.max_questions = 1;
  assert.equal(isolated.getLimits().max_questions, 2);
  assert.ok(Object.isFrozen(isolated.getLimits()));
  assert.notEqual(isolated.getLimits(), isolated.getLimits());
  const question = {
    id: "q",
    type: "text",
    label: "Q",
    required: false,
    choices: [],
  };
  const review = {
    v: 1,
    title: "T",
    description: "界".repeat(4),
    questions: [question, { ...question, id: "q2" }],
  };
  isolated.validateReviewContent(review);
  assert.throws(
    () =>
      isolated.validateReviewContent({
        ...review,
        description: review.description + "x",
      }),
    isolated.CryptoError,
  );
  assert.throws(
    () =>
      isolated.validateReviewContent({
        ...review,
        questions: [...review.questions, { ...question, id: "q3" }],
      }),
    isolated.CryptoError,
  );
  const key = bytes(32);
  const large = { ...review, description: "x".repeat(100) };
  const encryptedContent = await c.sealReviewContent({
    reviewId,
    orgId: accountId,
    contentKey: key,
    content: large,
  });
  assert.deepEqual(
    await isolated.openDraftContent({
      reviewId,
      orgId: accountId,
      contentKey: key,
      encryptedContent,
    }),
    large,
  );
  await assert.rejects(
    isolated.sealReviewContent({
      reviewId,
      orgId: accountId,
      contentKey: key,
      content: large,
    }),
    isolated.CryptoError,
  );
  for (const invalid of [
    null,
    {},
    { ...c.DEFAULT_LIMITS, extra: 1 },
    ...Object.keys(c.DEFAULT_LIMITS).flatMap((key) => [
      { ...c.DEFAULT_LIMITS, [key]: c.DEFAULT_LIMITS[key] + 1 },
      { ...c.DEFAULT_LIMITS, [key]: 0 },
      { ...c.DEFAULT_LIMITS, [key]: "1" },
      { ...c.DEFAULT_LIMITS, [key]: 1.5 },
      { ...c.DEFAULT_LIMITS, [key]: Number.MAX_SAFE_INTEGER + 1 },
    ]),
    { ...c.DEFAULT_LIMITS, max_review_bytes: 1024 },
    { ...c.DEFAULT_LIMITS, max_response_bytes: 1024 },
    { ...c.DEFAULT_LIMITS, max_response_bytes: 4095 },
    { ...c.DEFAULT_LIMITS, max_response_bytes: 20000 },
    { ...c.DEFAULT_LIMITS, max_response_bytes: 524287 },
  ]) {
    await assert.rejects(
      isolated.initCrypto({ ...init, limits: invalid }),
      isolated.CryptoError,
    );
  }
});
