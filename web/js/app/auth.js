// SPDX-License-Identifier: AGPL-3.0-only
// Sign-in, session restoration, registration and sign-out.
import * as C from "../../dist/crypto.bundle.js";
import { request, setCSRF, jsonBytes, toWire } from "../lib/api.js";
import {
  getDeviceRecord,
  deleteDeviceRecord,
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
import { deviceKey, cacheState } from "./device-cache.js";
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
      if (!key || !object) return null;
      const cached = JSON.parse(
        new TextDecoder().decode(
          await C.openDeviceCache({
            key,
            accountId: bytes(s.account_id),
            object,
          }),
        ),
      );
      if (cached.session.credential_epoch !== s.credential_epoch) return null;
      const restored = {
        ...cached,
        masterKey: bytes(cached.masterKey),
        authSeed: bytes(cached.authSeed),
        membershipSeed: bytes(cached.membershipSeed),
        encryptionPrivateKey: bytes(cached.encryptionPrivateKey),
        session: s,
      };
      await validateMemberKeys(restored, await request("/api/member/vault"));
      if (store.generation !== expectedGeneration) {
        wipeState(restored);
        return null;
      }
      store.state = restored;
      return sessionView(s);
    } finally {
      wipe(key);
    }
  } catch (e) {
    if (store.generation !== expectedGeneration) return null;
    if (isSignedOut(e)) return null;
    throw e;
  }
  return null;
}
export async function login(
  { email, password },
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
    session = { ...session, ...(await request("/api/member/me")) };
    checkGeneration(expectedGeneration);
    unlocked = await vaultOpen(params.account_id, derived, "password");
  } catch (e) {
    wipe(derived.authSeed);
    throw e;
  } finally {
    wipe(derived.wrapKey);
  }
  if (store.generation !== expectedGeneration) {
    wipeState({ ...unlocked, authSeed: derived.authSeed });
    checkGeneration(expectedGeneration);
  }
  // A signed-in state being replaced must not keep its secrets alive.
  if (store.state) wipeState(store.state);
  store.state = {
    ...unlocked,
    accountId: params.account_id,
    authSeed: derived.authSeed,
    email,
    session,
    params,
  };
  await cacheState();
  checkGeneration(expectedGeneration);
  return sessionView(session);
}
export async function register({ email, password }) {
  const expectedGeneration = ++store.generation;
  await initialize();
  const accountId = id(),
    masterKey = random(32),
    membership = await C.generateMembershipKey(),
    encryption = await C.generateMemberEncryptionKeyPair();
  let cr;
  try {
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
    wipe(cr?.p?.wrapKey, cr?.r?.wrapKey, cr?.p?.authSeed, cr?.r?.authSeed);
  }
}
export async function logout() {
  store.generation++;
  clearPendingCreates(store.state);
  store.requestIds.clear();
  const captured = store.state;
  store.state = undefined;
  setSessionCSRF(undefined);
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
          deleteDeviceRecord("key:" + captured.accountId),
          deleteDeviceRecord("cache:" + captured.accountId),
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
