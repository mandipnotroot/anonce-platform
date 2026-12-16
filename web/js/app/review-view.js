// SPDX-License-Identifier: AGPL-3.0-only
// Review view construction and member content-key opening.
import * as C from "../../dist/crypto.bundle.js";
import { allEncrypted } from "../../dist/storage.bundle.js";
import { bytes, keyUnavailable, isTransient } from "./util.js";
import { store, active, checkGeneration } from "./session.js";
import { reviewKeys } from "./vault.js";
import { refreshMemberships } from "./organizations.js";
import { publicDescriptor, verifyEnvelopeReceipt } from "./descriptors.js";

export const normalizeQuestion = (q) => ({
  id: q.id,
  text: q.label,
  type: q.type,
  required: q.required,
  options: (q.choices || []).map((c) => c.label),
});
export function reviewView(r, content) {
  return {
    ...r,
    ...content,
    content,
    contentState: content ? "open" : "locked",
    completedOnThisBrowser: false,
    id: r.id || r.review_id,
    status: r.status || r.state,
    questions: content?.questions.map(normalizeQuestion) || [],
    ...(r.is_creator === true
      ? {
          maxResponses: r.max_responses,
          opensAt: r.opens_at,
          closesAt: r.closes_at,
        }
      : {}),
  };
}
export async function memberContentKey(
  r,
  p,
  getVault,
  getMemberships = refreshMemberships,
) {
  if (r.is_creator === true)
    return (await reviewKeys(r.review_id || r.id, getVault)).contentKey;
  const s = active();
  if (!r.content_key_envelope || !s.encryptionPrivateKey)
    throw keyUnavailable();
  const expectedGeneration = store.generation;
  const memberships = await getMemberships();
  checkGeneration(expectedGeneration, s);
  const membership = memberships.find((m) => m.org_id === r.org_id);
  const membershipId = membership?.membership_id || membership?.id;
  if (!membershipId || r.content_key_envelope.membership_id !== membershipId)
    throw keyUnavailable();
  return C.openReviewContentKey({
    descriptor: p.descriptor,
    descriptorBytes: p.descriptorBytes,
    membershipId: bytes(membershipId),
    encryptionPrivateKey: s.encryptionPrivateKey,
    envelope: r.content_key_envelope,
  });
}
export async function completedHere(reviewId) {
  const s = active();
  for (const object of await allEncrypted()) {
    try {
      const p = JSON.parse(
        new TextDecoder().decode(
          await C.openVaultObject({
            accountId: bytes(s.accountId),
            masterKey: s.masterKey,
            object,
          }),
        ),
      );
      if (
        p.reviewId !== reviewId ||
        !p.receipt ||
        !p.submission ||
        p.submission.enc !== p.encrypted.enc ||
        p.submission.ciphertext !== p.encrypted.ciphertext ||
        p.submission.review_id !== reviewId
      )
        continue;
      const descriptorBytes = bytes(p.descriptor);
      const descriptor = await C.verifyDescriptor({
        descriptorBytes,
        signature: bytes(p.descriptorSignature),
        expectedReviewId: bytes(reviewId),
      });
      if (p.submission.issuer_key_id !== descriptor.issuer_key_id) continue;
      await verifyEnvelopeReceipt(
        { descriptorBytes, descriptor },
        p.submission,
        p.receipt,
      );
      return true;
    } catch {
      /* Invalid local records are not evidence of completion. */
    }
  }
  return false;
}
export async function openedReview(r, contentKey, getVault, getMemberships) {
  const s = active();
  const expectedGeneration = store.generation;
  const reviewId = r.review_id || r.id;
  let view;
  try {
    if ((r.state || r.status) !== "draft") {
      const p = await publicDescriptor(reviewId);
      checkGeneration(expectedGeneration, s);
      contentKey ||= await memberContentKey(r, p, getVault, getMemberships);
      view = reviewView(
        { ...r, descriptor: p.descriptor },
        await C.openDescriptorContent({ descriptor: p.descriptor, contentKey }),
      );
    } else {
      if (r.is_creator !== true) throw keyUnavailable();
      contentKey ||= (await reviewKeys(reviewId, getVault)).contentKey;
      view = reviewView(
        r,
        await C.openDraftContent({
          reviewId: bytes(reviewId),
          orgId: bytes(r.org_id),
          contentKey,
          encryptedContent: r.encrypted_content,
        }),
      );
    }
  } catch (e) {
    checkGeneration(expectedGeneration, s);
    // Only a definitive failure means the review is locked for this member.
    if (isTransient(e)) throw e;
    view = reviewView(r);
  }
  checkGeneration(expectedGeneration, s);
  view.completedOnThisBrowser = await completedHere(reviewId);
  checkGeneration(expectedGeneration, s);
  return view;
}
