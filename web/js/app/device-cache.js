// SPDX-License-Identifier: AGPL-3.0-only
// Device-bound encrypted session cache.
import * as C from "../../dist/crypto.bundle.js";
import { jsonBytes, toWire } from "../lib/api.js";
import {
  getDeviceRecord,
  putDeviceRecord,
  deleteDeviceRecord,
} from "../../dist/storage.bundle.js";
import { random, bytes } from "./util.js";
import { store, checkGeneration } from "./session.js";

export async function deviceKey(
  accountId,
  create = false,
  expectedGeneration = store.generation,
) {
  let key = await getDeviceRecord("key:" + accountId);
  if (!key && create) {
    const raw = random(32);
    try {
      key = await crypto.subtle.importKey("raw", raw, "HKDF", false, [
        "deriveBits",
      ]);
    } finally {
      raw.fill(0);
    }
    if (store.generation !== expectedGeneration) return;
    await putDeviceRecord("key:" + accountId, key, () =>
      checkGeneration(expectedGeneration),
    );
  }
  if (!key) return;
  return new Uint8Array(
    await crypto.subtle.deriveBits(
      {
        name: "HKDF",
        hash: "SHA-256",
        salt: bytes(store.config.deployment_id),
        info: C.encodeContext("device-cache-key", [bytes(accountId)]),
      },
      key,
      256,
    ),
  );
}
// Device cache v2 holds only these keys; nothing else (no authSeed, CSRF token or
// session object) may ever reach persistent storage.
export const DEVICE_CACHE_VERSION = 2;
export const DEVICE_CACHE_LIFETIME_MS = 12 * 60 * 60 * 1000;
export const DEVICE_CACHE_KEYS = [
  "v",
  "accountId",
  "email",
  "credentialEpoch",
  "expiresAt",
  "params",
  "masterKey",
  "membershipSeed",
  "encryptionPrivateKey",
  "pendingReviewCreates",
  "pendingReviewPublishes",
];
export const DEVICE_CACHE_PARAM_KEYS = [
  "password_kdf",
  "recovery_salt",
  "account_id",
  "credential_epoch",
];
export function deviceCachePlaintext(s) {
  const params = {};
  for (const k of DEVICE_CACHE_PARAM_KEYS)
    if (s.params?.[k] !== undefined) params[k] = s.params[k];
  return {
    v: DEVICE_CACHE_VERSION,
    accountId: s.accountId,
    email: s.email,
    credentialEpoch: String(s.session.credential_epoch),
    expiresAt: s.cacheExpiresAt,
    params,
    masterKey: s.masterKey,
    membershipSeed: s.membershipSeed,
    encryptionPrivateKey: s.encryptionPrivateKey,
    pendingReviewCreates: s.pendingReviewCreates ?? {},
    pendingReviewPublishes: s.pendingReviewPublishes ?? {},
  };
}
// Validates a decrypted cache: exact allowlist, shape and expiry. Returns the
// parsed object or undefined; callers delete the records on undefined.
export function checkDeviceCache(cached, now = Date.now()) {
  const exact = (o, keys) =>
    o &&
    typeof o === "object" &&
    !Array.isArray(o) &&
    Object.keys(o).every((k) => keys.includes(k));
  if (
    !exact(cached, DEVICE_CACHE_KEYS) ||
    cached.v !== DEVICE_CACHE_VERSION ||
    !DEVICE_CACHE_KEYS.every(
      (k) => k === "pendingReviewPublishes" || Object.hasOwn(cached, k),
    ) ||
    typeof cached.accountId !== "string" ||
    typeof cached.email !== "string" ||
    typeof cached.credentialEpoch !== "string" ||
    !Number.isFinite(cached.expiresAt) ||
    cached.expiresAt <= now ||
    cached.expiresAt > now + DEVICE_CACHE_LIFETIME_MS ||
    !exact(cached.params, DEVICE_CACHE_PARAM_KEYS) ||
    typeof cached.masterKey !== "string" ||
    typeof cached.membershipSeed !== "string" ||
    typeof cached.encryptionPrivateKey !== "string"
  )
    return;
  return cached;
}
export async function deleteDeviceCache(accountId) {
  const results = await Promise.allSettled([
    deleteDeviceRecord("key:" + accountId),
    deleteDeviceRecord("cache:" + accountId),
  ]);
  const failure = results.find((r) => r.status === "rejected");
  if (failure) throw failure.reason;
}
// Persists the allowlisted state when the member opted in; otherwise a no-op.
export async function cacheState(
  captured = store.state,
  expectedGeneration = store.generation,
) {
  checkGeneration(expectedGeneration, captured);
  if (!captured.remember) return;
  const key = await deviceKey(captured.accountId, true, expectedGeneration);
  if (!key) return;
  try {
    const plaintext = jsonBytes(toWire(deviceCachePlaintext(captured)));
    let object;
    try {
      object = await C.sealDeviceCache({
        key,
        accountId: bytes(captured.accountId),
        credentialEpoch: String(captured.session.credential_epoch),
        plaintext,
      });
    } finally {
      plaintext.fill(0);
    }
    if (store.generation === expectedGeneration && store.state === captured)
      await putDeviceRecord("cache:" + captured.accountId, object, () =>
        checkGeneration(expectedGeneration, captured),
      );
  } finally {
    key.fill(0);
  }
  checkGeneration(expectedGeneration, captured);
}
