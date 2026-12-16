// SPDX-License-Identifier: AGPL-3.0-only
import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { CryptoError, fromBase64url } from "../../../web/js/crypto/index.js";
import { ed25519 } from "@noble/curves/ed25519.js";
import { sha256 } from "@noble/hashes/sha2.js";
import {
  c,
  bytes,
  b64,
  deploymentId,
  reviewId,
  receiptKeys,
  trust,
  recipient,
  descriptorBytes,
  descriptor,
  signedReceipt,
  receiptArgs,
  testdata,
} from "../helpers/crypto-fixtures.js";

test("receipts require every independent context and detach verified data and trust", async () => {
  const args = receiptArgs();
  const verified = await c.verifyReceipt(args);
  assert.deepEqual(verified, args.receipt);
  assert.notEqual(verified, args.receipt);
  for (const key of Object.keys(args).filter((k) => k.startsWith("expected"))) {
    for (const value of [undefined, bytes(args[key].length, 99), bytes(1)]) {
      await assert.rejects(
        c.verifyReceipt({ ...args, [key]: value }),
        CryptoError,
      );
    }
  }
  const detached = c.getReceiptTrust();
  assert.deepEqual(detached, trust);
  detached.receipt_keys[0].receipt_public_key = "";
  assert.deepEqual(c.getReceiptTrust(), trust);
});

test("receipt exact schema, canonical encodings, timestamps and all signed fields reject mutations", async () => {
  const receipt = signedReceipt();
  const args = receiptArgs(receipt);
  const contextKeys = {
    deployment_id: "expectedDeploymentId",
    review_id: "expectedReviewId",
    descriptor_hash: "expectedDescriptorHash",
    issuer_key_id: "expectedIssuerKeyId",
    response_hash: "expectedResponseHash",
  };
  for (const key of Object.keys(receipt)) {
    const changed = {
      ...receipt,
      [key]:
        key === "v"
          ? 1
          : key === "accepted_at"
            ? "2"
            : b64(bytes(fromBase64url(receipt[key]).length, 99)),
    };
    // Match valid mutated context fields so rejection still reaches verification
    // of the original signature, rather than only a context mismatch.
    const changedArgs = { ...args, receipt: changed };
    if (contextKeys[key])
      changedArgs[contextKeys[key]] = fromBase64url(changed[key]);
    if (key === "deployment_id")
      changedArgs.trust = { ...trust, deployment_id: changed.deployment_id };
    await assert.rejects(c.verifyReceipt(changedArgs), {
      name: "CryptoError",
      code:
        key === "v"
          ? "INVALID_RECEIPT"
          : key === "receipt_key_id"
            ? "RECEIPT_KEY_MISMATCH"
            : "INVALID_RECEIPT_SIGNATURE",
    });
    const missing = { ...receipt };
    delete missing[key];
    await assert.rejects(
      c.verifyReceipt({ ...args, receipt: missing }),
      CryptoError,
    );
  }
  for (const accepted_at of [
    "01",
    "-1",
    "18446744073709551616",
    "",
    1,
    "1.0",
  ]) {
    await assert.rejects(
      c.verifyReceipt({ ...args, receipt: { ...receipt, accepted_at } }),
      CryptoError,
    );
  }
  for (const change of [
    { extra: true },
    { signature: "AB" },
    { receipt_id: b64(bytes(15)) },
    { deployment_id: receipt.deployment_id + "=" },
  ]) {
    await assert.rejects(
      c.verifyReceipt({ ...args, receipt: { ...receipt, ...change } }),
      CryptoError,
    );
  }
  assert.deepEqual(
    await c.verifyReceipt({
      ...args,
      receipt: signedReceipt({ accepted_at: "18446744073709551615" }),
      trust,
    }),
    signedReceipt({ accepted_at: "18446744073709551615" }),
  );
});

