// SPDX-License-Identifier: AGPL-3.0-only
// Response encryption, accepted-response hashes and receipt verification.
import { sha256 } from "@noble/hashes/sha2.js";
import { ed25519, x25519 } from "@noble/curves/ed25519.js";
import {
  CryptoError,
  check,
  decode,
  encodeContext,
  equal,
  exactKeys,
  guard,
  requireBytes,
  toBase64url,
  u64be,
  utf8,
} from "./encoding.js";
import {
  DEFAULT_LIMITS,
  RESPONSE_PADDING_CLASSES,
  deployment,
  getLimits,
  suite,
  validateReceiptTrust,
} from "./config.js";
import { parseJSON, trustedDescriptor } from "./descriptor.js";

function responseContext(label, d, bytes) {
  return encodeContext(label, [
    deployment(),
    decode(d.review_id, 16),
    sha256(bytes),
  ]);
}
function validateAnswers(d, answers) {
  check(
    answers && typeof answers === "object" && !Array.isArray(answers),
    "INVALID_ANSWERS",
  );
  const questions = new Map(d.questions.map((q) => [q.id, q]));
  check(
    Object.keys(answers).every((id) => questions.has(id)),
    "INVALID_ANSWERS",
  );
  for (const [id, q] of questions) {
    if (!Object.hasOwn(answers, id)) {
      check(!q.required, "MISSING_ANSWER");
      continue;
    }
    const a = answers[id];
    if (q.type === "text")
      check(
        typeof a === "string" &&
          a.isWellFormed() &&
          utf8(a).length <= DEFAULT_LIMITS.max_response_bytes,
        "INVALID_ANSWER",
      );
    else if (q.type === "single")
      check(
        typeof a === "string" &&
          (a === "" || q.choices.some((c) => c.id === a)),
        "INVALID_ANSWER",
      );
    else
      check(
        Array.isArray(a) &&
          new Set(a).size === a.length &&
          a.every(
            (v) => typeof v === "string" && q.choices.some((c) => c.id === v),
          ),
        "INVALID_ANSWER",
      );
    const empty = a === "" || (Array.isArray(a) && a.length === 0);
    check(!q.required || !empty, "MISSING_ANSWER");
  }
}
export async function encryptResponse({
  descriptorBytes,
  descriptor,
  answers,
}) {
  return guard(async () => {
    const state = trustedDescriptor(descriptor, descriptorBytes);
    check(state.content, "CONTENT_NOT_OPENED");
    validateAnswers(state.content, answers);
    const plaintext = utf8(
      JSON.stringify({
        v: 1,
        review_id: descriptor.review_id,
        descriptor_hash: toBase64url(sha256(state.bytes)),
        answers,
      }),
    );
    // The ciphertext is the plaintext plus the 16-byte AEAD tag. Report the
    // exact size and limit so a caller can tell the author how much to cut.
    const size = plaintext.length + 16,
      limit = getLimits().max_response_bytes;
    if (size > limit)
      throw Object.assign(new CryptoError("RESPONSE_TOO_LARGE"), {
        size,
        limit,
      });
    // Pad with trailing spaces (valid JSON whitespace) to the smallest
    // protocol-fixed class, independent of the configured limit, so the
    // ciphertext length reveals only a coarse size class. max_response_bytes
    // is itself a class, so a class above the limit means the response is too large.
    const target = RESPONSE_PADDING_CLASSES.find((c) => c >= size);
    if (target === undefined || target > limit)
      throw Object.assign(new CryptoError("RESPONSE_TOO_LARGE"), {
        size,
        limit,
      });
    const padded = new Uint8Array(target - 16).fill(0x20);
    padded.set(plaintext);
    const publicKey = await suite.kem.deserializePublicKey(
      decode(descriptor.recipient_public_key, 32),
    );
    const sender = await suite.createSenderContext({
      recipientPublicKey: publicKey,
      info: responseContext("response-hpke", descriptor, state.bytes),
    });
    const ciphertext = new Uint8Array(
      await sender.seal(
        padded,
        responseContext("response-aad", descriptor, state.bytes),
      ),
    );
    return { enc: requireBytes(new Uint8Array(sender.enc), 32), ciphertext };
  });
}
export async function decryptResponse({
  descriptorBytes,
  descriptor,
  recipientPrivateKey,
  enc,
  ciphertext,
}) {
  return guard(async () => {
    const state = trustedDescriptor(descriptor, descriptorBytes);
    check(state.content, "CONTENT_NOT_OPENED");
    requireBytes(ciphertext);
    check(
      ciphertext.length >= 16 &&
        ciphertext.length <= DEFAULT_LIMITS.max_response_bytes,
      "RESPONSE_TOO_LARGE",
    );
    requireBytes(recipientPrivateKey, 32);
    check(
      equal(
        x25519.getPublicKey(recipientPrivateKey),
        decode(descriptor.recipient_public_key, 32),
      ),
      "RECIPIENT_KEY_MISMATCH",
    );
    const privateKey =
      await suite.kem.deserializePrivateKey(recipientPrivateKey);
    const recipient = await suite.createRecipientContext({
      recipientKey: privateKey,
      enc: requireBytes(enc, 32),
      info: responseContext("response-hpke", descriptor, state.bytes),
    });
    const plaintext = new Uint8Array(
      await recipient.open(
        requireBytes(ciphertext),
        responseContext("response-aad", descriptor, state.bytes),
      ),
    );
    const result = parseJSON(plaintext);
    exactKeys(result, ["v", "review_id", "descriptor_hash", "answers"]);
    check(
      result.v === 1 &&
        result.review_id === descriptor.review_id &&
        result.descriptor_hash === toBase64url(sha256(state.bytes)),
      "RESPONSE_CONTEXT_MISMATCH",
    );
    validateAnswers(state.content, result.answers);
    return result;
  });
}
export async function responseHash({
  deploymentId,
  reviewId,
  descriptorHash,
  issuerKeyId,
  enc,
  ciphertext,
}) {
  return guard(() => {
    requireBytes(ciphertext);
    check(
      ciphertext.length >= 16 &&
        ciphertext.length <= DEFAULT_LIMITS.max_response_bytes,
      "RESPONSE_TOO_LARGE",
    );
    return sha256(
      encodeContext("accepted-response-v2", [
        requireBytes(deploymentId, 32),
        requireBytes(reviewId, 16),
        requireBytes(descriptorHash, 32),
        requireBytes(issuerKeyId, 32),
        requireBytes(enc, 32),
        ciphertext,
      ]),
    );
  });
}
function verifyReceiptSignature({ receipt, trust }) {
  trust = validateReceiptTrust(trust);
  exactKeys(receipt, [
    "v",
    "deployment_id",
    "receipt_id",
    "review_id",
    "descriptor_hash",
    "issuer_key_id",
    "response_hash",
    "accepted_at",
    "receipt_key_id",
    "signature",
  ]);
  check(
    receipt.v === 2 && typeof receipt.accepted_at === "string",
    "INVALID_RECEIPT",
  );
  const message = encodeContext("receipt-v2", [
    decode(receipt.deployment_id, 32),
    decode(receipt.receipt_id, 16),
    decode(receipt.review_id, 16),
    decode(receipt.descriptor_hash, 32),
    decode(receipt.issuer_key_id, 32),
    decode(receipt.response_hash, 32),
    u64be(receipt.accepted_at),
    decode(receipt.receipt_key_id, 32),
  ]);
  check(receipt.deployment_id === trust.deployment_id, "DEPLOYMENT_MISMATCH");
  const entry = trust.receipt_keys.find(
    (key) => key.receipt_key_id === receipt.receipt_key_id,
  );
  check(entry, "RECEIPT_KEY_MISMATCH");
  check(
    ed25519.verify(
      decode(receipt.signature, 64),
      message,
      decode(entry.receipt_public_key, 32),
      { zip215: false },
    ),
    "INVALID_RECEIPT_SIGNATURE",
  );
  return structuredClone(receipt);
}

export async function verifyReceipt({
  receipt,
  trust,
  expectedDeploymentId,
  expectedReviewId,
  expectedDescriptorHash,
  expectedIssuerKeyId,
  expectedResponseHash,
}) {
  return guard(async () => {
    const contexts = [
      ["deployment_id", expectedDeploymentId, 32, "DEPLOYMENT_MISMATCH"],
      ["review_id", expectedReviewId, 16, "REVIEW_MISMATCH"],
      [
        "descriptor_hash",
        expectedDescriptorHash,
        32,
        "DESCRIPTOR_HASH_MISMATCH",
      ],
      ["issuer_key_id", expectedIssuerKeyId, 32, "ISSUER_KEY_MISMATCH"],
      ["response_hash", expectedResponseHash, 32, "RESPONSE_HASH_MISMATCH"],
    ];
    for (const [, value, length] of contexts) requireBytes(value, length);
    for (const [field, value, length, code] of contexts)
      check(equal(decode(receipt[field], length), value), code);
    check(
      equal(decode(trust.deployment_id, 32), expectedDeploymentId),
      "DEPLOYMENT_MISMATCH",
    );
    return verifyReceiptSignature({ receipt, trust });
  });
}
