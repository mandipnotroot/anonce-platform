// SPDX-License-Identifier: AGPL-3.0-only
// Argon2id/BIP-39 credential derivation and wrapper metadata hashes.
import { argon2id } from "hash-wasm";
import { sha256 } from "@noble/hashes/sha2.js";
import { hkdf } from "@noble/hashes/hkdf.js";
import { entropyToMnemonic, mnemonicToEntropy } from "@scure/bip39";
import { wordlist } from "@scure/bip39/wordlists/english.js";
import {
  check,
  decode,
  encodeContext,
  exactKeys,
  guard,
  random,
  requireBytes,
  u64be,
  utf8,
} from "./encoding.js";
import { deployment } from "./config.js";

export async function generateRecovery() {
  const entropy = random(16);
  return { words: entropyToMnemonic(entropy, wordlist), entropy };
}
export async function passwordMetadataHash(kdf) {
  return guard(() => {
    exactKeys(kdf, [
      "v",
      "salt",
      "memory_kib",
      "iterations",
      "parallelism",
      "length",
    ]);
    check(
      kdf.v === 19 &&
        kdf.memory_kib === 65536 &&
        kdf.iterations === 3 &&
        kdf.parallelism === 1 &&
        kdf.length === 32,
      "INVALID_KDF",
    );
    return sha256(
      encodeContext("password-params", [
        decode(kdf.salt, 16),
        u64be(kdf.v),
        u64be(kdf.memory_kib),
        u64be(kdf.iterations),
        u64be(kdf.parallelism),
        u64be(kdf.length),
      ]),
    );
  });
}
export async function recoveryMetadataHash(recoverySalt) {
  return guard(() =>
    sha256(encodeContext("recovery-params", [requireBytes(recoverySalt, 32)])),
  );
}
export async function derivePassword({ password, accountId, kdf }) {
  return guard(async () => {
    requireBytes(accountId, 16);
    exactKeys(kdf, [
      "v",
      "salt",
      "memory_kib",
      "iterations",
      "parallelism",
      "length",
    ]);
    check(
      kdf.v === 19 &&
        kdf.memory_kib === 65536 &&
        kdf.iterations === 3 &&
        kdf.parallelism === 1 &&
        kdf.length === 32,
      "INVALID_KDF",
    );
    const salt = decode(kdf.salt, 16);
    // Passwords are NFC-normalised before UTF-8 so equivalent compositions
    // typed on different platforms derive the same keys. Raw bytes are used as is.
    const input =
      typeof password === "string"
        ? utf8(password.normalize("NFC"))
        : requireBytes(password);
    const output = await argon2id({
      password: input,
      salt,
      parallelism: 1,
      iterations: 3,
      memorySize: 65536,
      hashLength: 32,
      outputType: "binary",
    });
    try {
      const scope = sha256(
        encodeContext("password-kdf", [deployment(), accountId]),
      );
      return {
        authSeed: hkdf(
          sha256,
          output,
          scope,
          encodeContext("password-auth"),
          32,
        ),
        wrapKey: hkdf(
          sha256,
          output,
          scope,
          encodeContext("password-wrap"),
          32,
        ),
      };
    } finally {
      output.fill(0);
    }
  });
}
export async function deriveRecovery({ words, accountId, recoverySalt }) {
  return guard(async () => {
    check(
      typeof words === "string" &&
        words.split(" ").length === 12 &&
        words === words.trim() &&
        !/\s{2}|[^a-z ]/.test(words),
      "INVALID_RECOVERY",
    );
    const entropy = mnemonicToEntropy(words, wordlist);
    requireBytes(entropy, 16);
    requireBytes(accountId, 16);
    requireBytes(recoverySalt, 32);
    try {
      const scope = sha256(
        encodeContext("recovery-kdf", [deployment(), accountId, recoverySalt]),
      );
      return {
        authSeed: hkdf(
          sha256,
          entropy,
          scope,
          encodeContext("recovery-auth"),
          32,
        ),
        wrapKey: hkdf(
          sha256,
          entropy,
          scope,
          encodeContext("recovery-wrap"),
          32,
        ),
      };
    } finally {
      entropy.fill(0);
    }
  });
}
