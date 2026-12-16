// SPDX-License-Identifier: AGPL-3.0-only
// Response submission and receipt verification.
import * as C from "../../dist/crypto.bundle.js";
import { request, APIError } from "../lib/api.js";
import { bytes } from "./util.js";
import { store, active, checkGeneration } from "./session.js";
import { verifyEnvelopeReceipt } from "./descriptors.js";
import { local, pendingSave, finishPending } from "./pending.js";

export async function checkedReceipt(
  p,
  receipt,
  s = active(),
  expectedGeneration = store.generation,
) {
  // Acceptance requires a verified receipt for this exact encrypted submission,
  // not merely a valid signature for the same review.
  checkGeneration(expectedGeneration, s);
  const descriptorBytes = bytes(p.descriptor),
    descriptor = await C.verifyDescriptor({
      descriptorBytes,
      signature: bytes(p.descriptorSignature),
      expectedReviewId: bytes(p.reviewId),
    });
  if (
    !p.submission ||
    p.submission.review_id !== p.reviewId ||
    p.submission.issuer_key_id !== descriptor.issuer_key_id ||
    p.submission.enc !== p.encrypted.enc ||
    p.submission.ciphertext !== p.encrypted.ciphertext
  )
    throw new APIError(
      "INVALID_RECEIPT",
      "The receipt does not match the pending response.",
    );
  receipt = await verifyEnvelopeReceipt(
    { descriptorBytes, descriptor },
    p.submission,
    receipt,
  );
  checkGeneration(expectedGeneration, s);
  p.receipt = receipt;
  p.revision++;
  await pendingSave(p, s, expectedGeneration);
  checkGeneration(expectedGeneration, s);
  return { status: "accepted", receipt };
}
export async function submitResponse({ pendingId }) {
  const s = active(),
    expectedGeneration = store.generation;
  let p = await local(pendingId, s, expectedGeneration);
  checkGeneration(expectedGeneration, s);
  if (!p)
    throw new APIError(
      "PENDING_NOT_FOUND",
      "Sign in on the original browser to restore this pending response.",
    );
  if (p.receipt) return checkedReceipt(p, p.receipt, s, expectedGeneration);
  try {
    p = await finishPending(p, s, expectedGeneration);
    checkGeneration(expectedGeneration, s);
    return await checkedReceipt(
      p,
      await request("/api/anon/submissions", {
        method: "POST",
        body: p.submission,
        anonymous: true,
      }),
      s,
      expectedGeneration,
    );
  } catch (e) {
    checkGeneration(expectedGeneration, s);
    if (e.code === "NETWORK_ERROR") return { status: "pending", pendingId };
    throw e;
  }
}
export async function lookupReceipt({ pendingId }) {
  const s = active(),
    expectedGeneration = store.generation;
  const p = await local(pendingId, s, expectedGeneration);
  checkGeneration(expectedGeneration, s);
  if (!p?.submission) return { status: "pending", pendingId };
  if (p.receipt) return checkedReceipt(p, p.receipt, s, expectedGeneration);
  try {
    return await checkedReceipt(
      p,
      await request("/api/anon/receipts/lookup", {
        method: "POST",
        anonymous: true,
        body: {
          review_id: p.reviewId,
          issuer_key_id: p.submission.issuer_key_id,
          serial: p.authorization.serial,
        },
      }),
      s,
      expectedGeneration,
    );
  } catch (e) {
    checkGeneration(expectedGeneration, s);
    if (["NOT_FOUND", "not_found", "NETWORK_ERROR"].includes(e.code))
      return { status: "pending", pendingId };
    throw e;
  }
}
