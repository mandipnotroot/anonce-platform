// SPDX-License-Identifier: AGPL-3.0-only
// HPKE envelopes carrying a review content key to one member.
import { sha256 } from "@noble/hashes/sha2.js";
import { x25519 } from "@noble/curves/ed25519.js";
import {
  check,
  decode,
  encodeContext,
  equal,
  exactKeys,
  guard,
  requireBytes,
  toBase64url,
} from "./encoding.js";
import { deployment, suite } from "./config.js";
import { openDescriptorContent, trustedDescriptor } from "./descriptor.js";

function contentKeyContext(
  label,
  { descriptorBytes, orgId, reviewId, membershipId, encryptionKeyId },
) {
  return encodeContext(label, [
    deployment(),
    requireBytes(orgId, 16),
    requireBytes(reviewId, 16),
    sha256(requireBytes(descriptorBytes)),
    requireBytes(membershipId, 16),
    requireBytes(encryptionKeyId, 32),
  ]);
}
export async function sealReviewContentKey(args) {
  return guard(async () => {
    const encryptionPublicKey = requireBytes(args.encryptionPublicKey, 32);
    const encryptionKeyId = sha256(encryptionPublicKey);
    const context = { ...args, encryptionKeyId };
    const sender = await suite.createSenderContext({
      recipientPublicKey:
        await suite.kem.deserializePublicKey(encryptionPublicKey),
      info: contentKeyContext("review-content-key-hpke", context),
    });
    const ciphertext = new Uint8Array(
      await sender.seal(
        requireBytes(args.contentKey, 32),
        contentKeyContext("review-content-key-aad", context),
      ),
    );
    return {
      v: 1,
      membership_id: toBase64url(args.membershipId),
      encryption_key_id: toBase64url(encryptionKeyId),
      enc: toBase64url(requireBytes(new Uint8Array(sender.enc), 32)),
      ciphertext: toBase64url(requireBytes(ciphertext, 48)),
    };
  });
}
export async function openReviewContentKey({
  descriptor,
  descriptorBytes,
  membershipId,
  encryptionPrivateKey,
  envelope,
}) {
  return guard(async () => {
    const state = trustedDescriptor(descriptor, descriptorBytes);
    exactKeys(envelope, [
      "v",
      "membership_id",
      "encryption_key_id",
      "enc",
      "ciphertext",
    ]);
    check(envelope.v === 1, "INVALID_VERSION");
    check(
      equal(decode(envelope.membership_id, 16), requireBytes(membershipId, 16)),
      "MEMBERSHIP_MISMATCH",
    );
    const encryptionKeyId = sha256(
      x25519.getPublicKey(requireBytes(encryptionPrivateKey, 32)),
    );
    check(
      equal(decode(envelope.encryption_key_id, 32), encryptionKeyId),
      "RECIPIENT_KEY_MISMATCH",
    );
    const context = {
      descriptorBytes: state.bytes,
      orgId: decode(descriptor.org_id, 16),
      reviewId: decode(descriptor.review_id, 16),
      membershipId,
      encryptionKeyId,
    };
    const recipient = await suite.createRecipientContext({
      recipientKey: await suite.kem.deserializePrivateKey(encryptionPrivateKey),
      enc: decode(envelope.enc, 32),
      info: contentKeyContext("review-content-key-hpke", context),
    });
    const key = requireBytes(
      new Uint8Array(
        await recipient.open(
          decode(envelope.ciphertext, 48),
          contentKeyContext("review-content-key-aad", context),
        ),
      ),
      32,
    );
    try {
      await openDescriptorContent({ descriptor, contentKey: key });
      return key;
    } catch (error) {
      key.fill(0);
      throw error;
    }
  });
}
