// SPDX-License-Identifier: AGPL-3.0-only
// Review content and signed review descriptors.
import { sha256 } from "@noble/hashes/sha2.js";
import { ed25519, x25519 } from "@noble/curves/ed25519.js";
import { chacha20poly1305 } from "@noble/ciphers/chacha.js";
import {
  check,
  decode,
  encodeContext,
  equal,
  exactKeys,
  guard,
  random,
  requireBytes,
  toBase64url,
  u64be,
  utf8,
} from "./encoding.js";
import {
  DEFAULT_LIMITS,
  MAX_TITLE_BYTES,
  deployment,
  getLimits,
  suite,
} from "./config.js";
import { verifyMembershipCertificate } from "./keys.js";

const decoder = new TextDecoder("utf-8", { fatal: true });

const verifiedDescriptors = new WeakMap();
const descriptorKeys = [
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
];
export function parseJSON(bytes) {
  check(
    bytes.length <= DEFAULT_LIMITS.anonymous_request_bytes,
    "INPUT_TOO_LARGE",
  );
  const text = decoder.decode(bytes);
  const result = JSON.parse(text);
  // Native JSON.parse validates grammar but silently overwrites duplicate keys.
  // Scan only structural tokens and complete JSON strings to reject duplicates,
  // including escaped spellings of a key, before trusting the parsed result.
  const tokens = [...text.matchAll(/"(?:\\[\s\S]|[^"\\])*"|[{}\[\]:,]/g)].map(
    (m) => m[0],
  );
  const stack = [];
  for (let i = 0; i < tokens.length; i++) {
    const t = tokens[i];
    if (t === "{") stack.push(new Set());
    else if (t === "[") stack.push(null);
    else if (t === "}" || t === "]") stack.pop();
    else if (t.startsWith('"') && tokens[i + 1] === ":") {
      const key = JSON.parse(t);
      const keys = stack.at(-1);
      check(keys && !keys.has(key), "DUPLICATE_JSON_FIELD");
      keys.add(key);
    }
  }
  return result;
}
function boundedText(value, min, max) {
  check(
    typeof value === "string" &&
      value.isWellFormed() &&
      utf8(value).length >= min &&
      utf8(value).length <= max,
    "INVALID_CONTENT_STRING",
  );
}
function validateQuestions(questions, publish, limits) {
  check(
    Array.isArray(questions) &&
      questions.length >= (publish ? 1 : 0) &&
      questions.length <= limits.max_questions,
    "INVALID_QUESTIONS",
  );
  const ids = new Set();
  for (const q of questions) {
    exactKeys(q, ["id", "type", "label", "required", "choices"]);
    boundedText(q.id, 1, 100);
    boundedText(q.label, 1, limits.max_question_label_bytes);
    check(
      !ids.has(q.id) && typeof q.required === "boolean",
      "INVALID_QUESTION",
    );
    ids.add(q.id);
    check(
      ["text", "single", "multiple"].includes(q.type) &&
        Array.isArray(q.choices),
      "INVALID_QUESTION",
    );
    check(
      q.type === "text"
        ? q.choices.length === 0
        : q.choices.length >= 2 && q.choices.length <= limits.max_choices,
      "INVALID_CHOICES",
    );
    const choices = new Set();
    for (const c of q.choices) {
      exactKeys(c, ["id", "label"]);
      boundedText(c.id, 1, 100);
      boundedText(c.label, 1, limits.max_choice_label_bytes);
      check(!choices.has(c.id), "INVALID_CHOICES");
      choices.add(c.id);
    }
  }
}
// Drafts allow no questions; publication and responses require at least one.
export function validateReviewContent(content, { publish = false } = {}) {
  return validateContent(content, publish, getLimits());
}
function validateContent(content, publish, limits) {
  exactKeys(content, ["v", "title", "description", "questions"]);
  check(content.v === 1, "INVALID_VERSION");
  boundedText(content.title, 1, MAX_TITLE_BYTES);
  boundedText(content.description, 0, limits.max_description_bytes);
  validateQuestions(content.questions, publish, limits);
  check(
    utf8(JSON.stringify(content)).length <= limits.max_review_bytes,
    "CONTENT_TOO_LARGE",
  );
  return structuredClone(content);
}
// Invitation content keys are random and independent of response recipient keys.
export async function generateContentKey() {
  return random(32);
}
// All content operations accept a 32-byte Uint8Array or canonical base64url key.
// Review and organization IDs are 16-byte Uint8Arrays; deployment comes from init.
const contentKeyBytes = (key) =>
  typeof key === "string" ? decode(key, 32) : requireBytes(key, 32);
