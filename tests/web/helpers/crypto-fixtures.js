// SPDX-License-Identifier: AGPL-3.0-only
import "reflect-metadata";
import { ed25519 } from "@noble/curves/ed25519.js";
import { sha256 } from "@noble/hashes/sha2.js";
import { RSABSSA } from "@cloudflare/blindrsa-ts";
import {
  X509CertificateGenerator,
  BasicConstraintsExtension,
  KeyUsagesExtension,
  SubjectAlternativeNameExtension,
} from "@peculiar/x509";
import * as c from "../../../web/js/crypto/index.js";
import { toBase64url, fromBase64url } from "../../../web/js/crypto/index.js";
import { build } from "esbuild";
import { mkdirSync } from "node:fs";
import { fileURLToPath } from "node:url";

export const testdata = (name) =>
  new URL("../../../testdata/" + name, import.meta.url);

// A fresh module graph (own config and descriptor registry) for isolation tests.
let isolatedCount = 0;
export async function importIsolated() {
  const dir = fileURLToPath(
    new URL("../../../node_modules/.cache/anonce-tests/", import.meta.url),
  );
  mkdirSync(dir, { recursive: true });
  const outfile = dir + `crypto-${process.pid}-${++isolatedCount}.mjs`;
  await build({
    entryPoints: [
      fileURLToPath(
        new URL("../../../web/js/crypto/index.js", import.meta.url),
      ),
    ],
    outfile,
    bundle: true,
    packages: "external",
    format: "esm",
    platform: "browser",
    logLevel: "silent",
  });
  return import(outfile);
}

const bytes = (n, fill = 1) => new Uint8Array(n).fill(fill);
const b64 = toBase64url;
globalThis.location = { origin: "https://anonce.test" };
const deploymentId = bytes(32),
  accountId = bytes(16),
  reviewId = bytes(16, 2);
const receiptSeed = bytes(32, 3),
  receiptPublicKey = ed25519.getPublicKey(receiptSeed);
const receiptKeyId = sha256(receiptPublicKey);
const caKeys = await crypto.subtle.generateKey("Ed25519", true, [
  "sign",
  "verify",
]);
const historicalDates = {
  notBefore: new Date("2020-01-01T00:00:00Z"),
  notAfter: new Date("2021-01-01T00:00:00Z"),
};
const ca = await X509CertificateGenerator.createSelfSigned(
  {
    ...historicalDates,
    name: "CN=Test CA",
    keys: caKeys,
    signingAlgorithm: { name: "Ed25519" },
    extensions: [
      new BasicConstraintsExtension(true, 0, true),
      new KeyUsagesExtension(32, true),
    ],
  },
  crypto,
);
const receiptKeys = [
  {
    receipt_key_id: b64(receiptKeyId),
    receipt_public_key: b64(receiptPublicKey),
  },
];
const trust = {
  v: 1,
  deployment_id: b64(deploymentId),
  receipt_key_id: b64(receiptKeyId),
  receipt_keys: receiptKeys,
};
const init = {
  deploymentId,
  origin: location.origin,
  caCertificate: new Uint8Array(ca.rawData),
  receiptKeys,
  receiptKeyId,
  limits: c.DEFAULT_LIMITS,
};
await c.initCrypto(init);
const membership = await c.generateMembershipKey();
const memberPublicKey = await crypto.subtle.importKey(
  "raw",
  membership.publicKey,
  "Ed25519",
  true,
  ["verify"],
);
const certificate = await X509CertificateGenerator.create(
  {
    ...historicalDates,
    subject: "CN=Member",
    issuer: ca.subject,
    publicKey: memberPublicKey,
    signingKey: caKeys.privateKey,
    signingAlgorithm: { name: "Ed25519" },
    extensions: [
      new BasicConstraintsExtension(false, undefined, true),
      new KeyUsagesExtension(1, true),
      new SubjectAlternativeNameExtension([
        {
          type: "url",
          value: `urn:anonce:deployment:${b64(deploymentId)}:org:${b64(accountId)}:member:${b64(accountId)}`,
        },
      ]),
    ],
  },
  crypto,
);
const rsaSuite = RSABSSA.SHA384.PSS.Randomized();
const rsa = await rsaSuite.generateKey({
  modulusLength: 3072,
  publicExponent: new Uint8Array([1, 0, 1]),
});
const spki = new Uint8Array(
  await crypto.subtle.exportKey("spki", rsa.publicKey),
);
const recipient = await c.generateRecipientKey();
const contentKey = await c.generateContentKey();
const content = {
  v: 1,
  title: "Review",
  description: "",
  questions: [
    { id: "q1", type: "text", label: "Feedback", required: true, choices: [] },
  ],
};
const encrypted_content = await c.sealReviewContent({
  reviewId,
  orgId: accountId,
  contentKey,
  content,
});
const descriptorJSON = {
  v: 3,
  deployment_id: b64(deploymentId),
  review_id: b64(reviewId),
  org_id: b64(accountId),
  reviewer_membership_id: b64(accountId),
  reviewer_certificate: b64(new Uint8Array(certificate.rawData)),
  encrypted_content,
  recipient_public_key: b64(recipient.publicKey),
  issuer_key_id: b64(sha256(spki)),
  issuer_public_key: b64(spki),
};
const descriptorBytes = c.utf8(JSON.stringify(descriptorJSON));
const descriptorSignature = await c.signDescriptor({
  descriptorBytes,
  membershipSeed: membership.seed,
});
const descriptor = await c.verifyDescriptor({
  descriptorBytes,
  signature: descriptorSignature,
  expectedReviewId: reviewId,
});
await c.openDescriptorContent({ descriptor, contentKey });
async function withQuestions(questions) {
  const encrypted_content = await c.sealReviewContent({
    reviewId,
    orgId: accountId,
    contentKey,
    content: { ...content, questions },
  });
  const bytes = c.utf8(
    JSON.stringify({ ...descriptorJSON, encrypted_content }),
  );
  const signature = await c.signDescriptor({
    descriptorBytes: bytes,
    membershipSeed: membership.seed,
  });
  const descriptor = await c.verifyDescriptor({
    descriptorBytes: bytes,
    signature,
    expectedReviewId: reviewId,
  });
  await c.openDescriptorContent({ descriptor, contentKey });
  return { descriptorBytes: bytes, descriptor };
}

