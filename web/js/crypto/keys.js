// SPDX-License-Identifier: AGPL-3.0-only
// Member key pairs, encryption-key bindings, membership certificates and signing.
import "reflect-metadata";
import { sha256 } from "@noble/hashes/sha2.js";
import { ed25519, x25519 } from "@noble/curves/ed25519.js";
import {
  X509Certificate,
  BasicConstraintsExtension,
  KeyUsagesExtension,
  SubjectAlternativeNameExtension,
} from "@peculiar/x509";
import {
  check,
  decode,
  encodeContext,
  equal,
  exactKeys,
  guard,
  random,
  requireBytes,
  toBase64url,
  u64be,
  utf8,
} from "./encoding.js";
import { deployment, getConfig } from "./config.js";

export async function generateMembershipKey() {
  const seed = random(32);
  return { seed, publicKey: ed25519.getPublicKey(seed) };
}
export async function generateRecipientKey() {
  const privateKey = random(32);
  return { privateKey, publicKey: x25519.getPublicKey(privateKey) };
}
export async function recipientPublicKey({ privateKey }) {
  return guard(() => x25519.getPublicKey(requireBytes(privateKey, 32)));
}
export async function authenticationPublicKey({ authSeed }) {
  return guard(() => ed25519.getPublicKey(requireBytes(authSeed, 32)));
}

export async function generateMemberEncryptionKeyPair() {
  return generateRecipientKey();
}
export async function memberEncryptionPublicKey({ privateKey }) {
  return recipientPublicKey({ privateKey });
}
export async function membershipPublicKey({ seed }) {
  return guard(() => ed25519.getPublicKey(requireBytes(seed, 32)));
}
export async function signMemberEncryptionKeyBinding({
  membershipSeed,
  ...fields
}) {
  return guard(() => {
    check(
      equal(
        ed25519.getPublicKey(requireBytes(membershipSeed, 32)),
        requireBytes(fields.membershipPublicKey, 32),
      ),
      "MEMBERSHIP_MISMATCH",
    );
    return ed25519.sign(memberEncryptionKeyBinding(fields), membershipSeed);
  });
}
export function memberEncryptionKeyBinding({
  deploymentId,
  accountId,
  membershipPublicKey,
  encryptionPublicKey,
}) {
  return encodeContext("member-encryption-key", [
    requireBytes(deploymentId, 32),
    requireBytes(accountId, 16),
    requireBytes(membershipPublicKey, 32),
    requireBytes(encryptionPublicKey, 32),
    u64be(1),
  ]);
}
export async function verifyMemberEncryptionKeyBinding(args) {
  return guard(() => {
    // Reject unusable X25519 inputs, including low-order points.
    x25519.getSharedSecret(
      new Uint8Array(32).fill(1),
      requireBytes(args.encryptionPublicKey, 32),
    );
    check(
      ed25519.verify(
        requireBytes(args.signature, 64),
        memberEncryptionKeyBinding(args),
        requireBytes(args.membershipPublicKey, 32),
        { zip215: false },
      ),
      "INVALID_ENCRYPTION_KEY_BINDING",
    );
    return true;
  });
}

export async function verifyContentRecipient({ orgId, recipient }) {
  return guard(async () => {
    exactKeys(recipient, [
      "membership_id",
      "account_id",
      "certificate",
      "encryption_public_key",
      "encryption_key_signature",
    ]);
    const membershipId = decode(recipient.membership_id, 16);
    const accountId = decode(recipient.account_id, 16);
    const encryptionPublicKey = decode(recipient.encryption_public_key, 32);
    const membershipPublicKey = await verifyMembershipCertificate({
      certificate: decode(recipient.certificate),
      orgId,
      membershipId,
    });
    await verifyMemberEncryptionKeyBinding({
      deploymentId: deployment(),
      accountId,
      membershipPublicKey,
      encryptionPublicKey,
      signature: decode(recipient.encryption_key_signature, 64),
    });
    return {
      membershipId,
      accountId,
      encryptionPublicKey,
      encryptionKeyId: sha256(encryptionPublicKey),
    };
  });
}

