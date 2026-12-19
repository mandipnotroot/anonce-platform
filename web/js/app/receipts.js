// SPDX-License-Identifier: AGPL-3.0-only
// Response submission and receipt verification.
import * as C from "../../dist/crypto.bundle.js";
import { request, APIError } from "../lib/api.js";
import { bytes, isTransient } from "./util.js";
import { store, active, checkGeneration } from "./session.js";
import { verifyEnvelopeReceipt } from "./descriptors.js";
import {
  local,
  pendingSave,
  finishPending,
  collectPending,
} from "./pending.js";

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
  delete p.retryAfter;
  delete p.retryAttempts;
  p.revision++;
  await pendingSave(p, s, expectedGeneration);
  checkGeneration(expectedGeneration, s);
  attempts.delete(p.pendingId);
  return { status: "accepted", receipt };
}
// Retry scheduling applies only after an actual transient failure.
const RETRY_MIN_MS = 5000;
const BACKOFF_BASE_MS = 30000;
const BACKOFF_CAP_MS = 600000;
const timers = new Map();
const attempts = new Map();
// Items waiting out a failed send, and sends queued or running, per pending item.
const retryAt = new Map();
const inflight = new Map();
let tail = Promise.resolve();

// Uniform integer in [0, n) from the CSPRNG, without modulo bias.
function uniform(n) {
  const limit = 0x100000000 - (0x100000000 % n),
    word = new Uint32Array(1);
  do crypto.getRandomValues(word);
  while (word[0] >= limit);
  return word[0] % n;
}
const backoffMs = (n) =>
  Math.max(
    RETRY_MIN_MS,
    uniform(Math.min(BACKOFF_CAP_MS, BACKOFF_BASE_MS * 2 ** n) + 1),
  );
const isClosed = (e) =>
  e?.status === 410 || ["CLOSED", "closed"].includes(e?.code);
