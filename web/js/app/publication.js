// SPDX-License-Identifier: AGPL-3.0-only
// Staged review publication. Retries keep their signed payloads in the owning
// session cache so an interrupted publication resumes with the exact bytes.
import * as C from "../../dist/crypto.bundle.js";
import { request, jsonBytes, toWire, APIError } from "../lib/api.js";
import { id, bytes, canonical, keyUnavailable } from "./util.js";
import { store, active, checkGeneration } from "./session.js";
import { cacheState } from "./device-cache.js";
import { signed } from "./member-request.js";
import { reviewKeys } from "./vault.js";
import { ensureCertificate } from "./organizations.js";

const RESUMABLE_REJECTIONS = new Set([401, 403, 408, 429]);

export async function contentRecipients(
  reviewId,
  orgId,
  publicationId,
  after,
  remaining,
) {
  const page = await request(
    `/api/member/reviews/${reviewId}/content-recipients?publication_id=${encodeURIComponent(publicationId)}${after ? "&after=" + encodeURIComponent(after) : ""}`,
  );
  if (
    !Array.isArray(page.items) ||
    page.items.length > 100 ||
    page.items.length > remaining
  )
    throw keyUnavailable();
  const recipients = [];
  let previous = after;
  for (const recipient of page.items) {
    if (
      !canonical(recipient.membership_id, 16) ||
      (previous !== undefined && recipient.membership_id <= previous)
    )
      throw keyUnavailable();
    previous = recipient.membership_id;
    recipients.push(
      await C.verifyContentRecipient({ orgId: bytes(orgId), recipient }),
    );
  }
  const next = page.next;
  if (next !== null && typeof next !== "string") throw keyUnavailable();
  if (
    next != null &&
    (!page.items.length ||
      next !== page.items.at(-1).membership_id ||
      (after !== undefined && next <= after))
  )
    throw keyUnavailable();
  if ((next == null) !== (page.items.length === remaining))
    throw keyUnavailable();
  return { recipients, next };
}

export async function prepareStagedPublication(reviewId, expectedRevision) {
  const s = active(),
    expectedGeneration = store.generation;
  const existing = s.pendingReviewPublishes?.[reviewId];
  if (existing)
    return sendPublication(reviewId, existing, s, expectedGeneration);
  const r = await request(`/api/member/reviews/${reviewId}`);
  checkGeneration(expectedGeneration, s);
  const cert = await ensureCertificate(r.org_id, expectedGeneration);
  checkGeneration(expectedGeneration, s);
  if (!canonical(cert.membership_id, 16)) throw keyUnavailable();
  const keys = await reviewKeys(reviewId);
  checkGeneration(expectedGeneration, s);
  const content = await C.openDraftContent({
    reviewId: bytes(reviewId),
    orgId: bytes(r.org_id),
    contentKey: keys.contentKey,
    encryptedContent: r.encrypted_content,
  });
  checkGeneration(expectedGeneration, s);
  C.validateReviewContent(content, { publish: true });
  // The server supplies the issuer key; validate it before signing it into the
  // descriptor (RSA-3072, e=65537, key ID = SHA-256 of the SPKI).
  await C.validateIssuerKey({
    issuerKeyId: r.issuer_key_id,
    issuerPublicKey: r.issuer_public_key,
  });
  checkGeneration(expectedGeneration, s);
  const descriptor = {
    v: 3,
    deployment_id: store.config.deployment_id,
    review_id: reviewId,
    org_id: r.org_id,
    reviewer_membership_id: cert.membership_id,
    reviewer_certificate: cert.certificate,
    encrypted_content: r.encrypted_content,
    recipient_public_key: C.toBase64url(
      await C.recipientPublicKey({ privateKey: keys.privateKey }),
    ),
    issuer_key_id: r.issuer_key_id,
    issuer_public_key: r.issuer_public_key,
  };
  const descriptorBytes = jsonBytes(descriptor);
  checkGeneration(expectedGeneration, s);
  if (descriptorBytes.length > C.getLimits().max_descriptor_bytes)
    throw new APIError("INVALID_CONTENT", "Review descriptor is too large.");
  const payload = toWire({
    request_id: id(),
    expected_revision: String(expectedRevision),
    descriptor: descriptorBytes,
    descriptor_signature: await C.signDescriptor({
      descriptorBytes,
      membershipSeed: s.membershipSeed,
    }),
  });
  checkGeneration(expectedGeneration, s);
  if (jsonBytes(payload).length > 1536 * 1024)
    throw new APIError("INVALID_CONTENT", "Publication payload is too large.");
  const pending = { start: payload, orgId: r.org_id, uploaded: 0 };
  (s.pendingReviewPublishes ||= {})[reviewId] = pending;
  await cacheState(s, expectedGeneration);
  checkGeneration(expectedGeneration, s);
  return sendPublication(reviewId, pending, s, expectedGeneration);
}

