// SPDX-License-Identifier: AGPL-3.0-only
// Byte, identifier and wire-format helpers shared by the app modules.
import * as C from "../../dist/crypto.bundle.js";
import { APIError } from "../lib/api.js";

export const random = (n) => crypto.getRandomValues(new Uint8Array(n));
export const id = () => C.toBase64url(random(16));
export const bytes = (x) => (typeof x === "string" ? C.fromBase64url(x) : x);
export const time = (x) =>
  x
    ? /^\d+$/.test(String(x))
      ? String(x)
      : String(Math.floor(new Date(x).getTime() / 1000))
    : null;
export function canonical(value, length) {
  if (typeof value !== "string" || !/^[A-Za-z0-9_-]+$/.test(value))
    return false;
  try {
    const raw = bytes(value);
    return raw.length === length && C.toBase64url(raw) === value;
  } catch {
    return false;
  }
}
export const keyUnavailable = () =>
  new APIError("KEY_UNAVAILABLE", "The encrypted review keys are unavailable.");
export const list = (r, fn = (x) => x) => ({
  items: (r.items || []).map(fn),
  next: r.next ?? null,
});
export const wipe = (...buffers) => {
  for (const buffer of buffers)
    if (buffer instanceof Uint8Array) buffer.fill(0);
};
// Server responses meaning there is no session left to end or use.
export const isSignedOut = (e) =>
  ["UNAUTHENTICATED", "SESSION_REVOKED"].includes(
    String(e?.code).toUpperCase(),
  );
// Failures that say nothing about the request itself; retrying may succeed.
export const isTransient = (e) =>
  e?.code === "NETWORK_ERROR" || e?.status >= 500 || e?.status === 429;
