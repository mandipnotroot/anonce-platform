// SPDX-License-Identifier: AGPL-3.0-only
// Password change, recovery rotation and account recovery.
import * as C from "../../dist/crypto.bundle.js";
import { APIError, request, toWire } from "../lib/api.js";
import { random, id, bytes, wipe } from "./util.js";
import {
  store,
  setSessionCSRF,
  active,
  initialize,
  checkGeneration,
  wipeState,
} from "./session.js";
import { signed } from "./member-request.js";
import { vaultOpen, kdf, credentials, wrapper } from "./vault.js";
import { sessionStart, login } from "./auth.js";

export async function credentialChange({
  currentPassword,
  newPassword,
  recoveryOnly = false,
}) {
  const s = active(),
    accountId = s.accountId,
    expectedGeneration = store.generation;
  const old = await C.derivePassword({
    password: currentPassword,
    accountId: bytes(accountId),
    kdf: s.params.password_kdf,
  });
  let recovery, fresh;
  try {
    const payload = {
      request_id: id(),
      expected_epoch: s.session.credential_epoch,
    };
    let proofs = { password_sig: old.authSeed };
    if (recoveryOnly) {
      recovery = await C.generateRecovery();
      const recoverySalt = random(32),
        r = await C.deriveRecovery({
          words: recovery.words,
          accountId: bytes(accountId),
          recoverySalt,
        });
      fresh = r;
      wipe(recovery.entropy);
      Object.assign(payload, {
        recovery_salt: recoverySalt,
        recovery_auth_public_key: await C.authenticationPublicKey({
          authSeed: r.authSeed,
        }),
        recovery_wrap: await wrapper(
          accountId,
          "recovery",
          r,
          await C.recoveryMetadataHash(recoverySalt),
          s.masterKey,
        ),
      });
      proofs.new_recovery_sig = r.authSeed;
    } else {
      const passwordKdf = kdf(),
        p = await C.derivePassword({
          password: newPassword,
          accountId: bytes(accountId),
          kdf: toWire(passwordKdf),
        });
      fresh = p;
      Object.assign(payload, {
        password_kdf: passwordKdf,
        password_auth_public_key: await C.authenticationPublicKey({
          authSeed: p.authSeed,
        }),
        password_wrap: await wrapper(
          accountId,
          "password",
          p,
          await C.passwordMetadataHash(toWire(passwordKdf)),
          s.masterKey,
        ),
      });
      proofs.new_password_sig = p.authSeed;
    }
    checkGeneration(expectedGeneration, s);
    await signed(
      "/api/member/credentials/" + (recoveryOnly ? "recovery" : "password"),
      recoveryOnly ? "recovery-rotate" : "password-change",
      payload,
      proofs,
      "POST",
      expectedGeneration,
    );
  } finally {
    wipe(old.authSeed, old.wrapKey, fresh?.authSeed, fresh?.wrapKey);
  }
  checkGeneration(expectedGeneration, s);
  const session = await loginAfterCredentialChange(
    {
      email: s.email,
      password: newPassword || currentPassword,
      remember: s.remember === true,
    },
    expectedGeneration,
  );
  if (!session)
    return recoveryOnly
      ? {
          session: null,
          recoveryWords: recovery.words.split(" "),
          reauthenticationRequired: true,
        }
      : { reauthenticationRequired: true };
  return recoveryOnly
    ? { session, recoveryWords: recovery.words.split(" ") }
    : session;
}
export const changePassword = (options) => credentialChange(options);
export const rotateRecovery = (options) =>
  credentialChange({ ...options, recoveryOnly: true });