export async function sendPublication(
  reviewId,
  pending,
  s = active(),
  expectedGeneration = store.generation,
) {
  checkGeneration(expectedGeneration, s);
  try {
    const base = `/api/member/reviews/${reviewId}`;
    if (!pending.publicationId) {
      const result = await signed(
        `${base}/publication`,
        "review-publication-start",
        pending.start,
        { membership_sig: s.membershipSeed },
        "POST",
        expectedGeneration,
      );
      checkGeneration(expectedGeneration, s);
      if (
        !canonical(result?.publication_id, 16) ||
        !Number.isSafeInteger(result.recipient_count) ||
        result.recipient_count < 1 ||
        result.recipient_count > 100000 ||
        typeof result.expires_at !== "string" ||
        !/^[0-9]+$/.test(result.expires_at)
      )
        throw keyUnavailable();
      pending.publicationId = result.publication_id;
      pending.count = result.recipient_count;
      pending.expiresAt = result.expires_at;
      await cacheState(s, expectedGeneration);
      checkGeneration(expectedGeneration, s);
    }
    while (pending.uploaded < pending.count || pending.batch) {
      if (!pending.batch) {
        const { recipients, next } = await contentRecipients(
          reviewId,
          pending.orgId,
          pending.publicationId,
          pending.after,
          pending.count - pending.uploaded,
        );
        checkGeneration(expectedGeneration, s);
        const keys = await reviewKeys(reviewId);
        checkGeneration(expectedGeneration, s);
        const envelopes = [];
        for (let i = 0; i < recipients.length; i += 8) {
          envelopes.push(
            ...(await Promise.all(
              recipients.slice(i, i + 8).map((recipient) =>
                C.sealReviewContentKey({
                  descriptorBytes: bytes(pending.start.descriptor),
                  orgId: bytes(pending.orgId),
                  reviewId: bytes(reviewId),
                  membershipId: recipient.membershipId,
                  encryptionPublicKey: recipient.encryptionPublicKey,
                  contentKey: keys.contentKey,
                }),
              ),
            )),
          );
          checkGeneration(expectedGeneration, s);
        }
        // Persist randomized envelopes and request ID before sending; retry verbatim.
        pending.batch = toWire({
          request_id: id(),
          publication_id: pending.publicationId,
          content_key_envelopes: envelopes,
        });
        pending.next = next;
        await cacheState(s, expectedGeneration);
        checkGeneration(expectedGeneration, s);
      }
      const ack = await signed(
        `${base}/publication/envelopes`,
        "review-publication-envelopes",
        pending.batch,
        { membership_sig: s.membershipSeed },
        "POST",
        expectedGeneration,
      );
      checkGeneration(expectedGeneration, s);
      if (!ack || ack.ok !== true) throw keyUnavailable();
      pending.uploaded += pending.batch.content_key_envelopes.length;
      pending.after = pending.next;
      delete pending.batch;
      delete pending.next;
      await cacheState(s, expectedGeneration);
      checkGeneration(expectedGeneration, s);
    }
    // Finalization is separately persisted so an unknown outcome reuses its ID.
    if (!pending.finalize) {
      pending.finalize = {
        request_id: id(),
        expected_revision: pending.start.expected_revision,
        publication_id: pending.publicationId,
      };
      await cacheState(s, expectedGeneration);
      checkGeneration(expectedGeneration, s);
    }
    const result = await signed(
      `/api/member/reviews/${reviewId}/publish`,
      "review-publish",
      pending.finalize,
      { membership_sig: s.membershipSeed },
      "POST",
      expectedGeneration,
    );
    checkGeneration(expectedGeneration, s);
    if (!result || result.state !== "published") throw keyUnavailable();
    delete s.pendingReviewPublishes[reviewId];
    await cacheState(s, expectedGeneration);
    checkGeneration(expectedGeneration, s);
    return result;
  } catch (e) {
    checkGeneration(expectedGeneration, s);
    const status = e.status ?? e.statusCode;
    // Unknown outcomes keep the exact request, including malformed success replies.
    // 401/403 mean this session lacks authority right now, not that the staged
    // publication is invalid, so the progress stays resumable after sign-in.
    if (status >= 500 || RESUMABLE_REJECTIONS.has(status)) throw e;
    if (status >= 400 && status < 500) {
      delete s.pendingReviewPublishes?.[reviewId];
      await cacheState(s, expectedGeneration);
      checkGeneration(expectedGeneration, s);
    }
    throw e;
  }
}
export async function publishReview({ reviewId, expectedRevision }) {
  return prepareStagedPublication(reviewId, expectedRevision);
}
