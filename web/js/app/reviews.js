// SPDX-License-Identifier: AGPL-3.0-only
// Review listing, creation, editing and deletion.
import * as C from "../../dist/crypto.bundle.js";
import { request, jsonBytes, toWire } from "../lib/api.js";
import { random, id, bytes, time, wipe } from "./util.js";
import {
  store,
  pendingCreates,
  active,
  initialize,
  checkGeneration,
} from "./session.js";
import { cacheState } from "./device-cache.js";
import { signed, mutation } from "./member-request.js";
import { reviewKeys } from "./vault.js";
import { refreshMemberships } from "./organizations.js";
import { reviewView, openedReview } from "./review-view.js";

export function validateContent(content) {
  return C.validateReviewContent(content);
}
export const listReviews = async ({ orgId, after }) => {
  const s = store.state;
  const expectedGeneration = store.generation;
  const r = await request(
    `/api/member/orgs/${orgId}/reviews${after ? "?after=" + encodeURIComponent(after) : ""}`,
  );
  checkGeneration(expectedGeneration, s);
  let vaultRequest;
  const getVault = () => (vaultRequest ||= request("/api/member/vault"));
  let membershipsRequest;
  const getMemberships = () => (membershipsRequest ||= refreshMemberships());
  // One unreadable or unreachable review must not blank the whole list.
  const items = await Promise.all(
    (r.items || []).map(async (item) => {
      try {
        return await openedReview(item, undefined, getVault, getMemberships);
      } catch {
        checkGeneration(expectedGeneration, s);
        return reviewView(item);
      }
    }),
  );
  checkGeneration(expectedGeneration, s);
  return {
    items,
    next: r.next ?? null,
  };
};
export async function getReview({ reviewId }) {
  const s = active();
  const expectedGeneration = store.generation;
  await initialize();
  checkGeneration(expectedGeneration, s);
  const review = await request(`/api/member/reviews/${reviewId}`);
  checkGeneration(expectedGeneration, s);
  const result = await openedReview(review);
  checkGeneration(expectedGeneration, s);
  return result;
}
export async function createReview({ orgId, title, maxResponses = 1 }) {
  const s = active(),
    expectedGeneration = store.generation;
  await initialize();
  checkGeneration(expectedGeneration, s);
  const slot = s.accountId + ":" + orgId;
  let pending = pendingCreates.get(slot) || s.pendingReviewCreates?.[orgId];
  if (pending) pending.contentKey = bytes(pending.contentKey);
  if (!pending) {
    const reviewId = id(),
      contentKey = random(32),
      recipient = await C.generateRecipientKey(),
      content = validateContent({
        v: 1,
        title,
        description: "",
        questions: [],
      });
    const object = await C.sealVaultObject({
      accountId: bytes(s.accountId),
      masterKey: s.masterKey,
      objectId: bytes(reviewId),
      revision: "1",
      plaintext: jsonBytes({
        v: 1,
        kind: "review-keys",
        review_id: reviewId,
        content_key: C.toBase64url(contentKey),
        recipient_private_key: C.toBase64url(recipient.privateKey),
      }),
    });
    pending = {
      content,
      contentKey,
      payload: toWire({
        request_id: id(),
        review_id: reviewId,
        encrypted_content: await C.sealReviewContent({
          reviewId: bytes(reviewId),
          orgId: bytes(orgId),
          contentKey,
          content,
        }),
        max_responses: maxResponses,
        vault_write: { expected_revision: "0", object },
      }),
    };
    checkGeneration(expectedGeneration, s);
    pendingCreates.set(slot, pending);
    (s.pendingReviewCreates ||= {})[orgId] = pending;
    await cacheState(s, expectedGeneration);
    checkGeneration(expectedGeneration, s);
  } else {
    try {
      const r = await request(
        `/api/member/reviews/${pending.payload.review_id}`,
      );
      checkGeneration(expectedGeneration, s);
      const view = await openedReview(r, pending.contentKey);
      checkGeneration(expectedGeneration, s);
      pendingCreates.delete(slot);
      delete s.pendingReviewCreates?.[orgId];
      await cacheState(s, expectedGeneration);
      checkGeneration(expectedGeneration, s);
      return view;
    } catch (e) {
      checkGeneration(expectedGeneration, s);
      if (!["NOT_FOUND", "not_found"].includes(e.code)) throw e;
    }
  }
  let r;
  try {
    r = await signed(
      `/api/member/orgs/${orgId}/reviews`,
      "review-create",
      pending.payload,
      { membership_sig: s.membershipSeed },
      "POST",
      expectedGeneration,
    );
  } catch (e) {
    checkGeneration(expectedGeneration, s);
    if (e?.status !== 409) throw e;
    // A retry of a create that already committed: the review is ours if it exists.
    r = await request(`/api/member/reviews/${pending.payload.review_id}`);
    checkGeneration(expectedGeneration, s);
    if (r?.is_creator !== true) throw e;
  }
  checkGeneration(expectedGeneration, s);
  pendingCreates.delete(slot);
  delete s.pendingReviewCreates?.[orgId];
  await cacheState(s, expectedGeneration);
  checkGeneration(expectedGeneration, s);
  return reviewView(r, pending.content);
}
export async function updateReview({
  reviewId,
  expectedRevision,
  title,
  description,
  questions,
  maxResponses,
  opensAt,
  closesAt,
}) {
  const s = active(),
    expectedGeneration = store.generation;
  const old = await request(`/api/member/reviews/${reviewId}`);
  checkGeneration(expectedGeneration, s);
  const keys = await reviewKeys(reviewId);
  checkGeneration(expectedGeneration, s);
  const previous = await C.openDraftContent({
    reviewId: bytes(reviewId),
    orgId: bytes(old.org_id),
    contentKey: keys.contentKey,
    encryptedContent: old.encrypted_content,
  });
  const wireQuestions = questions.map((q, i) => ({
    id: q.id || previous.questions[i]?.id || id(),
    type: q.type,
    label: q.text,
    required: !!q.required,
    choices: (q.options || []).map((label) => ({
      id:
        previous.questions
          .find((x) => x.id === q.id)
          ?.choices?.find((c) => c.label === label)?.id || id(),
      label,
    })),
  }));
  const content = validateContent({
    v: 1,
    title,
    description,
    questions: wireQuestions,
  });
  const encrypted_content = await C.sealReviewContent({
    reviewId: bytes(reviewId),
    orgId: bytes(old.org_id),
    contentKey: keys.contentKey,
    content,
  });
  checkGeneration(expectedGeneration, s);
  const result = await signed(
    `/api/member/reviews/${reviewId}`,
    "review-update",
    {
      request_id: id(),
      expected_revision: String(expectedRevision),
      encrypted_content,
      max_responses: maxResponses,
      opens_at: time(opensAt),
      closes_at: time(closesAt),
    },
    { membership_sig: s.membershipSeed },
    "PUT",
    expectedGeneration,
  );
  checkGeneration(expectedGeneration, s);
  return reviewView(result, content);
}
export const closeReview = ({ reviewId, expectedRevision }) =>
  mutation(`/reviews/${reviewId}/close`, "review-close", {
    expected_revision: String(expectedRevision),
  });
export async function deleteReview({ reviewId, expectedRevision }) {
  const s = active(),
    expectedGeneration = store.generation;
  const result = await mutation(
    `/reviews/${reviewId}`,
    "review-delete",
    { expected_revision: String(expectedRevision) },
    "DELETE",
  );
  checkGeneration(expectedGeneration, s);
  const discarded = new Set();
  for (const [slot, pending] of pendingCreates)
    if (pending.payload.review_id === reviewId) {
      pendingCreates.delete(slot);
      discarded.add(pending);
    }
  if (s.pendingReviewCreates)
    for (const [orgId, pending] of Object.entries(s.pendingReviewCreates))
      if (pending.payload.review_id === reviewId) {
        delete s.pendingReviewCreates[orgId];
        discarded.add(pending);
      }
  await cacheState(s, expectedGeneration);
  // The deleted review's creation is never retried; its key is no longer needed.
  for (const pending of discarded) wipe(pending.contentKey);
  checkGeneration(expectedGeneration, s);
  return result;
}
