// SPDX-License-Identifier: AGPL-3.0-only
// Sign-in, session restoration, registration and sign-out.
import * as C from "../../dist/crypto.bundle.js";
import { request, setCSRF, jsonBytes, toWire } from "../lib/api.js";
import {
  getDeviceRecord,
  deleteByPrefix,
  clearDeviceRecords,
} from "../../dist/storage.bundle.js";
import { random, id, bytes, wipe, isSignedOut } from "./util.js";
import {
  store,
  setSessionCSRF,
  queueCookieMutation,
  initialize,
  checkGeneration,
  wipeState,
  clearPendingCreates,
} from "./session.js";
import {
  deviceKey,
  cacheState,
  checkDeviceCache,
  deleteDeviceCache,
  DEVICE_CACHE_LIFETIME_MS,
} from "./device-cache.js";
import { startQueue, stopQueue } from "./receipts.js";
import { signed } from "./member-request.js";
import {
  vaultOpen,
  validateMemberKeys,
  credentials,
  wrapper,
} from "./vault.js";

export function sessionView(s) {
  return { ...s, accountId: s.account_id, email: store.state?.email };
}
export async function sessionStart(
  accountId,
  authSeed,
  method,
  expectedGeneration,
) {
  const session = await queueCookieMutation(async () => {
    checkGeneration(expectedGeneration);
    const session = await signed(
      "/api/member/session",
      method,
      { request_id: id(), account_id: accountId, method },
      {
        [method === "login-password" ? "password_sig" : "recovery_sig"]:
          authSeed,
      },
      "POST",
      expectedGeneration,
    );
    // Even a canceled login may have installed an HttpOnly cookie.
    store.cookieCSRF = session.csrf_token;
    return session;
  });
  checkGeneration(expectedGeneration);
  setSessionCSRF(session.csrf_token);
  return session;
}
export async function getSession() {
  if (store.state) return sessionView(store.state.session);
  const expectedGeneration = ++store.generation;
  try {
    await initialize();
    await store.cookieMutations;
    checkGeneration(expectedGeneration);
    const s = await request("/api/member/me");
    checkGeneration(expectedGeneration);
    store.cookieCSRF = s.csrf_token;
    setSessionCSRF(s.csrf_token);
    const key = await deviceKey(s.account_id);
    try {
      const object = await getDeviceRecord("cache:" + s.account_id);
      if (!key || !object) {
        // A half-present cache is unusable; do not leave it behind.
        if (key || object) await deleteDeviceCache(s.account_id);
        return null;
      }
      let cached;
      try {
        // The credential epoch is part of the AAD: a cache sealed under another
        // epoch (or format version) fails authentication here.
        const plaintext = await C.openDeviceCache({
          key,
          accountId: bytes(s.account_id),
          credentialEpoch: String(s.credential_epoch),
          object,
        });
        try {
          cached = checkDeviceCache(
            JSON.parse(new TextDecoder().decode(plaintext)),
          );
        } finally {
          plaintext.fill(0);
        }
      } catch {
        cached = undefined;
      }
      if (
        !cached ||
        cached.accountId !== s.account_id ||
        cached.credentialEpoch !== String(s.credential_epoch)
      ) {
        await deleteDeviceCache(s.account_id);
        return null;
      }
      const restored = {
        accountId: cached.accountId,
        email: cached.email,
        params: cached.params,
        masterKey: bytes(cached.masterKey),
        membershipSeed: bytes(cached.membershipSeed),
        encryptionPrivateKey: bytes(cached.encryptionPrivateKey),
        pendingReviewCreates: cached.pendingReviewCreates,
        pendingReviewPublishes: cached.pendingReviewPublishes,
        remember: true,
        cacheExpiresAt: cached.expiresAt,
        session: s,
      };
      try {
        await validateMemberKeys(restored, await request("/api/member/vault"));
      } catch (e) {
        wipeState(restored);
        throw e;
      }
      if (store.generation !== expectedGeneration) {
        wipeState(restored);
        return null;
      }
      store.state = restored;
      startQueue();
      return sessionView(s);
    } finally {
      wipe(key);
    }
  } catch (e) {
    if (store.generation !== expectedGeneration) return null;
    if (isSignedOut(e)) {
      // No session is left to restore into: nothing cached may outlive it.
      await clearDeviceRecords().catch(() => {});
      return null;
    }
    throw e;
  }
  return null;
}
export async function login(
  { email, password, remember = false },
  expectedGeneration = ++store.generation,
) {
  checkGeneration(expectedGeneration);
  await initialize();
  checkGeneration(expectedGeneration);
  const params = await request("/api/member/auth/params", {
    method: "POST",
    body: { email },
    anonymous: true,
  });
  const derived = await C.derivePassword({
    password,
    accountId: bytes(params.account_id),
    kdf: params.password_kdf,
  });
  let session, unlocked;
  try {
    session = await sessionStart(
      params.account_id,
      derived.authSeed,
      "login-password",
      expectedGeneration,
    );
    // The seed only proves the password to the server; it is never kept.
    wipe(derived.authSeed);
    session = { ...session, ...(await request("/api/member/me")) };
    checkGeneration(expectedGeneration);
    unlocked = await vaultOpen(params.account_id, derived, "password");
  } finally {
    wipe(derived.authSeed, derived.wrapKey);
  }
  if (store.generation !== expectedGeneration) {
    wipeState(unlocked);
    checkGeneration(expectedGeneration);
  }
  // A signed-in state being replaced must not keep its secrets alive.
  if (store.state) wipeState(store.state);
  store.state = {
    ...unlocked,
    accountId: params.account_id,
    email,
    session,
    params,
    remember: remember === true,
    cacheExpiresAt: Date.now() + DEVICE_CACHE_LIFETIME_MS,
  };
  if (remember === true) await cacheState();
  else
    // An earlier opt-in must not outlive a login that declined it.
    await deleteDeviceCache(params.account_id).catch(() => {});
  checkGeneration(expectedGeneration);
  startQueue();
  return sessionView(session);
}
export async function register({ email, password }) {
  const expectedGeneration = ++store.generation;
  await initialize();
  const accountId = id(),
    masterKey = random(32);
  let membership, encryption, cr;
  try {
    membership = await C.generateMembershipKey();
    encryption = await C.generateMemberEncryptionKeyPair();
    cr = await credentials(accountId, password);
    checkGeneration(expectedGeneration);
    const object = await C.sealVaultObject({
      accountId: bytes(accountId),
      masterKey,
      objectId: random(16),
      revision: "1",
      plaintext: jsonBytes({
        v: 1,
        kind: "membership",
        encryption_private_key: C.toBase64url(encryption.privateKey),
        seed: C.toBase64url(membership.seed),
      }),
    });
    await signed(
      "/api/member/register",
      "register",
      {
        request_id: id(),
        account_id: accountId,
        email,
        password_kdf: cr.passwordKdf,
        password_auth_public_key: await C.authenticationPublicKey({
          authSeed: cr.p.authSeed,
        }),
        recovery_salt: cr.recoverySalt,
        recovery_auth_public_key: await C.authenticationPublicKey({
          authSeed: cr.r.authSeed,
        }),
        membership_public_key: membership.publicKey,
        encryption_public_key: encryption.publicKey,
        encryption_key_signature: await C.signMemberEncryptionKeyBinding({
          deploymentId: bytes(store.config.deployment_id),
          accountId: bytes(accountId),
          membershipPublicKey: membership.publicKey,
          encryptionPublicKey: encryption.publicKey,
          membershipSeed: membership.seed,
        }),
        password_wrap: await wrapper(
          accountId,
          "password",
          cr.p,
          await C.passwordMetadataHash(toWire(cr.passwordKdf)),
          masterKey,
        ),
        recovery_wrap: await wrapper(
          accountId,
          "recovery",
          cr.r,
          await C.recoveryMetadataHash(cr.recoverySalt),
          masterKey,
        ),
        vault_objects: [object],
      },
      {
        password_sig: cr.p.authSeed,
        recovery_sig: cr.r.authSeed,
        membership_sig: membership.seed,
      },
      "POST",
      expectedGeneration,
    );
    checkGeneration(expectedGeneration);
    const session = await login({ email, password }, expectedGeneration);
    checkGeneration(expectedGeneration);
    return { session, recoveryWords: cr.recovery.words.split(" ") };
  } finally {
    // Every secret generated here is wiped on success and on failure alike.
    wipe(
      masterKey,
      membership?.seed,
      encryption?.privateKey,
      cr?.p?.wrapKey,
      cr?.r?.wrapKey,
      cr?.p?.authSeed,
      cr?.r?.authSeed,
    );
  }
}
export async function logout() {
  store.generation++;
  clearPendingCreates(store.state);
  store.requestIds.clear();
  const captured = store.state;
  store.state = undefined;
  setSessionCSRF(undefined);
  stopQueue();
  wipeState(captured);
  await queueCookieMutation(async () => {
    const results = await Promise.allSettled([
      Promise.resolve().then(async () => {
        // request captures CSRF synchronously; do not expose cookie-only CSRF to UI work.
        setCSRF(store.cookieCSRF);
        try {
          return await request("/api/member/session", { method: "DELETE" });
        } catch (e) {
          // The server session is already gone; that is the state sign-out wants.
          if (isSignedOut(e)) return null;
          throw e;
        } finally {
          setCSRF(store.localCSRF);
        }
      }),
      Promise.resolve().then(async () => {
        if (!captured) return;
        const cleanup = await Promise.allSettled([
          deleteDeviceCache(captured.accountId),
          // Sealed local records are keyed by the stringified account bytes.
          deleteByPrefix(`${bytes(captured.accountId)}:`),
        ]);
        const failure = cleanup.find((result) => result.status === "rejected");
        if (failure) throw failure.reason;
      }),
    ]);
    if (results[0].status === "fulfilled") store.cookieCSRF = undefined;
    const failure = results.find((result) => result.status === "rejected");
    if (failure) throw failure.reason;
  });
}