export async function loginAfterCredentialChange(options, expectedGeneration) {
  checkGeneration(expectedGeneration);
  wipeState(store.state);
  store.state = undefined;
  setSessionCSRF(undefined);
  const loginGeneration = store.generation + 1;
  try {
    const session = await login(options);
    checkGeneration(loginGeneration);
    return session;
  } catch {
    checkGeneration(loginGeneration);
    // Login may set state before device-cache persistence fails.
    if (store.generation === loginGeneration) {
      wipeState(store.state);
      store.state = undefined;
      setSessionCSRF(undefined);
    }
    return null;
  }
}
// Unknown email and wrong phrase both end in the same sign-in failure, so the
// text must be the same too and say nothing about whether an account exists.
async function recoverWithPhrase({ email, words, newPassword }) {
  const expectedGeneration = ++store.generation;
  await initialize();
  checkGeneration(expectedGeneration);
  const params = await request("/api/member/auth/params", {
      method: "POST",
      body: { email },
      anonymous: true,
    }),
    accountId = params.account_id;
  const old = await C.deriveRecovery({
    words,
    accountId: bytes(accountId),
    recoverySalt: bytes(params.recovery_salt),
  });
  // The recovered keys stay local: no signed-in state exists until the reset
  // commits and the follow-up login succeeds. Every exit wipes them.
  let recovered, cr;
  try {
    const session = await sessionStart(
      accountId,
      old.authSeed,
      "login-recovery",
      expectedGeneration,
    );
    try {
      recovered = {
        ...(await vaultOpen(accountId, old, "recovery")),
        accountId,
        session,
        email,
        params,
      };
    } finally {
      wipe(old.wrapKey);
    }
    checkGeneration(expectedGeneration);
    const { masterKey } = recovered;
    cr = await credentials(accountId, newPassword);
    checkGeneration(expectedGeneration);
    await signed(
      "/api/member/credentials/reset",
      "credential-reset",
      {
        request_id: id(),
        expected_epoch: session.credential_epoch,
        password_kdf: cr.passwordKdf,
        password_auth_public_key: await C.authenticationPublicKey({
          authSeed: cr.p.authSeed,
        }),
        password_wrap: await wrapper(
          accountId,
          "password",
          cr.p,
          await C.passwordMetadataHash(toWire(cr.passwordKdf)),
          masterKey,
        ),
        recovery_salt: cr.recoverySalt,
        recovery_auth_public_key: await C.authenticationPublicKey({
          authSeed: cr.r.authSeed,
        }),
        recovery_wrap: await wrapper(
          accountId,
          "recovery",
          cr.r,
          await C.recoveryMetadataHash(cr.recoverySalt),
          masterKey,
        ),
        vault_writes: [],
      },
      {
        recovery_sig: old.authSeed,
        new_password_sig: cr.p.authSeed,
        new_recovery_sig: cr.r.authSeed,
      },
      "POST",
      expectedGeneration,
      accountId,
    );
  } catch (e) {
    // The recovery session cookie is not a signed-in browser session.
    if (store.generation === expectedGeneration) setSessionCSRF(undefined);
    throw e;
  } finally {
    wipeState(recovered);
    wipe(old.authSeed, old.wrapKey);
    wipe(cr?.p?.wrapKey, cr?.r?.wrapKey, cr?.p?.authSeed, cr?.r?.authSeed);
  }
  const nextSession = await loginAfterCredentialChange(
    { email, password: newPassword },
    expectedGeneration,
  );
  return {
    session: nextSession,
    recoveryWords: cr.recovery.words.split(" "),
    ...(!nextSession ? { reauthenticationRequired: true } : {}),
  };
}
export async function recover(input) {
  try {
    return await recoverWithPhrase(input);
  } catch (e) {
    if (e?.code === "INVALID_CREDENTIALS")
      throw new APIError(
        e.code,
        "Email or recovery phrase is incorrect.",
        undefined,
        e.status,
      );
    if (e?.name === "CryptoError" && e.code === "INVALID_RECOVERY")
      throw new APIError(
        e.code,
        "Enter all 12 words of your recovery phrase, separated by single spaces.",
      );
    throw e;
  }
}
