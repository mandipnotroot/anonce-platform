// SPDX-License-Identifier: AGPL-3.0-only
// Response preparation, listing and export.
import * as C from "../../dist/crypto.bundle.js";
import { request, toWire, APIError } from "../lib/api.js";
import { id, bytes } from "./util.js";
import { store, active, checkGeneration } from "./session.js";
import { reviewKeys } from "./vault.js";
import { publicDescriptor, verifyEnvelopeReceipt } from "./descriptors.js";
import { memberContentKey } from "./review-view.js";
import { pendingSave } from "./pending.js";

export async function prepareResponse({ reviewId, answers }) {
  const s = active(),
    expectedGeneration = store.generation;
  const p = await publicDescriptor(reviewId);
  checkGeneration(expectedGeneration, s);
  const review = await request(`/api/member/reviews/${reviewId}`);
  checkGeneration(expectedGeneration, s);
  const contentKey = await memberContentKey(review, p);
  checkGeneration(expectedGeneration, s);
  const content = await C.openDescriptorContent({
    descriptor: p.descriptor,
    contentKey,
  });
  const answerMap = Object.fromEntries(
    answers
      .filter((a) => a.value !== null && a.value !== undefined)
      .map((a) => {
        const q = content.questions.find((q) => q.id === a.questionId);
        const convert = (v) =>
          q?.type === "text"
            ? v
            : q?.choices.find((c) => c.label === v || c.id === v)?.id || v;
        return [
          a.questionId,
          Array.isArray(a.value) ? a.value.map(convert) : convert(a.value),
        ];
      }),
  );
  const pendingId = id();
  const encrypted = await C.encryptResponse({ ...p, answers: answerMap });
  const authorization = await C.prepareAuthorization(p);
  const pending = {
    pendingId,
    reviewId,
    requestId: id(),
    descriptor: C.toBase64url(p.descriptorBytes),
    descriptorSignature: p.descriptor_signature,
    title: content.title,
    authorization: toWire(authorization),
    encrypted: toWire(encrypted),
    revision: 1,
  };
  await pendingSave(pending, s, expectedGeneration);
  checkGeneration(expectedGeneration, s);
  return { pendingId };
}
// Receipts issued before day rounding carry exact seconds. They are verified
// unchanged; only the verified value shown and exported is rounded down to
// 00:00 UTC.
const DAY_SECONDS = 86400n;
const dayStart = (seconds) =>
  String((BigInt(seconds) / DAY_SECONDS) * DAY_SECONDS);
export async function listResponses({ reviewId, after }) {
  const s = active();
  const expectedGeneration = store.generation;
  const p = await publicDescriptor(reviewId);
  checkGeneration(expectedGeneration, s);
  const keys = await reviewKeys(reviewId),
    privateKey = keys.privateKey;
  const content = await C.openDescriptorContent({
    descriptor: p.descriptor,
    contentKey: keys.contentKey,
  });
  checkGeneration(expectedGeneration, s);
  const result = await request(
      `/api/member/reviews/${reviewId}/submissions${after ? "?after=" + encodeURIComponent(after) : ""}`,
    ),
    items = [];
  for (const item of result.items) {
    let acceptedAt = null;
    try {
      const receipt = await verifyEnvelopeReceipt(p, item, item.receipt);
      if (item.id !== receipt.receipt_id)
        throw new Error("Receipt identifier mismatch");
      acceptedAt = dayStart(receipt.accepted_at);
      const decoded = await C.decryptResponse({
        ...p,
        recipientPrivateKey: privateKey,
        enc: bytes(item.enc),
        ciphertext: bytes(item.ciphertext),
      });
      const answerMap = decoded.answers;
      items.push({
        id: item.id,
        acceptedAt,
        status: "valid",
        answers: Object.entries(answerMap).map(([questionId, value]) => {
          const q = content.questions.find((q) => q.id === questionId),
            label = (v) => q?.choices.find((c) => c.id === v)?.label || v;
          return {
            questionId,
            value: Array.isArray(value) ? value.map(label) : label(value),
          };
        }),
      });
    } catch {
      items.push({
        id: item.id,
        acceptedAt,
        status: "invalid",
        error: "RESPONSE_UNREADABLE",
        answers: [],
      });
    }
  }
  checkGeneration(expectedGeneration, s);
  return { items, next: result.next ?? null };
}
export async function exportResponses({ reviewId, format }) {
  if (!["json", "csv"].includes(format))
    throw new APIError("INVALID_FORMAT", "Choose JSON or CSV.");
  const s = active();
  const expectedGeneration = store.generation;
  const result = { items: [] };
  let after;
  const seen = new Set();
  do {
    const page = await listResponses({ reviewId, after });
    checkGeneration(expectedGeneration, s);
    result.items.push(...page.items);
    after = page.next;
    if (after && seen.has(after))
      throw new APIError(
        "INVALID_RESPONSE",
        "The response pagination could not be completed.",
      );
    if (after) seen.add(after);
  } while (after);
  const csvCell = (x) =>
    '"' +
    String(x ?? "")
      .replace(/^[=+@\-\t\r]/, "'$&")
      .replaceAll('"', '""') +
    '"';
  const content =
    format === "json"
      ? JSON.stringify(result.items, null, 2)
      : [
          "response_id,accepted_at,status,error,question_id,value",
          ...result.items.flatMap((r) =>
            (r.answers.length ? r.answers : [{}]).map((a) =>
              [
                r.id,
                r.acceptedAt,
                r.status,
                r.error,
                a.questionId,
                Array.isArray(a.value) ? a.value.join("; ") : a.value,
              ]
                .map(csvCell)
                .join(","),
            ),
          ),
        ].join("\r\n");
  const mimeType =
    format === "json" ? "application/json" : "text/csv;charset=utf-8";
  checkGeneration(expectedGeneration, s);
  return {
    filename: `review-${reviewId}.${format}`,
    mimeType,
    blob: new Blob([content], { type: mimeType }),
  };
}
