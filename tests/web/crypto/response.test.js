// SPDX-License-Identifier: AGPL-3.0-only
import test from "node:test";
import assert from "node:assert/strict";
import { sha256 } from "@noble/hashes/sha2.js";
import { suite } from "../../../web/js/crypto/config.js";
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
  deploymentId,
  init,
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

// Seal exactly as a client without padding would, directly with the suite.
async function sealUnpadded(plaintext) {
  const context = (label) =>
    c.encodeContext(label, [
      deploymentId,
      c.fromBase64url(descriptor.review_id),
      sha256(descriptorBytes),
    ]);
  const sender = await suite.createSenderContext({
    recipientPublicKey: await suite.kem.deserializePublicKey(
      c.fromBase64url(descriptor.recipient_public_key),
    ),
    info: context("response-hpke"),
  });
  return {
    enc: new Uint8Array(sender.enc),
    ciphertext: new Uint8Array(
      await sender.seal(plaintext, context("response-aad")),
    ),
  };
}

const open = (sealed) =>
  c.decryptResponse({
    descriptorBytes,
    descriptor,
    recipientPrivateKey: recipient.privateKey,
    ...sealed,
  });
const seal = (text) =>
  c.encryptResponse({ descriptorBytes, descriptor, answers: { q1: text } });
// Ciphertext size of an answer with no padding: JSON overhead + text + tag.
const overhead = async () => {
  const sealed = await sealUnpadded(
    c.utf8(
      JSON.stringify({
        v: 1,
        review_id: descriptor.review_id,
        descriptor_hash: c.toBase64url(sha256(descriptorBytes)),
        answers: { q1: "" },
      }),
    ),
  );
  return sealed.ciphertext.length;
};

test("responses written without padding still decrypt", async () => {
  const sealed = await sealUnpadded(
    c.utf8(
      JSON.stringify({
        v: 1,
        review_id: descriptor.review_id,
        descriptor_hash: c.toBase64url(sha256(descriptorBytes)),
        answers: { q1: "unpadded" },
      }),
    ),
  );
  assert.ok(sealed.ciphertext.length < 4096);
  assert.equal((await open(sealed)).answers.q1, "unpadded");
});

test("responses are padded with spaces to size buckets and round-trip", async () => {
  const base = await overhead();
  const buckets = [4096, 16384, 65536, 262144, 524288];
  let previous = 0;
  for (const bucket of buckets) {
    const fit = bucket - base; // answer length that exactly fills the bucket
    const exact = await seal("a".repeat(fit));
    assert.equal(exact.ciphertext.length, bucket, `exact ${bucket}`);
    assert.equal((await open(exact)).answers.q1, "a".repeat(fit));
    if (bucket < 524288) {
      const over = await seal("a".repeat(fit + 1));
      assert.equal(
        over.ciphertext.length,
        buckets[buckets.indexOf(bucket) + 1],
        `one over ${bucket}`,
      );
      assert.equal((await open(over)).answers.q1, "a".repeat(fit + 1));
    }
    // Shorter answers in the same bucket share its ciphertext length.
    const shorter = await seal("a".repeat(Math.max(previous - base + 1, 1)));
    assert.equal(shorter.ciphertext.length, bucket);
    previous = bucket;
  }
  assert.equal((await seal("a")).ciphertext.length, 4096);
  assert.equal(
    (await seal("hi")).ciphertext.length,
    (await seal("a longer answer, still small")).ciphertext.length,
  );
  await assert.rejects(seal("a".repeat(524288 - base + 1)), (e) => {
    assert.equal(e.code, "RESPONSE_TOO_LARGE");
    assert.equal(e.size, 524289);
    assert.equal(e.limit, 524288);
    return true;
  });
});

test("padding never exceeds a configured limit and buckets above it collapse to it", async () => {
  const base = await overhead();
  try {
    for (const limit of [1024, 4096, 20000, 262144]) {
      await c.initCrypto({
        ...init,
        limits: { ...c.DEFAULT_LIMITS, max_response_bytes: limit },
      });
      const buckets = [4096, 16384, 65536, 262144].filter((b) => b < limit);
      const expect = (size) =>
        [...buckets, limit].find((bucket) => bucket >= size);
      for (const size of [0, 1, 1023, 1024, 4096, 4097, 16384, 16385, 65536]) {
        const text = Math.max(size - base, 1);
        if (text + base > limit) continue;
        const sealed = await seal("a".repeat(text));
        assert.equal(sealed.ciphertext.length, expect(text + base));
        assert.ok(sealed.ciphertext.length <= limit);
        assert.equal((await open(sealed)).answers.q1.length, text);
      }
      const exact = await seal("a".repeat(limit - base));
      assert.equal(exact.ciphertext.length, limit);
      await assert.rejects(seal("a".repeat(limit - base + 1)), (e) => {
        assert.equal(e.code, "RESPONSE_TOO_LARGE");
        assert.equal(e.size, limit + 1);
        assert.equal(e.limit, limit);
        return true;
      });
    }
  } finally {
    await c.initCrypto(init);
  }
});
