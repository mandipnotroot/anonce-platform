// SPDX-License-Identifier: AGPL-3.0-only
// Public descriptors and envelope receipt verification.
import * as C from "../../dist/crypto.bundle.js";
import { request } from "../lib/api.js";
import { bytes } from "./util.js";

export async function publicDescriptor(reviewId) {
  const p = await request(`/api/public/reviews/${reviewId}`, {
    anonymous: true,
  });
  const descriptorBytes = bytes(p.descriptor);
  const descriptor = await C.verifyDescriptor({
    descriptorBytes,
    signature: bytes(p.descriptor_signature),
    expectedReviewId: bytes(reviewId),
  });
  return { ...p, descriptorBytes, descriptor };
}
export async function verifyEnvelopeReceipt(p, envelope, receipt) {
  const deploymentId = bytes(p.descriptor.deployment_id),
    reviewId = bytes(p.descriptor.review_id),
    issuerKeyId = bytes(p.descriptor.issuer_key_id);
  const descriptorHash = await C.hashBytes(p.descriptorBytes);
  const responseHash = await C.responseHash({
    deploymentId,
    reviewId,
    descriptorHash,
    issuerKeyId,
    enc: bytes(envelope.enc),
    ciphertext: bytes(envelope.ciphertext),
  });
  return C.verifyReceipt({
    receipt,
    trust: C.getReceiptTrust(),
    expectedDeploymentId: deploymentId,
    expectedReviewId: reviewId,
    expectedDescriptorHash: descriptorHash,
    expectedIssuerKeyId: issuerKeyId,
    expectedResponseHash: responseHash,
  });
}
