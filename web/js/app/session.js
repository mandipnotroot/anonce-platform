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
  // Set while a served trust anchor differs from the pinned one.
  trustChange: undefined,
  trust: undefined,
  pinState: undefined,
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
// Trust anchors are pinned on first use in this browser: the deployment
// identifier and the CA certificate must stay the same, and the receipt keys may
// only grow (rotation). This detects a changed server identity; it gives no
// protection on first use or against malicious served code.
const PIN_KEY = "anonce.trust.v1";
const pinStorage = () => {
  try {
    return globalThis.localStorage ?? null;
  } catch {
    return null;
  }
};
const sortedUnique = (ids) => [...new Set(ids)].sort();
// Reading the pin never throws: null means "no pin", `invalid` means unreadable.
function readPin() {
  let raw;
  try {
    raw = pinStorage()?.getItem(PIN_KEY);
  } catch {
    return { unavailable: true };
  }
  if (raw === null || raw === undefined) return null;
  try {
    const pin = JSON.parse(raw);
    if (
      pin?.v === 1 &&
      typeof pin.deployment_id === "string" &&
      typeof pin.ca_sha256 === "string" &&
      Array.isArray(pin.receipt_key_ids) &&
      pin.receipt_key_ids.every((x) => typeof x === "string")
    )
      return pin;
  } catch {
    /* Fall through to the invalid marker. */
  }
  return { invalid: true };
}
// Writes the pin in one call and confirms it can be read back. Returns false
// when storage is unavailable, leaving any earlier pin untouched.
function writePin(pin) {
  const text = JSON.stringify(pin);
  try {
    const storage = pinStorage();
    if (!storage) return false;
    storage.setItem(PIN_KEY, text);
    return storage.getItem(PIN_KEY) === text;
  } catch {
    return false;
  }
}
// base64url(SHA-256(E("trust-anchors-v1", deployment_id, SHA-256(CA DER)))).
export async function trustFingerprintOf(deploymentId, caSha256) {
  return C.toBase64url(
    await C.hashBytes(
      C.encodeContext("trust-anchors-v1", [deploymentId, caSha256]),
    ),
  );
}
// Groups of four characters, for reading aloud and comparing.
export const groupFingerprint = (value) =>
  String(value ?? "").replace(/(.{4})(?=.)/g, "$1 ");