function signedReceipt(overrides = {}, seed = receiptSeed) {
  const receipt = {
    v: 2,
    deployment_id: b64(deploymentId),
    receipt_id: b64(bytes(16, 5)),
    review_id: b64(reviewId),
    descriptor_hash: b64(bytes(32, 7)),
    issuer_key_id: b64(bytes(32, 8)),
    response_hash: b64(bytes(32, 9)),
    accepted_at: "1",
    receipt_key_id: b64(sha256(ed25519.getPublicKey(seed))),
    ...overrides,
  };
  const fields = [
    "deployment_id",
    "receipt_id",
    "review_id",
    "descriptor_hash",
    "issuer_key_id",
    "response_hash",
  ].map((k) => fromBase64url(receipt[k]));
  receipt.signature = b64(
    ed25519.sign(
      c.encodeContext("receipt-v2", [
        ...fields,
        c.u64be(receipt.accepted_at),
        fromBase64url(receipt.receipt_key_id),
      ]),
      seed,
    ),
  );
  return receipt;
}
function receiptArgs(receipt = signedReceipt(), receiptTrust = trust) {
  return {
    receipt,
    trust: receiptTrust,
    expectedDeploymentId: fromBase64url(receipt.deployment_id),
    expectedReviewId: fromBase64url(receipt.review_id),
    expectedDescriptorHash: fromBase64url(receipt.descriptor_hash),
    expectedIssuerKeyId: fromBase64url(receipt.issuer_key_id),
    expectedResponseHash: fromBase64url(receipt.response_hash),
  };
}

export {
  c,
  bytes,
  b64,
  deploymentId,
  accountId,
  reviewId,
  receiptSeed,
  receiptPublicKey,
  receiptKeyId,
  caKeys,
  historicalDates,
  ca,
  receiptKeys,
  trust,
  init,
  membership,
  memberPublicKey,
  certificate,
  rsaSuite,
  rsa,
  spki,
  recipient,
  contentKey,
  content,
  encrypted_content,
  descriptorJSON,
  descriptorBytes,
  descriptorSignature,
  descriptor,
  withQuestions,
  signedReceipt,
  receiptArgs,
};