function contentAAD(reviewId, orgId) {
  return encodeContext("review-content", [
    deployment(),
    requireBytes(orgId, 16),
    requireBytes(reviewId, 16),
    u64be(1),
  ]);
}
function validateContentEnvelope(envelope) {
  exactKeys(envelope, ["v", "nonce", "ciphertext"]);
  check(envelope.v === 1, "INVALID_VERSION");
  decode(envelope.nonce, 12);
  const ciphertext = decode(envelope.ciphertext);
  check(
    ciphertext.length >= 16 &&
      ciphertext.length <= DEFAULT_LIMITS.max_review_bytes + 16,
    "CONTENT_TOO_LARGE",
  );
  return ciphertext;
}
export async function sealReviewContent({
  reviewId,
  orgId,
  contentKey,
  content,
}) {
  return guard(() => {
    const plaintext = utf8(JSON.stringify(validateReviewContent(content)));
    const nonce = random(12);
    const ciphertext = chacha20poly1305(
      contentKeyBytes(contentKey),
      nonce,
      contentAAD(reviewId, orgId),
    ).encrypt(plaintext);
    return {
      v: 1,
      nonce: toBase64url(nonce),
      ciphertext: toBase64url(ciphertext),
    };
  });
}
export async function openDraftContent({
  reviewId,
  orgId,
  contentKey,
  encryptedContent,
}) {
  return guard(() => {
    const ciphertext = validateContentEnvelope(encryptedContent);
    const plaintext = chacha20poly1305(
      contentKeyBytes(contentKey),
      decode(encryptedContent.nonce, 12),
      contentAAD(reviewId, orgId),
    ).decrypt(ciphertext);
    return validateContent(parseJSON(plaintext), false, DEFAULT_LIMITS);
  });
}
export async function openDescriptorContent({ descriptor, contentKey }) {
  return guard(async () => {
    const state = trustedDescriptor(descriptor);
    const content = await openDraftContent({
      reviewId: decode(descriptor.review_id, 16),
      orgId: decode(descriptor.org_id, 16),
      contentKey,
      encryptedContent: descriptor.encrypted_content,
    });
    validateContent(content, true, DEFAULT_LIMITS);
    trustedDescriptor(descriptor);
    state.content = structuredClone(content);
    return content;
  });
}
// Validates an RSA-3072/e=65537 issuer SPKI bound to its key ID. Used by the
// respondent when verifying a descriptor and by the creator before signing one.
export async function validateIssuerKey({ issuerKeyId, issuerPublicKey }) {
  return guard(() =>
    issuerKey({
      issuer_key_id: issuerKeyId,
      issuer_public_key: issuerPublicKey,
    }),
  ).then(() => true);
}
async function issuerKey(d) {
  const spki = decode(d.issuer_public_key);
  check(
    equal(sha256(spki), decode(d.issuer_key_id, 32)),
    "ISSUER_KEY_MISMATCH",
  );
  const key = await crypto.subtle.importKey(
    "spki",
    spki,
    { name: "RSA-PSS", hash: "SHA-384" },
    true,
    ["verify"],
  );
  check(
    key.algorithm.modulusLength === 3072 &&
      equal(
        new Uint8Array(key.algorithm.publicExponent),
        new Uint8Array([1, 0, 1]),
      ),
    "INVALID_RSA_KEY",
  );
  return key;
}
export async function verifyDescriptor({
  descriptorBytes,
  signature,
  expectedReviewId,
}) {
  return guard(async () => {
    const bytes = requireBytes(descriptorBytes).slice();
    check(
      bytes.length <= DEFAULT_LIMITS.max_descriptor_bytes,
      "DESCRIPTOR_TOO_LARGE",
    );
    const d = parseJSON(bytes);
    exactKeys(d, descriptorKeys);
    check(
      d.v === 3 && equal(decode(d.deployment_id, 32), deployment()),
      "INVALID_DESCRIPTOR",
    );
    check(
      equal(decode(d.review_id, 16), requireBytes(expectedReviewId, 16)),
      "REVIEW_MISMATCH",
    );
    decode(d.org_id, 16);
    decode(d.reviewer_membership_id, 16);
    decode(d.recipient_public_key, 32);
    validateContentEnvelope(d.encrypted_content);
    await issuerKey(d);
    const raw = await verifyMembershipCertificate({
      certificate: decode(d.reviewer_certificate),
      orgId: decode(d.org_id, 16),
      membershipId: decode(d.reviewer_membership_id, 16),
    });
    check(
      ed25519.verify(
        requireBytes(signature, 64),
        encodeContext("review-descriptor", [bytes]),
        raw,
        { zip215: false },
      ),
      "INVALID_DESCRIPTOR_SIGNATURE",
    );
    verifiedDescriptors.set(d, {
      bytes,
      json: JSON.stringify(d),
      key: await issuerKey(d),
    });
    return d;
  });
}
export function trustedDescriptor(descriptor, bytes) {
  const state = verifiedDescriptors.get(descriptor);
  check(
    state &&
      state.json === JSON.stringify(descriptor) &&
      (!bytes || equal(state.bytes, requireBytes(bytes))),
    "UNVERIFIED_DESCRIPTOR",
  );
  return state;
}
