// SPDX-License-Identifier: AGPL-3.0-only
import test from "node:test";
import assert from "node:assert/strict";
import { CryptoError } from "../../../web/js/crypto/index.js";
import {
  c,
  bytes,
  reviewId,
  recipient,
  descriptorBytes,
  descriptorSignature,
  descriptor,
  withQuestions,
} from "../helpers/crypto-fixtures.js";

test("HPKE roundtrip, ciphertext/enc/context tamper and answers validation", async () => {
  const args = { descriptorBytes, descriptor };
  const sealed = await c.encryptResponse({
    ...args,
    answers: { q1: "Private feedback" },
  });
  const open = {
    ...args,
    ...sealed,
    recipientPrivateKey: recipient.privateKey,
  };
  assert.deepEqual((await c.decryptResponse(open)).answers, {
    q1: "Private feedback",
  });
  const ct = sealed.ciphertext.slice();
  ct[0] ^= 1;
  await assert.rejects(
    c.decryptResponse({ ...open, ciphertext: ct }),
    CryptoError,
  );
  await assert.rejects(
    c.decryptResponse({ ...open, enc: bytes(32, 8) }),
    CryptoError,
  );
  await assert.rejects(
    c.decryptResponse({ ...open, descriptorBytes: c.utf8("{}") }),
    CryptoError,
  );
  await assert.rejects(
    c.encryptResponse({ ...args, answers: {} }),
    CryptoError,
  );
  await assert.rejects(
    c.encryptResponse({ ...args, answers: { q1: "ok", unknown: "bad" } }),
    CryptoError,
  );
});

test("aggregate UTF8 byte bounds reject multibyte and oversized encrypted responses", async () => {
  const args = { descriptorBytes, descriptor };
  // Multibyte answers exceed the aggregate ciphertext ceiling.
  await assert.rejects(
    c.encryptResponse({ ...args, answers: { q1: "界".repeat(174750) } }),
    (e) => e.code === "RESPONSE_TOO_LARGE",
  );
  const multi = await withQuestions(
    Array.from({ length: 4 }, (_, i) => ({
      id: `q${i}`,
      type: "text",
      label: "Text",
      required: false,
      choices: [],
    })),
  );
  await assert.rejects(
    c.encryptResponse({
      ...multi,
      answers: {
        q0: "x".repeat(140000),
        q1: "x".repeat(140000),
        q2: "x".repeat(140000),
        q3: "x".repeat(140000),
      },
    }),
    (e) => e.code === "RESPONSE_TOO_LARGE",
  );
  await assert.rejects(
    c.decryptResponse({
      ...args,
      recipientPrivateKey: recipient.privateKey,
      enc: bytes(32),
      ciphertext: new Uint8Array(524289),
    }),
    (e) => e.code === "RESPONSE_TOO_LARGE",
  );
  await assert.rejects(
    c.verifyDescriptor({
      descriptorBytes: new Uint8Array(786433),
      signature: descriptorSignature,
      expectedReviewId: reviewId,
    }),
    (e) => e.code === "DESCRIPTOR_TOO_LARGE",
  );
});

test("optional answers still have exact types and required prototype-name ids use own properties", async () => {
  const choices = [
    { id: "a", label: "A" },
    { id: "b", label: "B" },
  ];
  const args = await withQuestions([
    { id: "text", type: "text", label: "T", required: false, choices: [] },
    { id: "single", type: "single", label: "S", required: false, choices },
    { id: "multiple", type: "multiple", label: "M", required: false, choices },
  ]);
  for (const answers of [
    { text: [] },
    { text: null },
    { multiple: "" },
    { multiple: null },
    { single: [] },
    { single: null },
  ]) {
    await assert.rejects(
      c.encryptResponse({ ...args, answers }),
      (e) => e.code === "INVALID_ANSWER",
    );
  }
  await c.encryptResponse({ ...args, answers: {} });
  await c.encryptResponse({
    ...args,
    answers: { text: "", single: "", multiple: [] },
  });
  for (const id of ["constructor", "toString", "__proto__"]) {
    const required = await withQuestions([
      { id, type: "text", label: "Required", required: true, choices: [] },
    ]);
    await assert.rejects(
      c.encryptResponse({ ...required, answers: {} }),
      (e) => e.code === "MISSING_ANSWER",
    );
    await c.encryptResponse({
      ...required,
      answers: JSON.parse(`{"${id}":"answer"}`),
    });
  }
});

test("RESPONSE_TOO_LARGE is exact at the limit, in UTF-8 bytes, and reports size and limit", async () => {
  const two = await withQuestions(
    ["q0", "q1"].map((id) => ({
      id,
      type: "text",
      label: "Text",
      required: false,
      choices: [],
    })),
  );
  // q0 is filler; q1 carries the text under test.
  const filler = "x".repeat(400000);
  const seal = (text) =>
    c.encryptResponse({ ...two, answers: { q0: filler, q1: text } });
  const tooLarge = (text) =>
    seal(text).then(
      () => null,
      (e) => e,
    );
  // Learn the fixed JSON overhead from a deliberately oversized answer.
  const probe = await tooLarge("x".repeat(200000));
  assert.equal(probe.code, "RESPONSE_TOO_LARGE");
  assert.equal(probe.limit, 524288);
  const fits = probe.limit - (probe.size - 200000);
  // A text answer far beyond 5000 characters is accepted whole.
  assert.ok((await seal("x".repeat(20000))).ciphertext.length > 420000);
  // Exactly at the limit passes; one byte over fails with the exact excess.
  const atLimit = await seal("x".repeat(fits));
  assert.equal(atLimit.ciphertext.length, probe.limit);
  const over = await tooLarge("x".repeat(fits + 1));
  assert.equal(over.code, "RESPONSE_TOO_LARGE");
  assert.equal(over.size - over.limit, 1);
  // Multi-byte text is measured in bytes: "界" is 3 bytes, one character.
  const multiAt = await seal("x".repeat(fits - 3) + "界");
  assert.equal(multiAt.ciphertext.length, probe.limit);
  const multiOver = await tooLarge("x".repeat(fits - 2) + "界");
  assert.equal(multiOver.code, "RESPONSE_TOO_LARGE");
  assert.equal(multiOver.size - multiOver.limit, 1);
  assert.ok(multiOver instanceof CryptoError);
});
