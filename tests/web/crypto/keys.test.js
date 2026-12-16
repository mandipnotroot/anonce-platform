// SPDX-License-Identifier: AGPL-3.0-only
import test from "node:test";
import assert from "node:assert/strict";
import { CryptoError, fromBase64url } from "../../../web/js/crypto/index.js";
import { sha256 } from "@noble/hashes/sha2.js";
import {
  c,
  bytes,
  b64,
  deploymentId,
  accountId,
  init,
  membership,
  certificate,
  recipient,
} from "../helpers/crypto-fixtures.js";

test("member encryption binding and historical recipient certificate fail closed", async () => {
  const pair = await c.generateMemberEncryptionKeyPair();
  assert.deepEqual(await c.memberEncryptionPublicKey(pair), pair.publicKey);
  assert.deepEqual(
    await c.membershipPublicKey(membership),
    membership.publicKey,
  );
  const fields = {
    deploymentId,
    accountId,
    membershipPublicKey: membership.publicKey,
    encryptionPublicKey: pair.publicKey,
  };
  const signature = await c.signMemberEncryptionKeyBinding({
    ...fields,
    membershipSeed: membership.seed,
  });
  assert.deepEqual(
    c.memberEncryptionKeyBinding(fields),
    c.encodeContext("member-encryption-key", [
      deploymentId,
      accountId,
      membership.publicKey,
      pair.publicKey,
      c.u64be(1),
    ]),
  );
  assert.equal(
    await c.verifyMemberEncryptionKeyBinding({ ...fields, signature }),
    true,
  );
  for (const field of Object.keys(fields)) {
    const changed = fields[field].slice();
    changed[0] ^= 1;
    await assert.rejects(
      c.verifyMemberEncryptionKeyBinding({
        ...fields,
        [field]: changed,
        signature,
      }),
    );
  }
  await assert.rejects(
    c.verifyMemberEncryptionKeyBinding({
      ...fields,
      encryptionPublicKey: bytes(32, 0),
      signature,
    }),
  );
  const recipient = {
    membership_id: b64(accountId),
    account_id: b64(accountId),
    certificate: b64(new Uint8Array(certificate.rawData)),
    encryption_public_key: b64(pair.publicKey),
    encryption_key_signature: b64(signature),
  };
  const verified = await c.verifyContentRecipient({
    orgId: accountId,
    recipient,
  });
  assert.deepEqual(verified.encryptionKeyId, sha256(pair.publicKey));
  for (const field of [
    "membership_id",
    "account_id",
    "encryption_public_key",
    "encryption_key_signature",
  ]) {
    await assert.rejects(
      c.verifyContentRecipient({
        orgId: accountId,
        recipient: {
          ...recipient,
          [field]: b64(bytes(fromBase64url(recipient[field]).length, 9)),
        },
      }),
    );
  }
  await assert.rejects(
    c.verifyContentRecipient({ orgId: bytes(16, 9), recipient }),
  );
  await assert.rejects(
    c.verifyContentRecipient({
      orgId: accountId,
      recipient: {
        ...recipient,
        encryption_public_key: recipient.encryption_public_key + "=",
      },
    }),
  );
});

test("challenge is bound to action account payload epoch expiry and origin", async () => {
  const payloadBytes = c.utf8("{}");
  const challenge = {
    challenge_id: b64(bytes(16, 9)),
    account_id: b64(accountId),
    action: "test",
    payload_hash: b64(sha256(payloadBytes)),
    nonce: b64(bytes(32, 8)),
    credential_epoch: "1",
    expires_at: String(Math.floor(Date.now() / 1000) + 300),
  };
  const args = {
    challenge,
    expectedAction: "test",
    accountId,
    payloadBytes,
    seed: membership.seed,
  };
  assert.equal((await c.signChallenge(args)).length, 64);
  for (const change of [
    { expectedAction: "login" },
    { payloadBytes: c.utf8("[]") },
    { accountId: bytes(16, 9) },
    { challenge: { ...challenge, expires_at: "1" } },
  ])
    await assert.rejects(c.signChallenge({ ...args, ...change }), CryptoError);
  location.origin = "https://wrong.test";
  await assert.rejects(c.signChallenge(args), CryptoError);
  location.origin = init.origin;
});
