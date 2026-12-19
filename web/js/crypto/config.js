// SPDX-License-Identifier: AGPL-3.0-only
// Deployment configuration, limits and shared cipher suites. The single
// `config` instance is published only after initCrypto accepts it.
import "reflect-metadata";
import { RSABSSA } from "@cloudflare/blindrsa-ts";
import { CipherSuite, HkdfSha256 } from "@hpke/core";
import { DhkemX25519HkdfSha256 } from "@hpke/dhkem-x25519";
import { Chacha20Poly1305 } from "@hpke/chacha20poly1305";
import { sha256 } from "@noble/hashes/sha2.js";
import {
  X509Certificate,
  BasicConstraintsExtension,
  KeyUsagesExtension,
} from "@peculiar/x509";
import {
  check,
  decode,
  equal,
  exactKeys,
  guard,
  requireBytes,
  toBase64url,
} from "./encoding.js";

let config;
export const getConfig = () => config;
export const DEFAULT_LIMITS = Object.freeze({
  max_questions: 500,
  max_review_bytes: 524288,
  max_description_bytes: 65536,
  max_response_bytes: 524288,
  max_descriptor_bytes: 786432,
  pending_padding_bytes: 1048576,
  anonymous_request_bytes: 1048576,
  max_question_label_bytes: 2000,
  max_choices: 100,
  max_choice_label_bytes: 1000,
});
// Protocol-fixed ciphertext size classes (bytes, including the 16-byte tag).
// Mirrors internal/protocol ResponsePaddingClasses.
export const RESPONSE_PADDING_CLASSES = Object.freeze([
  4096, 16384, 65536, 262144, 524288,
]);
export const MAX_TITLE_BYTES = 300;
// Effective limits come from the server's public configuration; fail closed
// until initCrypto has accepted them.
export const getLimits = () => {
  check(config, "NOT_INITIALIZED");
  return Object.freeze({ ...config.limits });
};
function configuredLimits(limits) {
  check(limits !== undefined && limits !== null, "INVALID_LIMITS");
  exactKeys(limits, Object.keys(DEFAULT_LIMITS));
  const minimums = {
    max_questions: 1,
    max_review_bytes: 1024,
    max_description_bytes: 1,
    max_response_bytes: RESPONSE_PADDING_CLASSES[0],
  };
  for (const [key, ceiling] of Object.entries(DEFAULT_LIMITS)) {
    check(
      Number.isSafeInteger(limits[key]) &&
        limits[key] <= ceiling &&
        limits[key] >= (minimums[key] ?? ceiling),
      "INVALID_LIMITS",
    );
  }
  check(
    RESPONSE_PADDING_CLASSES.includes(limits.max_response_bytes),
    "INVALID_LIMITS",
  );
  check(
    limits.max_description_bytes <= limits.max_review_bytes,
    "INVALID_LIMITS",
  );
  return Object.freeze({ ...limits });
}
export const deployment = () => {
  check(config, "NOT_INITIALIZED");
  return config.deploymentId;
};
export const suite = new CipherSuite({
  kem: new DhkemX25519HkdfSha256(),
  kdf: new HkdfSha256(),
  aead: new Chacha20Poly1305(),
});
export const blindSuite = RSABSSA.SHA384.PSS.Randomized();
export async function initCrypto({
  deploymentId,
  origin,
  caCertificate,
  receiptKeys,
  receiptKeyId,
  limits,
}) {
  config = undefined;
  return guard(async () => {
    const effectiveLimits = configuredLimits(limits);
    requireBytes(deploymentId, 32);
    requireBytes(receiptKeyId, 32);
    const receiptTrust = validateReceiptTrust({
      v: 1,
      deployment_id: toBase64url(deploymentId),
      receipt_key_id: toBase64url(receiptKeyId),
      receipt_keys: receiptKeys,
    });
    check(
      typeof location !== "undefined" && origin === location.origin,
      "ORIGIN_MISMATCH",
    );
    const ca = new X509Certificate(requireBytes(caCertificate));
    check(
      ca.publicKey.algorithm.name === "Ed25519" &&
        ca.signatureAlgorithm.name === "Ed25519",
      "INVALID_CA",
    );
    check(
      ca.getExtension(BasicConstraintsExtension)?.ca === true &&
        (ca.getExtension(KeyUsagesExtension)?.usages & 32) !== 0,
      "INVALID_CA",
    );
    // Trust anchor/profile/signature validation, not a claim about publication
    // time or current membership. Expired certificates must remain decryptable.
    check(await ca.verify({ signatureOnly: true }, crypto), "INVALID_CA");
    config = {
      deploymentId: deploymentId.slice(),
      origin,
      ca,
      receiptTrust,
      limits: effectiveLimits,
    };
  });
}
export function validateReceiptTrust(trust) {
  exactKeys(trust, ["v", "deployment_id", "receipt_key_id", "receipt_keys"]);
  check(trust.v === 1, "INVALID_RECEIPT_TRUST");
  decode(trust.deployment_id, 32);
  decode(trust.receipt_key_id, 32);
  check(
    Array.isArray(trust.receipt_keys) && trust.receipt_keys.length > 0,
    "INVALID_RECEIPT_TRUST",
  );
  const ids = new Set();
  for (const entry of trust.receipt_keys) {
    exactKeys(entry, ["receipt_key_id", "receipt_public_key"]);
    const id = decode(entry.receipt_key_id, 32),
      key = decode(entry.receipt_public_key, 32);
    check(equal(sha256(key), id), "INVALID_RECEIPT_KEY");
    check(!ids.has(entry.receipt_key_id), "DUPLICATE_RECEIPT_KEY");
    ids.add(entry.receipt_key_id);
  }
  check(ids.has(trust.receipt_key_id), "RECEIPT_KEY_MISMATCH");
  return structuredClone(trust);
}

export function getReceiptTrust() {
  check(config, "NOT_INITIALIZED");
  return structuredClone(config.receiptTrust);
}
