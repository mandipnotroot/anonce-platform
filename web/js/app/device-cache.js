// SPDX-License-Identifier: AGPL-3.0-only
// Device-bound encrypted session cache.
import * as C from "../../dist/crypto.bundle.js";
import { jsonBytes, toWire } from "../lib/api.js";
import { getDeviceRecord, putDeviceRecord } from "../../dist/storage.bundle.js";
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
export async function cacheState(
  captured = store.state,
  expectedGeneration = store.generation,
) {
  checkGeneration(expectedGeneration, captured);
  const key = await deviceKey(captured.accountId, true, expectedGeneration);
  if (!key) return;
  try {
    const object = await C.sealDeviceCache({
      key,
      accountId: bytes(captured.accountId),
      plaintext: jsonBytes(toWire(captured)),
    });
    if (store.generation === expectedGeneration && store.state === captured)
      await putDeviceRecord("cache:" + captured.accountId, object, () =>
        checkGeneration(expectedGeneration, captured),
      );
  } finally {
    key.fill(0);
  }
  checkGeneration(expectedGeneration, captured);
}