test("historical trusted receipt keys work; malformed or untrusted key sets fail closed", async () => {
  const seed = bytes(32, 77),
    key = ed25519.getPublicKey(seed);
  const entry = {
    receipt_key_id: b64(sha256(key)),
    receipt_public_key: b64(key),
  };
  const receipt = signedReceipt({}, seed);
  const historicalTrust = { ...trust, receipt_keys: [...receiptKeys, entry] };
  await c.verifyReceipt(receiptArgs(receipt, historicalTrust));
  await assert.rejects(
    c.verifyReceipt(receiptArgs(receipt, trust)),
    CryptoError,
  );
  for (const bad of [
    { ...trust, v: 2 },
    { ...trust, extra: true },
    { ...trust, receipt_keys: [] },
    { ...trust, receipt_keys: [entry] },
    { ...trust, receipt_keys: [...receiptKeys, ...receiptKeys] },
    { ...trust, receipt_keys: [{ ...receiptKeys[0], extra: true }] },
    {
      ...trust,
      receipt_keys: [{ ...receiptKeys[0], receipt_public_key: b64(bytes(32)) }],
    },
    { ...trust, deployment_id: b64(bytes(32, 77)) },
  ])
    await assert.rejects(
      c.verifyReceipt({ ...receiptArgs(), trust: bad }),
      CryptoError,
    );
});

test("accepted response hash binds valid replacement HPKE envelopes and every context", async () => {
  const first = await c.encryptResponse({
    descriptorBytes,
    descriptor,
    answers: { q1: "first" },
  });
  const replacement = await c.encryptResponse({
    descriptorBytes,
    descriptor,
    answers: { q1: "replacement" },
  });
  assert.equal(
    (
      await c.decryptResponse({
        descriptorBytes,
        descriptor,
        recipientPrivateKey: recipient.privateKey,
        ...replacement,
      })
    ).answers.q1,
    "replacement",
  );
  const context = {
    deploymentId,
    reviewId,
    descriptorHash: sha256(descriptorBytes),
    issuerKeyId: fromBase64url(descriptor.issuer_key_id),
    ...first,
  };
  const hash = await c.responseHash(context);
  const receipt = signedReceipt({
    descriptor_hash: b64(context.descriptorHash),
    issuer_key_id: descriptor.issuer_key_id,
    response_hash: b64(hash),
  });
  await c.verifyReceipt(receiptArgs(receipt));
  await assert.rejects(
    c.verifyReceipt({
      ...receiptArgs(receipt),
      expectedResponseHash: await c.responseHash({
        ...context,
        ...replacement,
      }),
    }),
    (e) => e.code === "RESPONSE_HASH_MISMATCH",
  );
  for (const field of Object.keys(context)) {
    const changed = context[field].slice();
    changed[0] ^= 1;
    assert.notDeepEqual(
      await c.responseHash({ ...context, [field]: changed }),
      hash,
    );
  }
  for (const ciphertext of [bytes(15), bytes(524289)])
    await assert.rejects(
      c.responseHash({ ...context, ciphertext }),
      CryptoError,
    );
});

test("shared deterministic receipt-v2 vector matches response and receipt transcripts", async () => {
  const vector = JSON.parse(
    await readFile(testdata("receipt-v2.json"), "utf8"),
  );
  const context = vector.context,
    envelope = vector.envelope;
  const fields = [
    "deployment_id",
    "review_id",
    "descriptor_hash",
    "issuer_key_id",
  ].map((k) => fromBase64url(context[k]));
  const transcript = c.encodeContext("accepted-response-v2", [
    ...fields,
    fromBase64url(envelope.enc),
    fromBase64url(envelope.ciphertext),
  ]);
  assert.equal(
    Buffer.from(transcript).toString("hex"),
    vector.response_transcript_hex,
  );
  const hash = await c.responseHash({
    deploymentId: fields[0],
    reviewId: fields[1],
    descriptorHash: fields[2],
    issuerKeyId: fields[3],
    enc: fromBase64url(envelope.enc),
    ciphertext: fromBase64url(envelope.ciphertext),
  });
  assert.equal(Buffer.from(hash).toString("hex"), vector.response_hash_hex);
  const receipt = vector.receipt;
  const receiptTranscript = c.encodeContext("receipt-v2", [
    fields[0],
    fromBase64url(receipt.receipt_id),
    fields[1],
    fields[2],
    fields[3],
    hash,
    c.u64be(receipt.accepted_at),
    fromBase64url(receipt.receipt_key_id),
  ]);
  assert.equal(
    Buffer.from(receiptTranscript).toString("hex"),
    vector.receipt_transcript_hex,
  );
  assert.equal(
    Buffer.from(
      ed25519.sign(receiptTranscript, Buffer.from(vector.seed_hex, "hex")),
    ).toString("hex"),
    vector.signature_hex,
  );
  assert.deepEqual(
    await c.verifyReceipt(receiptArgs(receipt, vector.trust)),
    receipt,
  );
});