const terminalResult = (p) => ({
  status: p.terminal === "limit_reached" ? "limit_reached" : "closed",
  pendingId: p.pendingId,
});
// Serializes sends: one anonymous request at a time.
function enqueue(task) {
  const run = tail.then(task);
  tail = run.catch(() => {});
  return run;
}
// Share a queued or running attempt for the same item. Manual retries use the
// same path and cannot bypass backoff after an actual failure.
function run(pendingId, s, expectedGeneration) {
  if (inflight.has(pendingId)) return inflight.get(pendingId);
  const job = enqueue(() => advance(pendingId, s, expectedGeneration));
  inflight.set(pendingId, job);
  const done = () => {
    if (inflight.get(pendingId) === job) inflight.delete(pendingId);
  };
  job.then(done, done);
  return job;
}
function schedule(pendingId, at, s, expectedGeneration) {
  clearTimeout(timers.get(pendingId));
  timers.set(
    pendingId,
    setTimeout(
      () => {
        timers.delete(pendingId);
        retryAt.delete(pendingId);
        if (store.generation !== expectedGeneration || store.state !== s)
          return;
        run(pendingId, s, expectedGeneration).catch(() => {});
      },
      Math.max(0, at - Date.now()),
    ),
  );
}
export function stopQueue() {
  for (const timer of timers.values()) clearTimeout(timer);
  timers.clear();
  attempts.clear();
  retryAt.clear();
  inflight.clear();
}
// Resume issued submissions immediately, respecting persisted retry deadlines.
export async function processDueSubmissions() {
  const s = store.state,
    expectedGeneration = store.generation;
  if (!s) return;
  for (const p of await collectPending(s)) {
    checkGeneration(expectedGeneration, s);
    if (p.receipt || p.terminal || !(p.submission || p.issuancePayload))
      continue;
    if (timers.has(p.pendingId)) continue;
    if (p.retryAfter > Date.now()) {
      retryAt.set(p.pendingId, p.retryAfter);
      schedule(p.pendingId, p.retryAfter, s, expectedGeneration);
    } else {
      await run(p.pendingId, s, expectedGeneration);
    }
  }
}
export function startQueue() {
  stopQueue();
  setTimeout(() => processDueSubmissions().catch(() => {}), 0);
}
async function advance(pendingId, s, expectedGeneration) {
  checkGeneration(expectedGeneration, s);
  // The backoff is never skipped by an automatic call.
  if (retryAt.get(pendingId) > Date.now())
    return { status: "pending", pendingId };
  let p = await local(pendingId, s, expectedGeneration);
  checkGeneration(expectedGeneration, s);
  if (!p)
    throw new APIError(
      "PENDING_NOT_FOUND",
      "Sign in on the original browser to restore this pending response.",
    );
  if (p.receipt) return checkedReceipt(p, p.receipt, s, expectedGeneration);
  if (p.terminal) {
    attempts.delete(pendingId);
    return terminalResult(p);
  }
  if (p.retryAfter > Date.now()) {
    retryAt.set(pendingId, p.retryAfter);
    schedule(pendingId, p.retryAfter, s, expectedGeneration);
    return { status: "pending", pendingId };
  }
  let issuing = !p.submission;
  try {
    p = await finishPending(p, s, expectedGeneration);
    checkGeneration(expectedGeneration, s);
    issuing = false;
    clearTimeout(timers.get(pendingId));
    timers.delete(pendingId);
    retryAt.delete(pendingId);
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
    // Only issuance has this definitive per-member response-limit rejection.
    // A submission already prepared may have an accepted receipt to recover.
    if (
      issuing &&
      !p.submission &&
      e.code === "QUOTA_EXHAUSTED" &&
      e.status === 409
    ) {
      p.terminal = "limit_reached";
      delete p.retryAfter;
      delete p.retryAttempts;
      p.revision++;
      await pendingSave(p, s, expectedGeneration);
      checkGeneration(expectedGeneration, s);
      clearTimeout(timers.get(pendingId));
      timers.delete(pendingId);
      retryAt.delete(pendingId);
      attempts.delete(pendingId);
      return terminalResult(p);
    }
    if (isClosed(e) && p.submission) {
      p.terminal = "closed";
      delete p.retryAfter;
      delete p.retryAttempts;
      p.revision++;
      await pendingSave(p, s, expectedGeneration);
      attempts.delete(pendingId);
      return { status: "closed", pendingId };
    }
    if (isTransient(e)) {
      // Persist real retry state so sign-in/restore and manual retries cannot
      // skip a failed attempt's full-jitter exponential backoff.
      const n = attempts.get(pendingId) ?? p.retryAttempts ?? 0;
      attempts.set(pendingId, n + 1);
      const at = Date.now() + backoffMs(n);
      p.retryAfter = at;
      p.retryAttempts = n + 1;
      p.revision++;
      await pendingSave(p, s, expectedGeneration);
      checkGeneration(expectedGeneration, s);
      retryAt.set(pendingId, at);
      schedule(pendingId, at, s, expectedGeneration);
      return { status: "pending", pendingId };
    }
    throw e;
  }
}
// Send anonymously as soon as authenticated authorization is ready. Only an
// actual transient failure defers another attempt (manual or automatic).
// Resolves "accepted", "pending" (retried in the background), "closed",
// or "limit_reached" (issuance was definitively rejected).
export function submitResponse({ pendingId }) {
  const s = active(),
    expectedGeneration = store.generation;
  return run(pendingId, s, expectedGeneration);
}
export async function lookupReceipt({ pendingId }) {
  const s = active(),
    expectedGeneration = store.generation;
  const p = await local(pendingId, s, expectedGeneration);
  checkGeneration(expectedGeneration, s);
  if (p?.receipt) return checkedReceipt(p, p.receipt, s, expectedGeneration);
  if (p?.terminal) return terminalResult(p);
  if (!p?.submission) return { status: "pending", pendingId };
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
