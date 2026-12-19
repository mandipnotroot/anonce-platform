// SPDX-License-Identifier: AGPL-3.0-only
// Cross-language test vectors (testdata/*-v1.json). Go-generated files are
// reproduced here with the browser primitives; browser-generated files are
// opened and re-derived. Recorded nonces and ephemeral keys come from the files.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { sha256 } from "@noble/hashes/sha2.js";
import { ed25519, x25519 } from "@noble/curves/ed25519.js";
import { suite } from "../../../web/js/crypto/config.js";
import { CryptoError } from "../../../web/js/crypto/index.js";
import { c, b64, init, testdata } from "../helpers/crypto-fixtures.js";

const load = (name) => JSON.parse(readFileSync(testdata(name), "utf8"));
const hex = (s) => new Uint8Array(Buffer.from(s, "hex"));
const toHex = (b) => Buffer.from(b).toString("hex");
// Every vector uses deployment ID 00 01 .. 1f (own process per test file).
const deployment = Uint8Array.from({ length: 32 }, (_, i) => i);
await c.initCrypto({ ...init, deploymentId: deployment });
const sameDeployment = (v) =>
  assert.equal(v.deployment_id_hex, toHex(deployment));

test("encoding-context-v1: E() framing", () => {
  for (const v of load("encoding-context-v1.json").cases)
    assert.equal(
      toHex(c.encodeContext(v.label, v.fields_hex.map(hex))),
      v.encoded_hex,
      v.name,
    );
});

test("challenge-v1: signChallenge reproduces the Go transcript and signature", async () => {
  const v = load("challenge-v1.json");
  assert.equal(toHex(sha256(hex(v.payload_hex))), v.payload_hash_hex);
  const challenge = {
    challenge_id: b64(hex(v.challenge_id_hex)),
    account_id: b64(hex(v.account_id_hex)),
    action: v.action,
    payload_hash: b64(hex(v.payload_hash_hex)),
    nonce: b64(hex(v.nonce_hex)),
    credential_epoch: v.credential_epoch,
    expires_at: v.expires_at,
  };
  // The fixture deployment and origin match the vector (zero ID, https://anonce.test).
  assert.equal(v.origin, location.origin);
  sameDeployment(v);
  const signature = await c.signChallenge({
    challenge,
    expectedAction: v.action,
    accountId: hex(v.account_id_hex),
    payloadBytes: hex(v.payload_hex),
    seed: hex(v.seed_hex),
  });
  assert.equal(toHex(signature), v.signature_hex);
  assert.equal(toHex(ed25519.getPublicKey(hex(v.seed_hex))), v.public_key_hex);
  assert.ok(
    ed25519.verify(signature, hex(v.transcript_hex), hex(v.public_key_hex), {
      zip215: false,
    }),
  );
});

test("authorization-v1: prefix, prepared message, token/submission/response hashes", async () => {
  const v = load("authorization-v1.json");
  sameDeployment(v);
  const [d, r, dh, k, serial] = [
    "deployment_id_hex",
    "review_id_hex",
    "descriptor_hash_hex",
    "issuer_key_id_hex",
    "serial_hex",
  ].map((key) => hex(v[key]));
  assert.equal(
    toHex(c.encodeContext("authorization", [d, r, dh, k, new Uint8Array(32)])),
    v.authorization_prefix_hex,
  );
  const message = c.encodeContext("authorization", [d, r, dh, k, serial]);
  assert.equal(toHex(message), v.authorization_message_hex);
  assert.equal(
    toHex(new Uint8Array([...hex(v.message_prefix_hex), ...message])),
    v.prepared_message_hex,
  );
  assert.equal(
    toHex(sha256(c.encodeContext("token", [r, k, serial]))),
    v.token_hash_hex,
  );
  const prepared = hex(v.prepared_message_hex),
    sig = hex(v.signature_hex),
    enc = hex(v.enc_hex),
    ct = hex(v.ciphertext_hex);
  assert.equal(
    toHex(
      sha256(c.encodeContext("submission", [r, k, prepared, sig, enc, ct])),
    ),
    v.submission_hash_hex,
  );
  assert.equal(
    toHex(
      await c.responseHash({
        deploymentId: d,
        reviewId: r,
        descriptorHash: dh,
        issuerKeyId: k,
        enc,
        ciphertext: ct,
      }),
    ),
    v.response_hash_hex,
  );
});

test("member-key-binding-v1: binding message and signature", async () => {
  const v = load("member-key-binding-v1.json");
  sameDeployment(v);
  const seed = hex(v.membership_seed_hex);
  const fields = {
    deploymentId: hex(v.deployment_id_hex),
    accountId: hex(v.account_id_hex),
    membershipPublicKey: hex(v.membership_public_key_hex),
    encryptionPublicKey: hex(v.encryption_public_key_hex),
  };
  assert.equal(
    toHex(await c.membershipPublicKey({ seed })),
    v.membership_public_key_hex,
  );
  assert.equal(
    toHex(x25519.getPublicKey(hex(v.encryption_private_key_hex))),
    v.encryption_public_key_hex,
  );
  assert.equal(toHex(c.memberEncryptionKeyBinding(fields)), v.message_hex);
  const signature = await c.signMemberEncryptionKeyBinding({
    membershipSeed: seed,
    ...fields,
  });
  assert.equal(toHex(signature), v.signature_hex);
  assert.equal(
    await c.verifyMemberEncryptionKeyBinding({ ...fields, signature }),
    true,
  );
});

