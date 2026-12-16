// SPDX-License-Identifier: AGPL-3.0-only
// Vault unlocking, review keys and credential wrapper material.
import * as C from "../../dist/crypto.bundle.js";
import { request, toWire, APIError } from "../lib/api.js";
import { strictJSON } from "../lib/strict-json.js";
import { random, bytes, canonical, keyUnavailable, wipe } from "./util.js";
import { store, active, checkGeneration } from "./session.js";

export async function vaultOpen(accountId, derived, kind) {
  const vault = await request("/api/member/vault");
  const metadataHash =
    kind === "password"
      ? await C.passwordMetadataHash(vault.password_kdf)
      : await C.recoveryMetadataHash(bytes(vault.recovery_salt));
  const masterKey = await C.unwrapVaultMaster({
    accountId: bytes(accountId),
    kind,
    metadataHash,
    wrapKey: derived.wrapKey,
    wrapper: vault[kind + "_wrap"],
  });
  let membershipSeed, encryptionPrivateKey;
  for (const object of vault.objects || []) {
    const raw = await C.openVaultObject({
      accountId: bytes(accountId),
      masterKey,
      object,
    });
    const value = JSON.parse(new TextDecoder().decode(raw));
    if (value.kind === "membership") {
      if (
        membershipSeed ||
        value.v !== 1 ||
        Object.keys(value).sort().join(",") !==
          "encryption_private_key,kind,seed,v" ||
        !canonical(value.seed, 32) ||
        !canonical(value.encryption_private_key, 32)
      )
        throw keyUnavailable();
      membershipSeed = bytes(value.seed);
      encryptionPrivateKey = bytes(value.encryption_private_key);
    }
  }
  if (!membershipSeed)
    throw new APIError(
      "VAULT_INVALID",
      "The encrypted membership key is unavailable.",
    );
  await validateMemberKeys(
    { accountId, membershipSeed, encryptionPrivateKey },
    vault,
  );
  return { masterKey, membershipSeed, encryptionPrivateKey, vault };
}
export async function validateMemberKeys(s, vault) {
  const membershipPublicKey = await C.membershipPublicKey({
    seed: s.membershipSeed,
  });
  const encryptionPublicKey = await C.memberEncryptionPublicKey({
    privateKey: s.encryptionPrivateKey,
  });
  if (C.toBase64url(encryptionPublicKey) !== vault.encryption_public_key)
    throw keyUnavailable();
  await C.verifyMemberEncryptionKeyBinding({
    deploymentId: bytes(store.config.deployment_id),
    accountId: bytes(s.accountId),
    membershipPublicKey,
    encryptionPublicKey,
    signature: bytes(vault.encryption_key_signature),
  });
}
export function kdf() {
  return {
    v: 19,
    salt: random(16),
    memory_kib: 65536,
    iterations: 3,
    parallelism: 1,
    length: 32,
  };
}
export async function credentials(accountId, password) {
  const passwordKdf = kdf(),
    recoverySalt = random(32),
    recovery = await C.generateRecovery();
  const p = await C.derivePassword({
    password,
    accountId: bytes(accountId),
    kdf: toWire(passwordKdf),
  });
  const r = await C.deriveRecovery({
    words: recovery.words,
    accountId: bytes(accountId),
    recoverySalt,
  });
  // Only the words are shown to the member; the raw entropy is not needed again.
  wipe(recovery.entropy);
  return { passwordKdf, recoverySalt, recovery, p, r };
}
export async function wrapper(
  accountId,
  kind,
  material,
  metadataHash,
  masterKey,
) {
  return C.wrapVaultMaster({
    accountId: bytes(accountId),
    kind,
    wrapperId: random(16),
    metadataHash,
    wrapKey: material.wrapKey,
    masterKey,
  });
}
export async function reviewKeys(
  reviewId,
  getVault = () => request("/api/member/vault"),
) {
  const s = active(),
    expectedGeneration = store.generation,
    vault = await getVault();
  checkGeneration(expectedGeneration, s);
  const object = (vault.objects || []).find((o) => o.id === reviewId);
  if (!object || String(object.revision) !== "1") throw keyUnavailable();
  try {
    const value = strictJSON(
      new TextDecoder("utf-8", { fatal: true }).decode(
        await C.openVaultObject({
          accountId: bytes(s.accountId),
          masterKey: s.masterKey,
          object,
        }),
      ),
    );
    const fields = [
      "v",
      "kind",
      "review_id",
      "content_key",
      "recipient_private_key",
    ];
    if (
      !value ||
      Object.keys(value).length !== fields.length ||
      !fields.every((k) => Object.hasOwn(value, k)) ||
      value.v !== 1 ||
      value.kind !== "review-keys" ||
      value.review_id !== reviewId ||
      !canonical(reviewId, 16) ||
      !canonical(value.content_key, 32) ||
      !canonical(value.recipient_private_key, 32)
    )
      throw keyUnavailable();
    checkGeneration(expectedGeneration, s);
    return {
      contentKey: bytes(value.content_key),
      privateKey: bytes(value.recipient_private_key),
    };
  } catch {
    checkGeneration(expectedGeneration, s);
    throw keyUnavailable();
  }
}