export async function signChallenge({
  challenge,
  expectedAction,
  accountId,
  payloadBytes,
  seed,
}) {
  return guard(() => {
    const config = getConfig();
    exactKeys(challenge, [
      "challenge_id",
      "account_id",
      "action",
      "payload_hash",
      "nonce",
      "credential_epoch",
      "expires_at",
    ]);
    check(
      typeof challenge.expires_at === "string" &&
        typeof challenge.credential_epoch === "string",
      "INVALID_INTEGER",
    );
    check(config && location.origin === config.origin, "ORIGIN_MISMATCH");
    check(
      challenge.action === expectedAction && typeof expectedAction === "string",
      "CHALLENGE_ACTION_MISMATCH",
    );
    check(
      equal(decode(challenge.account_id, 16), requireBytes(accountId, 16)),
      "CHALLENGE_ACCOUNT_MISMATCH",
    );
    const hash = sha256(requireBytes(payloadBytes));
    check(
      equal(hash, decode(challenge.payload_hash, 32)),
      "CHALLENGE_PAYLOAD_MISMATCH",
    );
    u64be(challenge.expires_at);
    check(
      BigInt(challenge.expires_at) > BigInt(Math.floor(Date.now() / 1000)),
      "CHALLENGE_EXPIRED",
    );
    const message = encodeContext("challenge", [
      deployment(),
      utf8(config.origin),
      accountId,
      decode(challenge.challenge_id, 16),
      utf8(expectedAction),
      u64be(challenge.credential_epoch),
      hash,
      decode(challenge.nonce, 32),
      u64be(challenge.expires_at),
    ]);
    return ed25519.sign(message, requireBytes(seed, 32));
  });
}
export async function signDescriptor({ descriptorBytes, membershipSeed }) {
  return guard(() =>
    ed25519.sign(
      encodeContext("review-descriptor", [requireBytes(descriptorBytes)]),
      requireBytes(membershipSeed, 32),
    ),
  );
}
export async function verifyMembershipCertificate({
  certificate,
  orgId,
  membershipId,
}) {
  const config = getConfig();
  check(config, "NOT_INITIALIZED");
  const cert = new X509Certificate(requireBytes(certificate));
  check(
    cert.publicKey.algorithm.name === "Ed25519" &&
      cert.signatureAlgorithm.name === "Ed25519",
    "INVALID_CERTIFICATE",
  );
  check(
    cert.issuer === config.ca.subject &&
      cert.getExtension(BasicConstraintsExtension)?.ca === false,
    "INVALID_CERTIFICATE",
  );
  check(
    cert.getExtension(KeyUsagesExtension)?.usages === 1,
    "INVALID_CERTIFICATE",
  );
  const allowedCritical = new Set(["2.5.29.19", "2.5.29.15", "2.5.29.17"]);
  check(
    cert.extensions.every((e) => !e.critical || allowedCritical.has(e.type)),
    "INVALID_CERTIFICATE",
  );
  check(
    new Set(cert.extensions.map((e) => e.type)).size === cert.extensions.length,
    "INVALID_CERTIFICATE",
  );
  check(
    (await config.ca.verify({ signatureOnly: true }, crypto)) &&
      (await cert.verify(
        { publicKey: config.ca.publicKey, signatureOnly: true },
        crypto,
      )),
    "INVALID_CERTIFICATE",
  );
  const san = cert.getExtension(SubjectAlternativeNameExtension)?.names.items;
  const expectedSAN = `urn:anonce:deployment:${toBase64url(deployment())}:org:${toBase64url(requireBytes(orgId, 16))}:member:${toBase64url(requireBytes(membershipId, 16))}`;
  check(
    san?.length === 1 && san[0].type === "url" && san[0].value === expectedSAN,
    "MEMBERSHIP_MISMATCH",
  );
  const pub = await cert.publicKey.export(crypto);
  const raw = new Uint8Array(await crypto.subtle.exportKey("raw", pub));
  return raw;
}