test("trust-fingerprint-v1: anchor message and fingerprint", () => {
  const v = load("trust-fingerprint-v1.json");
  sameDeployment(v);
  assert.equal(toHex(sha256(hex(v.ca_der_hex))), v.ca_sha256_hex);
  const message = c.encodeContext("trust-anchors-v1", [
    hex(v.deployment_id_hex),
    hex(v.ca_sha256_hex),
  ]);
  assert.equal(toHex(message), v.message_hex);
  assert.equal(b64(sha256(message)), v.fingerprint);
});

test("kdf-v1: Argon2id passwords (NFC-normalised) and BIP-39 recovery", async () => {
  const v = load("kdf-v1.json");
  sameDeployment(v);
  const accountId = hex(v.account_id_hex);
  for (const p of v.passwords) {
    const password = new TextDecoder().decode(hex(p.password_utf8_hex));
    const keys = await c.derivePassword({
      password,
      accountId,
      kdf: v.password_kdf,
    });
    assert.equal(toHex(keys.authSeed), p.auth_seed_hex, p.name);
    assert.equal(toHex(keys.wrapKey), p.wrap_key_hex, p.name);
    assert.equal(
      toHex(await c.authenticationPublicKey(keys)),
      p.auth_public_key_hex,
    );
  }
  // Composed and decomposed spellings of the same password agree.
  assert.equal(v.passwords[1].auth_seed_hex, v.passwords[2].auth_seed_hex);
  assert.notEqual(
    toHex(hex(v.passwords[1].password_utf8_hex)),
    toHex(hex(v.passwords[2].password_utf8_hex)),
  );
  const r = v.recovery;
  const keys = await c.deriveRecovery({
    words: r.words,
    accountId,
    recoverySalt: hex(r.recovery_salt_hex),
  });
  assert.equal(toHex(keys.authSeed), r.auth_seed_hex);
  assert.equal(toHex(keys.wrapKey), r.wrap_key_hex);
  assert.equal(
    toHex(await c.authenticationPublicKey(keys)),
    r.auth_public_key_hex,
  );
});

test("vault-v1: recorded wrapper and object open", async () => {
  const v = load("vault-v1.json");
  sameDeployment(v);
  const accountId = hex(v.account_id_hex);
  const w = v.wrapper;
  assert.deepEqual(
    toHex(
      await c.unwrapVaultMaster({
        accountId,
        kind: w.kind,
        metadataHash: hex(w.metadata_hash_hex),
        wrapKey: hex(w.wrap_key_hex),
        wrapper: w.object,
      }),
    ),
    w.master_key_hex,
  );
  const o = v.vault_object;
  const plaintext = await c.openVaultObject({
    accountId,
    masterKey: hex(o.master_key_hex),
    object: o.object,
  });
  assert.equal(new TextDecoder().decode(plaintext), o.plaintext_utf8);
});

test("device-cache-v2: recorded object opens only under its epoch", async () => {
  const v = load("device-cache-v2.json");
  sameDeployment(v);
  const args = {
    key: hex(v.key_hex),
    accountId: hex(v.account_id_hex),
    credentialEpoch: v.credential_epoch,
    object: v.object,
  };
  assert.equal(v.v, 2);
  assert.equal(
    toHex(
      c.encodeContext("device-cache-v2", [
        hex(v.deployment_id_hex),
        args.accountId,
        c.u64be(v.credential_epoch),
      ]),
    ),
    v.aad_hex,
  );
  assert.equal(
    new TextDecoder().decode(await c.openDeviceCache(args)),
    v.plaintext_utf8,
  );
  await assert.rejects(
    c.openDeviceCache({ ...args, credentialEpoch: "4" }),
    CryptoError,
  );
});

test("hpke-contexts-v1: response and content-key info/AAD bytes and fixed-key decrypt", async () => {
  const v = load("hpke-contexts-v1.json");
  sameDeployment(v);
  const d = hex(v.deployment_id_hex),
    reviewId = hex(v.review_id_hex),
    orgId = hex(v.org_id_hex),
    membershipId = hex(v.membership_id_hex);
  const descriptorHash = sha256(c.utf8(v.descriptor_bytes_utf8));
  const priv = hex(v.recipient_private_key_hex);
  assert.equal(toHex(x25519.getPublicKey(priv)), v.recipient_public_key_hex);
  const recipientKey = await suite.kem.deserializePrivateKey(priv);
  const open = async (part) => {
    const recipient = await suite.createRecipientContext({
      recipientKey,
      enc: hex(part.enc_hex),
      info: hex(part.info_hex),
    });
    return new Uint8Array(
      await recipient.open(hex(part.ciphertext_hex), hex(part.aad_hex)),
    );
  };
  assert.equal(
    toHex(c.encodeContext("response-hpke", [d, reviewId, descriptorHash])),
    v.response.info_hex,
  );
  assert.equal(
    toHex(c.encodeContext("response-aad", [d, reviewId, descriptorHash])),
    v.response.aad_hex,
  );
  assert.equal(toHex(await open(v.response)), v.response.plaintext_hex);
  const keyId = sha256(hex(v.recipient_public_key_hex));
  const ctx = (label) =>
    toHex(
      c.encodeContext(label, [
        d,
        orgId,
        reviewId,
        descriptorHash,
        membershipId,
        keyId,
      ]),
    );
  assert.equal(ctx("review-content-key-hpke"), v.content_key.info_hex);
  assert.equal(ctx("review-content-key-aad"), v.content_key.aad_hex);
  assert.equal(toHex(await open(v.content_key)), v.content_key.plaintext_hex);
});
