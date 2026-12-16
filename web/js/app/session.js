// SPDX-License-Identifier: AGPL-3.0-only
// Shared session state, generation cancellation and configuration.
import * as C from "../../dist/crypto.bundle.js";
import { request, setCSRF, APIError } from "../lib/api.js";
import { bytes, wipe } from "./util.js";

// One shared object because `state` and `generation` are reassigned across modules.
export const store = {
  state: undefined,
  config: undefined,
  initialization: undefined,
  generation: 0,
  cookieMutations: Promise.resolve(),
  cookieCSRF: undefined,
  localCSRF: undefined,
  // Retry identifiers for mutations whose outcome is unknown, keyed by request.
  requestIds: new Map(),
};
// Unconfirmed review creations keep their content keys until completion or sign-out.
export const pendingCreates = new Map();
export function setSessionCSRF(token) {
  store.localCSRF = token;
  setCSRF(token);
}
export function queueCookieMutation(operation) {
  // Cookie writes cannot be undone by generation checks; serialize even after failure.
  const result = store.cookieMutations.then(operation);
  store.cookieMutations = result.catch(() => {});
  return result;
}
export function getSourceURL() {
  try {
    const url = new URL(store.config?.source_url);
    if (url.protocol === "https:" && !url.username && !url.password)
      return url.href;
  } catch {
    /* Configuration is not loaded or is not a safe source link. */
  }
  return "https://github.com/mandipnotroot/anonce-platform";
}
export const fail = () => {
  throw new APIError(
    "LOGIN_REQUIRED",
    "Sign in again to unlock your encrypted data.",
  );
};
export function active() {
  return store.state || fail();
}
// Concurrent callers share one in-flight attempt. `config` is published only
// after crypto accepts it, and a failed attempt is cleared so a retry works.
export function initialize() {
  if (store.config) return Promise.resolve(store.config);
  store.initialization ??= (async () => {
    try {
      const loaded = await request("/api/public/config", { anonymous: true });
      await C.initCrypto({
        deploymentId: bytes(loaded.deployment_id),
        origin: location.origin,
        caCertificate: bytes(loaded.ca_certificate),
        receiptKeys: loaded.receipt_keys,
        receiptKeyId: bytes(loaded.receipt_key_id),
        limits: loaded.limits,
      });
      store.config = loaded;
      return store.config;
    } finally {
      store.initialization = undefined;
    }
  })();
  return store.initialization;
}
export function checkGeneration(expectedGeneration, owner) {
  // Generation cancels prior session work; identity also rejects a replaced state
  // object within the same generation, even when it belongs to the same account.
  if (
    store.generation !== expectedGeneration ||
    (arguments.length > 1 && store.state !== owner)
  )
    throw new APIError(
      "SESSION_CHANGED",
      "The session changed. Please sign in again.",
    );
}
export function wipeState(captured) {
  for (const key of [
    "masterKey",
    "authSeed",
    "membershipSeed",
    "encryptionPrivateKey",
  ])
    wipe(captured?.[key]);
}
// Pending creations outlive a replaced state (they also sit in pendingCreates for
// retries), so only sign-out and deletion, which discard them, wipe their keys.
export function discardPendingCreates(captured) {
  for (const pending of Object.values(captured?.pendingReviewCreates ?? {}))
    wipe(pending?.contentKey);
}
export function clearPendingCreates(captured) {
  discardPendingCreates(captured);
  for (const pending of pendingCreates.values()) wipe(pending.contentKey);
  pendingCreates.clear();
}
