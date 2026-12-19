// SPDX-License-Identifier: AGPL-3.0-only
// Vault wrappers, vault objects and device-cache sealing.
import { sha256 } from "@noble/hashes/sha2.js";
import { hkdf } from "@noble/hashes/hkdf.js";
import { chacha20poly1305 } from "@noble/ciphers/chacha.js";
import {
  check,
  decode,
  encodeContext,
  exactKeys,
  guard,
  random,
  requireBytes,
  toBase64url,
  u64be,
  utf8,
} from "./encoding.js";
import { deployment } from "./config.js";

function wrapAAD(accountId, kind, wrapperId, metadataHash) {
  check(kind === "password" || kind === "recovery", "INVALID_WRAPPER_KIND");
  return encodeContext("vault-wrap", [
    deployment(),
    requireBytes(accountId, 16),
    utf8(kind),
    requireBytes(wrapperId, 16),
    requireBytes(metadataHash, 32),
  ]);
}
export async function wrapVaultMaster({
  accountId,
  kind,
  wrapperId,
  metadataHash,
  wrapKey,
  masterKey,
}) {
  return guard(() => {
    const nonce = random(12);
    const aad = wrapAAD(accountId, kind, wrapperId, metadataHash);
    const ciphertext = chacha20poly1305(
      requireBytes(wrapKey, 32),
      nonce,
      aad,
    ).encrypt(requireBytes(masterKey, 32));
    return {
      v: 1,
      id: toBase64url(wrapperId),
      nonce: toBase64url(nonce),
      ciphertext: toBase64url(ciphertext),
    };
  });
}
export async function unwrapVaultMaster({
  accountId,
  kind,
  metadataHash,
  wrapKey,
  wrapper,
}) {
  return guard(() => {
    exactKeys(wrapper, ["v", "id", "nonce", "ciphertext"]);
    check(wrapper.v === 1, "INVALID_VERSION");
    const aad = wrapAAD(accountId, kind, decode(wrapper.id, 16), metadataHash);
    return requireBytes(
      chacha20poly1305(
        requireBytes(wrapKey, 32),
        decode(wrapper.nonce, 12),
        aad,
      ).decrypt(decode(wrapper.ciphertext, 48)),
      32,
    );
  });
}
function objectKey(masterKey, accountId, objectId) {
  const scope = sha256(
    encodeContext("vault-kdf", [
      deployment(),
      requireBytes(accountId, 16),
      requireBytes(objectId, 16),
    ]),
  );
  return hkdf(
    sha256,
    requireBytes(masterKey, 32),
    scope,
    encodeContext("vault-object"),
    32,
  );
}
export async function sealVaultObject({
  accountId,
  masterKey,
  objectId,
  revision,
  plaintext,
}) {
  return guard(() => {
    check(typeof revision === "string", "INVALID_INTEGER");
    const key = objectKey(masterKey, accountId, objectId);
    try {
      const nonce = random(12);
      const aad = encodeContext("vault-object", [
        deployment(),
        accountId,
        objectId,
        u64be(revision),
      ]);
      const ciphertext = chacha20poly1305(key, nonce, aad).encrypt(
        requireBytes(plaintext),
      );
      return {
        v: 1,
        id: toBase64url(objectId),
        revision,
        nonce: toBase64url(nonce),
        ciphertext: toBase64url(ciphertext),
      };
    } finally {
      key.fill(0);
    }
  });
}
export async function openVaultObject({ accountId, masterKey, object }) {
  return guard(() => {
    exactKeys(object, ["v", "id", "revision", "nonce", "ciphertext"]);
    check(
      object.v === 1 && typeof object.revision === "string",
      "INVALID_VERSION",
    );
    const id = decode(object.id, 16);
    const key = objectKey(masterKey, accountId, id);
    try {
      return chacha20poly1305(
        key,
        decode(object.nonce, 12),
        encodeContext("vault-object", [
          deployment(),
          accountId,
          id,
          u64be(object.revision),
        ]),
      ).decrypt(decode(object.ciphertext));
    } finally {
      key.fill(0);
    }
  });
}

// Device cache v2. The AAD binds the format version, deployment, account and
// credential epoch, so a cache from another epoch or format never opens.
function deviceCacheAAD(accountId, credentialEpoch) {
  return encodeContext("device-cache-v2", [
    deployment(),
    requireBytes(accountId, 16),
    u64be(credentialEpoch),
  ]);
}
export async function sealDeviceCache({
  key,
  accountId,
  credentialEpoch,
  plaintext,
}) {
  return guard(() => {
    const nonce = random(12);
    const aad = deviceCacheAAD(accountId, credentialEpoch);
    const ciphertext = chacha20poly1305(
      requireBytes(key, 32),
      nonce,
      aad,
    ).encrypt(requireBytes(plaintext));
    return {
      v: 2,
      nonce: toBase64url(nonce),
      ciphertext: toBase64url(ciphertext),
    };
  });
}
export async function openDeviceCache({
  key,
  accountId,
  credentialEpoch,
  object,
}) {
  return guard(() => {
    exactKeys(object, ["v", "nonce", "ciphertext"]);
    check(object.v === 2, "INVALID_VERSION");
    return chacha20poly1305(
      requireBytes(key, 32),
      decode(object.nonce, 12),
      deviceCacheAAD(accountId, credentialEpoch),
    ).decrypt(decode(object.ciphertext));
  });
}
