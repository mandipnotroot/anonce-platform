// SPDX-License-Identifier: AGPL-3.0-only
// RFC 9474 blind-signature authorization requests.
import { sha256 } from "@noble/hashes/sha2.js";
import {
  check,
  decode,
  encodeContext,
  equal,
  guard,
  random,
  requireBytes,
} from "./encoding.js";
import { blindSuite, deployment } from "./config.js";
import { trustedDescriptor } from "./descriptor.js";

export async function prepareAuthorization({ descriptorBytes, descriptor }) {
  return guard(async () => {
    const state = trustedDescriptor(descriptor, descriptorBytes);
    const serial = random(32);
    const token = encodeContext("authorization", [
      deployment(),
      decode(descriptor.review_id, 16),
      sha256(state.bytes),
      decode(descriptor.issuer_key_id, 32),
      serial,
    ]);
    const preparedMessage = blindSuite.prepare(token);
    const { blindedMsg, inv } = await blindSuite.blind(
      state.key,
      preparedMessage,
    );
    requireBytes(blindedMsg, 384);
    requireBytes(inv, 384);
    return {
      serial,
      preparedMessage,
      blindedMessage: blindedMsg,
      inverse: inv,
    };
  });
}
export async function finalizeAuthorization({
  descriptor,
  preparedMessage,
  inverse,
  blindSignature,
}) {
  return guard(async () => {
    const state = trustedDescriptor(descriptor);
    const bytes = requireBytes(preparedMessage);
    const prefix = encodeContext("authorization", [
      deployment(),
      decode(descriptor.review_id, 16),
      sha256(state.bytes),
      decode(descriptor.issuer_key_id, 32),
      new Uint8Array(32),
    ]);
    check(
      bytes.length === 32 + prefix.length &&
        equal(
          bytes.subarray(32, bytes.length - 32),
          prefix.subarray(0, prefix.length - 32),
        ),
      "INVALID_AUTHORIZATION_CONTEXT",
    );
    const signature = await blindSuite.finalize(
      state.key,
      bytes,
      requireBytes(blindSignature, 384),
      requireBytes(inverse, 384),
    );
    check(
      await blindSuite.verify(state.key, signature, bytes),
      "INVALID_AUTHORIZATION_SIGNATURE",
    );
    return { preparedMessage: bytes.slice(), signature };
  });
}

// Verifies an issued authorization token against a trusted descriptor: the
// prepared message must be 32 bytes of RFC 9474 message prefix followed by the
// authorization-v1 framing bound to this deployment, review, descriptor hash and
// issuer key ID (serial is the final 32 bytes), and the signature must verify
// under the descriptor's issuer key. Returns nothing; throws on any failure.
export async function verifyAuthorization({
  descriptor,
  descriptorBytes,
  preparedMessage,
  signature,
}) {
  return guard(async () => {
    const state = trustedDescriptor(descriptor, descriptorBytes);
    requireBytes(preparedMessage);
    requireBytes(signature, 384);
    const prefix = encodeContext("authorization", [
      deployment(),
      decode(descriptor.review_id, 16),
      sha256(state.bytes),
      decode(descriptor.issuer_key_id, 32),
      new Uint8Array(32),
    ]);
    check(
      preparedMessage.length === 32 + prefix.length &&
        equal(
          preparedMessage.subarray(32, preparedMessage.length - 32),
          prefix.subarray(0, prefix.length - 32),
        ),
      "INVALID_AUTHORIZATION_CONTEXT",
    );
    check(
      await blindSuite.verify(state.key, signature, preparedMessage),
      "INVALID_AUTHORIZATION_SIGNATURE",
    );
  });
}
