// SPDX-License-Identifier: AGPL-3.0-only
// Local and remote pending response records.
import * as C from "../../dist/crypto.bundle.js";
import { request, jsonBytes, toWire, APIError } from "../lib/api.js";
import {
  saveSealed,
  loadSealed,
  allEncrypted,
} from "../../dist/storage.bundle.js";
import { bytes } from "./util.js";
import { store, active, checkGeneration } from "./session.js";
import { signed } from "./member-request.js";
import { ensureCertificate } from "./organizations.js";
import { publicDescriptor } from "./descriptors.js";

export async function seal(
  objectId,
  value,
  revision = "1",
  s = active(),
  expectedGeneration = store.generation,
) {
  checkGeneration(expectedGeneration, s);
  const result = await saveSealed({
    accountId: bytes(s.accountId),
    masterKey: s.masterKey,
    objectId: bytes(objectId),
    revision,
    value,
    beforePersist: () => checkGeneration(expectedGeneration, s),
    sealVaultObject: async (options) => {
      const object = await C.sealVaultObject(options);
      checkGeneration(expectedGeneration, s);
      return object;
    },
  });
  checkGeneration(expectedGeneration, s);
  return result;
}
export async function local(
  objectId,
  s = active(),
  expectedGeneration = store.generation,
) {
  checkGeneration(expectedGeneration, s);
  const cached = await loadSealed({
    accountId: bytes(s.accountId),
    masterKey: s.masterKey,
    objectId: bytes(objectId),
    openVaultObject: C.openVaultObject,
  });
  checkGeneration(expectedGeneration, s);
  if (cached) return cached;
  const vault = await request("/api/member/vault"),
    object = vault.objects.find((o) => o.id === objectId);
  checkGeneration(expectedGeneration, s);
  if (!object) return;
  const p = JSON.parse(
    new TextDecoder().decode(
      await C.openVaultObject({
        accountId: bytes(s.accountId),
        masterKey: s.masterKey,
        object,
      }),
    ),
  );
  checkGeneration(expectedGeneration, s);
  if (p.kind === "issuance-pending") {
    validateCompactPending(p, objectId);
    const published = await publicDescriptor(p.reviewId);
    checkGeneration(expectedGeneration, s);
    if (
      C.toBase64url(await C.hashBytes(published.descriptorBytes)) !==
      p.descriptorHash
    )
      throw new APIError(
        "INVALID_RESPONSE",
        "Pending descriptor does not match.",
      );
    p.descriptor = C.toBase64url(published.descriptorBytes);
    p.descriptorSignature = published.descriptor_signature;
    const descriptor = published.descriptor;
    // Restore sealVaultObject's property order after JSONB storage reorders keys.
    const issuanceObject = {
      v: object.v,
      id: object.id,
      revision: object.revision,
      nonce: object.nonce,
      ciphertext: object.ciphertext,
    };
    p.issuancePayload = {
      request_id: p.requestId,
      issuer_key_id: descriptor.issuer_key_id,
      blinded_message: p.authorization.blindedMessage,
      pending_state: { expected_revision: "0", object: issuanceObject },
    };
  } else if (p.pendingId) {
    throw new APIError("INVALID_RESPONSE", "Invalid remote pending response.");
  }
  await pendingSave(p, s, expectedGeneration);
  return p;
}
// Every pending response this account can see: server vault copies and local
// sealed records, newest revision per pendingId.
export async function collectPending(s = active()) {
  const expectedGeneration = store.generation,
    vault = await request("/api/member/vault"),
    found = new Map();
  for (const object of [...vault.objects, ...(await allEncrypted())]) {
    if (!object?.ciphertext || !object?.id) continue;
    let p;
    try {
      p = JSON.parse(
        new TextDecoder().decode(
          await C.openVaultObject({
            accountId: bytes(s.accountId),
            masterKey: s.masterKey,
            object,
          }),
        ),
      );
    } catch {
      continue;
    }
    if (!p.pendingId || !p.reviewId) continue;
    const old = found.get(p.pendingId);
    if (
      !old ||
      Number(p.revision) > Number(old.revision) ||
      (Number(p.revision) === Number(old.revision) &&
        p.terminal === "limit_reached" &&
        !old.receipt)
    )
      found.set(p.pendingId, p);
  }
  checkGeneration(expectedGeneration, s);
  return [...found.values()];
}
export async function listPendingResponses() {
  return {
    items: (await collectPending())
      .filter((p) => !p.receipt && p.terminal !== "limit_reached")
      .map((p) => ({
        pendingId: p.pendingId,
        reviewId: p.reviewId,
        title: p.title || "Encrypted review",
        status: p.terminal ? "closed" : "pending",
      })),
    next: null,
  };
}
export async function pendingSave(
  p,
  s = active(),
  expectedGeneration = store.generation,
) {
  checkGeneration(expectedGeneration, s);
  delete p.submitAfter;
  await seal(p.pendingId, p, String(p.revision || 1), s, expectedGeneration);
}
// Matches the server's protocol.MaxPreparedMessageBytes.
export const MAX_PREPARED_MESSAGE_BYTES = 1024;
export function validateCompactPending(p, objectId) {
  const fail = () => {
    throw new APIError("INVALID_RESPONSE", "Invalid remote pending response.");
  };
  const exact = (value, keys) =>
    value &&
    typeof value === "object" &&
    !Array.isArray(value) &&
    Object.keys(value).sort().join(",") === keys.sort().join(",");
  const encoded = (value, min, max = min) => {
    if (typeof value !== "string" || !/^[A-Za-z0-9_-]+$/.test(value))
      return false;
    const decoded = bytes(value);
    return (
      decoded.length >= min &&
      decoded.length <= max &&
      C.toBase64url(decoded) === value
    );
  };
  if (
    !exact(p, [
      "v",
      "kind",
      "pendingId",
      "reviewId",
      "requestId",
      "descriptorHash",
      "title",
      "authorization",
      "encrypted",
      "revision",
    ]) ||
    p.v !== 1 ||
    p.kind !== "issuance-pending" ||
    p.pendingId !== objectId ||
    !encoded(p.pendingId, 16) ||
    !encoded(p.reviewId, 16) ||
    !encoded(p.requestId, 16) ||
    !encoded(p.descriptorHash, 32) ||
    typeof p.title !== "string" ||
    new TextEncoder().encode(p.title).length > C.MAX_TITLE_BYTES ||
    new TextDecoder().decode(new TextEncoder().encode(p.title)) !== p.title ||
    p.revision !== 1 ||
    !exact(p.authorization, [
      "serial",
      "preparedMessage",
      "blindedMessage",
      "inverse",
    ]) ||
    !encoded(p.authorization.serial, 32) ||
    !encoded(p.authorization.preparedMessage, 32, MAX_PREPARED_MESSAGE_BYTES) ||
    !encoded(p.authorization.blindedMessage, 384) ||
    !encoded(p.authorization.inverse, 384) ||
    !exact(p.encrypted, ["enc", "ciphertext"]) ||
    !encoded(p.encrypted.enc, 32) ||
    !encoded(p.encrypted.ciphertext, 16, C.DEFAULT_LIMITS.max_response_bytes)
  )
    fail();
}
// Only the authenticated issuance copy is padded; local pending objects stay unchanged.
export async function sealIssuancePending(
  p,
  s = active(),
  expectedGeneration = store.generation,
) {
  checkGeneration(expectedGeneration, s);
  const compact = {
    v: 1,
    kind: "issuance-pending",
    pendingId: p.pendingId,
    reviewId: p.reviewId,
    requestId: p.requestId,
    descriptorHash: C.toBase64url(await C.hashBytes(bytes(p.descriptor))),
    title: p.title,
    authorization: p.authorization,
    encrypted: p.encrypted,
    revision: 1,
  };
  validateCompactPending(compact, p.pendingId);
  const plaintext = jsonBytes(toWire(compact)),
    size = C.getLimits().pending_padding_bytes;
  if (plaintext.length > size)
    throw new APIError(
      "INVALID_RESPONSE",
      "The response could not be prepared.",
    );
  const padded = new Uint8Array(size).fill(0x20);
  padded.set(plaintext);
  checkGeneration(expectedGeneration, s);
  const object = await C.sealVaultObject({
    accountId: bytes(s.accountId),
    masterKey: s.masterKey,
    objectId: bytes(p.pendingId),
    revision: "1",
    plaintext: padded,
  });
  checkGeneration(expectedGeneration, s);
  return object;
}
export async function finishPending(
  p,
  s = active(),
  expectedGeneration = store.generation,
) {
  checkGeneration(expectedGeneration, s);
  const descriptorBytes = bytes(p.descriptor),
    descriptor = await C.verifyDescriptor({
      descriptorBytes,
      signature: bytes(p.descriptorSignature),
      expectedReviewId: bytes(p.reviewId),
    });
  checkGeneration(expectedGeneration, s);
  if (!p.submission) {
    if (!p.issuancePayload) {
      // Save the exact sealed issuance request before sending; retries must not
      // generate a new vault ciphertext or consume another authorization.
      await ensureCertificate(descriptor.org_id, expectedGeneration);
      const object = await sealIssuancePending(p, s, expectedGeneration);
      p.issuancePayload = toWire({
        request_id: p.requestId,
        issuer_key_id: descriptor.issuer_key_id,
        blinded_message: bytes(p.authorization.blindedMessage),
        pending_state: { expected_revision: "0", object },
      });
      p.revision++;
      await pendingSave(p, s, expectedGeneration);
    }
    const issued = await signed(
      `/api/member/reviews/${p.reviewId}/issuances`,
      "issue",
      p.issuancePayload,
      { membership_sig: s.membershipSeed },
      "POST",
      expectedGeneration,
    );
    checkGeneration(expectedGeneration, s);
    const token = await C.finalizeAuthorization({
      descriptor,
      preparedMessage: bytes(p.authorization.preparedMessage),
      inverse: bytes(p.authorization.inverse),
      blindSignature: bytes(issued.blind_signature),
    });
    const encrypted = {
      enc: bytes(p.encrypted.enc),
      ciphertext: bytes(p.encrypted.ciphertext),
    };
    p.submission = toWire({
      review_id: p.reviewId,
      issuer_key_id: descriptor.issuer_key_id,
      prepared_message: token.preparedMessage,
      signature: token.signature,
      enc: encrypted.enc,
      ciphertext: encrypted.ciphertext,
    });
    p.revision++;
    await pendingSave(p, s, expectedGeneration);
  }
  checkGeneration(expectedGeneration, s);
  return p;
}
