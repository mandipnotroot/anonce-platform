// SPDX-License-Identifier: AGPL-3.0-only
// Signed member requests and idempotent mutations.
import * as C from "../../dist/crypto.bundle.js";
import { request, jsonBytes, toWire } from "../lib/api.js";
import { id, bytes } from "./util.js";
import { store, active, initialize, checkGeneration } from "./session.js";

export async function signed(
  path,
  action,
  payload,
  seeds,
  method = "POST",
  expectedGeneration = store.generation,
  // Account to sign for when no session state is published (account recovery).
  signerAccountId,
) {
  const captured = store.state;
  const signingSeeds = seeds || { membership_sig: active().membershipSeed };
  const accountId =
    payload.account_id || signerAccountId || captured?.accountId;
  await initialize();
  checkGeneration(expectedGeneration, captured);
  const payloadBytes = jsonBytes(toWire(payload));
  const payloadHash = await C.hashBytes(payloadBytes);
  checkGeneration(expectedGeneration, captured);
  const challenge = await request("/api/member/challenges", {
    method: "POST",
    body: {
      account_id: accountId,
      action,
      payload_hash: payloadHash,
    },
  });
  checkGeneration(expectedGeneration, captured);
  const proof = { challenge_id: challenge.challenge_id };
  for (const [kind, seed] of Object.entries(signingSeeds)) {
    proof[kind] = await C.signChallenge({
      challenge,
      expectedAction: action,
      accountId: bytes(accountId),
      payloadBytes,
      seed,
    });
  }
  checkGeneration(expectedGeneration, captured);
  const result = await request(path, {
    method,
    body: { payload: C.toBase64url(payloadBytes), proof },
  });
  if (path !== "/api/member/session")
    checkGeneration(expectedGeneration, captured);
  return result;
}
// A failed mutation whose outcome is unknown (lost response or server error) may
// have been applied. An identical retry reuses its request_id, so the server
// replays the stored result instead of repeating the change.
const outcomeUnknown = (e) =>
  e?.code === "NETWORK_ERROR" || e?.status >= 500 || e?.status === 408;
export async function mutation(path, action, payload = {}, method) {
  const key = JSON.stringify([
    store.state?.accountId,
    path,
    action,
    method ?? "POST",
    toWire(payload),
  ]);
  const requestId = store.requestIds.get(key) ?? id();
  try {
    const result = await signed(
      "/api/member" + path,
      action,
      { request_id: requestId, ...payload },
      undefined,
      method,
    );
    store.requestIds.delete(key);
    return result;
  } catch (e) {
    if (outcomeUnknown(e)) store.requestIds.set(key, requestId);
    else store.requestIds.delete(key);
    throw e;
  }
}