async function servedAnchors(loaded) {
  const deploymentId = bytes(loaded.deployment_id),
    caSha256 = await C.hashBytes(bytes(loaded.ca_certificate));
  return {
    deployment_id: C.toBase64url(deploymentId),
    ca_sha256: C.toBase64url(caSha256),
    receipt_key_ids: sortedUnique(
      (loaded.receipt_keys ?? []).map((k) => k.receipt_key_id),
    ),
    fingerprint: await trustFingerprintOf(deploymentId, caSha256),
  };
}
async function pinnedFingerprint(pin) {
  if (!pin || pin.invalid || pin.unavailable) return null;
  try {
    return await trustFingerprintOf(
      bytes(pin.deployment_id),
      bytes(pin.ca_sha256),
    );
  } catch {
    return null;
  }
}
const pinFields = (served) => ({
  deployment_id: served.deployment_id,
  ca_sha256: served.ca_sha256,
  receipt_key_ids: served.receipt_key_ids,
});
// What differs between the pin and the served anchors, for the blocking screen.
function changeReason(pin, served) {
  if (pin.invalid) return "unreadable";
  if (pin.deployment_id !== served.deployment_id) return "deployment";
  if (pin.ca_sha256 !== served.ca_sha256) return "ca";
  return "receipt-key-removed";
}
// Compares the served anchors with the pin before crypto is configured, so
// unpinned anchors are never installed. Writes nothing.
async function compareTrustAnchor(loaded) {
  const served = await servedAnchors(loaded);
  const pin = readPin();
  if (pin && !pin.unavailable) {
    const same =
      !pin.invalid &&
      pin.deployment_id === served.deployment_id &&
      pin.ca_sha256 === served.ca_sha256 &&
      pin.receipt_key_ids.every((id) => served.receipt_key_ids.includes(id));
    if (!same) {
      store.trustChange = {
        pinned: await pinnedFingerprint(pin),
        served: served.fingerprint,
        reason: changeReason(pin, served),
        servedKey: JSON.stringify(pinFields(served)),
      };
      throw new APIError(
        "TRUST_ANCHOR_CHANGED",
        "This server’s identity differs from the one this browser first trusted. Check the fingerprints before continuing.",
      );
    }
  }
  return { served, pin };
}
// Saves the pin only after crypto accepted the configuration, so a rejected
// configuration can never leave anchors in the pin.
function commitTrustAnchor({ served, pin }) {
  if (!pin || pin.unavailable) {
    store.pinState =
      pin?.unavailable || !writePin({ v: 1, ...pinFields(served) })
        ? "unavailable"
        : "first-use";
  } else {
    store.pinState = writePin({
      v: 1,
      ...pinFields(served),
      receipt_key_ids: sortedUnique([
        ...pin.receipt_key_ids,
        ...served.receipt_key_ids,
      ]),
    })
      ? "pinned"
      : "unavailable";
  }
  store.trustChange = undefined;
  store.trust = served.fingerprint;
}
const configureCrypto = (loaded) =>
  C.initCrypto({
    deploymentId: bytes(loaded.deployment_id),
    origin: location.origin,
    caCertificate: bytes(loaded.ca_certificate),
    receiptKeys: loaded.receipt_keys,
    receiptKeyId: bytes(loaded.receipt_key_id),
    limits: loaded.limits,
  });
// The pinned and served fingerprints while the anchor change blocks the app.
export const trustChange = () => store.trustChange;
// Fingerprint of the accepted trust anchors, or undefined before configuration.
export const trustFingerprint = () => store.trust;
// "pinned", "first-use" or "unavailable" (storage cannot hold the pin).
export const trustPinState = () => store.pinState;
const trustChangedAgain = () =>
  new APIError(
    "TRUST_ANCHOR_CHANGED",
    "The server identity changed again. Review the new fingerprint.",
  );
// Replaces the pin after explicit confirmation. The old pin is kept until the
// served identity is fetched, matches what the visitor saw, passes crypto
// validation and is saved in a single write. Any failure leaves the old pin and
// the blocking screen in place.
export async function acceptTrustAnchor(servedFingerprint) {
  const shown = store.trustChange;
  if (!shown || shown.served !== servedFingerprint) throw trustChangedAgain();
  const loaded = await request("/api/public/config", { anonymous: true });
  const served = await servedAnchors(loaded);
  if (
    served.fingerprint !== servedFingerprint ||
    JSON.stringify(pinFields(served)) !== shown.servedKey
  ) {
    store.trustChange = {
      ...shown,
      served: served.fingerprint,
      servedKey: JSON.stringify(pinFields(served)),
    };
    throw trustChangedAgain();
  }
  await configureCrypto(loaded);
  if (!writePin({ v: 1, ...pinFields(served) }))
    throw new APIError(
      "TRUST_ANCHOR_CHANGED",
      "The new server identity could not be saved in this browser. The previous one is still pinned.",
    );
  store.pinState = "pinned";
  store.trustChange = undefined;
  store.trust = served.fingerprint;
  store.config = loaded;
}
// Concurrent callers share one in-flight attempt. The trust anchors are checked
// against the pin before crypto is configured, and `config` is published only
// after both succeed; a failed attempt is cleared so a retry works.
export function initialize() {
  if (store.config) return Promise.resolve(store.config);
  store.initialization ??= (async () => {
    try {
      const loaded = await request("/api/public/config", { anonymous: true });
      const checked = await compareTrustAnchor(loaded);
      await configureCrypto(loaded);
      commitTrustAnchor(checked);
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
