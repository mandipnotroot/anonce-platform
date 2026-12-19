// SPDX-License-Identifier: AGPL-3.0-only
// Writes the browser-generated test vectors in testdata/ (kdf-v1, vault-v1,
// device-cache-v2, hpke-contexts-v1). Inputs are fixed and recorded; random
// nonces and HPKE ephemeral keys are generated once and recorded in the files.
// Committed vectors are the reference: re-running replaces recorded nonces, so
// only regenerate when a format changes. Usage: node scripts/generate-vectors.mjs
import { writeFileSync } from "node:fs";
import { sha256 } from "@noble/hashes/sha2.js";
import { entropyToMnemonic } from "@scure/bip39";
import { wordlist } from "@scure/bip39/wordlists/english.js";
import { suite } from "../web/js/crypto/config.js";
import { c, init } from "../tests/web/helpers/crypto-fixtures.js";

const hex = (b) => Buffer.from(b).toString("hex");
const seq = (n, start = 0) =>
  Uint8Array.from({ length: n }, (_, i) => (start + i) & 255);
const write = (name, value) =>
  writeFileSync(
    new URL(`../testdata/${name}`, import.meta.url),
    JSON.stringify(value, null, 2) + "\n",
  );
// All vectors use deployment ID 00 01 .. 1f, matching internal/protocol vectors.
const deployment = seq(32, 0);
await c.initCrypto({ ...init, deploymentId: deployment });
const accountId = seq(16, 0x40);

// KDF: Argon2id password (incl. non-NFC input) and BIP-39 recovery.
const kdf = {
  v: 19,
  salt: c.toBase64url(seq(16, 0x10)),
  memory_kib: 65536,
  iterations: 3,
  parallelism: 1,
  length: 32,
};
const passwords = [
  { name: "ascii", password: "correct horse battery" },
  { name: "composed (NFC)", password: "café paßword Å" },
  { name: "decomposed (NFD) of the composed case", password: "café paßword Å" },
];
const passwordVectors = [];
for (const p of passwords) {
  const keys = await c.derivePassword({ password: p.password, accountId, kdf });
  passwordVectors.push({
    name: p.name,
    password_utf8_hex: hex(c.utf8(p.password)),
    auth_seed_hex: hex(keys.authSeed),
    wrap_key_hex: hex(keys.wrapKey),
    auth_public_key_hex: hex(await c.authenticationPublicKey(keys)),
  });
}
const entropy = seq(16, 0);
const recoverySalt = seq(32, 0x90);
const words = entropyToMnemonic(entropy, wordlist);
const recovery = await c.deriveRecovery({ words, accountId, recoverySalt });
write("kdf-v1.json", {
  v: 1,
  deployment_id_hex: hex(deployment),
  account_id_hex: hex(accountId),
  password_kdf: kdf,
  normalization: "NFC before UTF-8",
  passwords: passwordVectors,
  recovery: {
    entropy_hex: hex(entropy),
    words,
    recovery_salt_hex: hex(recoverySalt),
    auth_seed_hex: hex(recovery.authSeed),
    wrap_key_hex: hex(recovery.wrapKey),
    auth_public_key_hex: hex(await c.authenticationPublicKey(recovery)),
  },
});

// Vault wrapper and object.
const wrap = {
  kind: "password",
  wrapperId: seq(16, 0x20),
  metadataHash: seq(32, 0x30),
  wrapKey: seq(32, 0x50),
  masterKey: seq(32, 0x70),
};
const wrapper = await c.wrapVaultMaster({ accountId, ...wrap });
const objectArgs = {
  masterKey: wrap.masterKey,
  objectId: seq(16, 0x80),
  revision: "7",
  plaintext: c.utf8('{"vault":"object"}'),
};
const object = await c.sealVaultObject({ accountId, ...objectArgs });
write("vault-v1.json", {
  v: 1,
  deployment_id_hex: hex(deployment),
  account_id_hex: hex(accountId),
  wrapper: {
    kind: wrap.kind,
    metadata_hash_hex: hex(wrap.metadataHash),
    wrap_key_hex: hex(wrap.wrapKey),
    master_key_hex: hex(wrap.masterKey),
    object: wrapper,
  },
  vault_object: {
    master_key_hex: hex(objectArgs.masterKey),
    plaintext_utf8: '{"vault":"object"}',
    object,
  },
});

// Device cache v2.
const cache = {
  key: seq(32, 0xa0),
  credentialEpoch: "3",
  plaintext: c.utf8('{"v":2,"example":"device cache"}'),
};
write("device-cache-v2.json", {
  v: 2,
  deployment_id_hex: hex(deployment),
  account_id_hex: hex(accountId),
  key_hex: hex(cache.key),
  credential_epoch: cache.credentialEpoch,
  plaintext_utf8: '{"v":2,"example":"device cache"}',
  aad_hex: hex(
    c.encodeContext("device-cache-v2", [
      deployment,
      accountId,
      c.u64be(cache.credentialEpoch),
    ]),
  ),
  object: await c.sealDeviceCache({ accountId, ...cache }),
});

// HPKE contexts: response and review-content-key envelopes with fixed keys.
const reviewId = seq(16, 0x10),
  orgId = seq(16, 0x20),
  membershipId = seq(16, 0x30);
const descriptorBytes = c.utf8('{"v":3,"example":"descriptor bytes"}');
const descriptorHash = sha256(descriptorBytes);
const recipientPrivate = seq(32, 0xc0);
const recipientPublic = await c.recipientPublicKey({
  privateKey: recipientPrivate,
});
const publicKey = await suite.kem.deserializePublicKey(recipientPublic);
const seal = async (info, aad, plaintext) => {
  const sender = await suite.createSenderContext({
    recipientPublicKey: publicKey,
    info,
  });
  return {
    enc_hex: hex(new Uint8Array(sender.enc)),
    ciphertext_hex: hex(new Uint8Array(await sender.seal(plaintext, aad))),
  };
};
const responseInfo = c.encodeContext("response-hpke", [
  deployment,
  reviewId,
  descriptorHash,
]);
const responseAAD = c.encodeContext("response-aad", [
  deployment,
  reviewId,
  descriptorHash,
]);
const responsePlaintext = c.utf8('{"v":1,"example":"response"}   ');
const encryptionKeyId = sha256(recipientPublic);
const keyContext = (label) =>
  c.encodeContext(label, [
    deployment,
    orgId,
    reviewId,
    descriptorHash,
    membershipId,
    encryptionKeyId,
  ]);
const contentKey = seq(32, 0xe0);
write("hpke-contexts-v1.json", {
  v: 1,
  suite: "DHKEM(X25519,HKDF-SHA256)/HKDF-SHA256/ChaCha20Poly1305",
  deployment_id_hex: hex(deployment),
  review_id_hex: hex(reviewId),
  org_id_hex: hex(orgId),
  membership_id_hex: hex(membershipId),
  descriptor_bytes_utf8: '{"v":3,"example":"descriptor bytes"}',
  recipient_private_key_hex: hex(recipientPrivate),
  recipient_public_key_hex: hex(recipientPublic),
  response: {
    info_hex: hex(responseInfo),
    aad_hex: hex(responseAAD),
    plaintext_hex: hex(responsePlaintext),
    ...(await seal(responseInfo, responseAAD, responsePlaintext)),
  },
  content_key: {
    info_hex: hex(keyContext("review-content-key-hpke")),
    aad_hex: hex(keyContext("review-content-key-aad")),
    plaintext_hex: hex(contentKey),
    ...(await seal(
      keyContext("review-content-key-hpke"),
      keyContext("review-content-key-aad"),
      contentKey,
    )),
  },
});
