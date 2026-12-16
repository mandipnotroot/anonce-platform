// SPDX-License-Identifier: AGPL-3.0-only
// Byte, base64url, length-prefixed context, and validation primitives.

import { sha256 } from "@noble/hashes/sha2.js";

export class CryptoError extends Error {
  constructor(code) {
    super(code);
    this.name = "CryptoError";
    this.code = code;
  }
}

export function requireBytes(value, length) {
  if (
    !(value instanceof Uint8Array) ||
    (length !== undefined && value.length !== length)
  ) {
    throw new CryptoError("INVALID_BYTES");
  }
  return value;
}
export function toBase64url(bytes) {
  requireBytes(bytes);
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary)
    .replaceAll("+", "-")
    .replaceAll("/", "_")
    .replace(/=+$/, "");
}

export function fromBase64url(text) {
  if (
    typeof text !== "string" ||
    !/^[A-Za-z0-9_-]*$/.test(text) ||
    text.length % 4 === 1
  ) {
    throw new CryptoError("INVALID_BASE64URL");
  }
  try {
    const bytes = Uint8Array.from(
      atob(text.replaceAll("-", "+").replaceAll("_", "/")),
      (c) => c.charCodeAt(0),
    );
    if (toBase64url(bytes) !== text) throw new CryptoError("INVALID_BASE64URL");
    return bytes;
  } catch {
    throw new CryptoError("INVALID_BASE64URL");
  }
}
const encoder = new TextEncoder();
export const utf8 = (text) => {
  if (typeof text !== "string") throw new CryptoError("INVALID_STRING");
  return encoder.encode(text);
};
export const random = (n) => crypto.getRandomValues(new Uint8Array(n));
export const equal = (a, b) =>
  a.length === b.length && a.every((x, i) => x === b[i]);
export const check = (condition, code = "INVALID_INPUT") => {
  if (!condition) throw new CryptoError(code);
};
export const decode = (text, length) =>
  requireBytes(fromBase64url(text), length);
export const concat = (...parts) => {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let i = 0;
  for (const p of parts) {
    out.set(p, i);
    i += p.length;
  }
  return out;
};
export function uint(value, size) {
  const out = new Uint8Array(size);
  const view = new DataView(out.buffer);
  if (size === 2) view.setUint16(0, value);
  else view.setUint32(0, value);
  return out;
}
export function u64be(value) {
  check(
    (typeof value === "string" && /^(0|[1-9][0-9]*)$/.test(value)) ||
      (typeof value === "number" && Number.isSafeInteger(value) && value >= 0),
    "INVALID_INTEGER",
  );
  const n = BigInt(value);
  check(n <= 0xffffffffffffffffn, "INVALID_INTEGER");
  const out = new Uint8Array(8);
  new DataView(out.buffer).setBigUint64(0, n);
  return out;
}
export function encodeContext(label, fields = []) {
  check(
    typeof label === "string" &&
      /^[\x20-\x7e]+$/.test(label) &&
      label.length <= 65535,
  );
  check(Array.isArray(fields) && fields.length <= 65535);
  const name = utf8(label);
  const encoded = fields.map((field) => {
    requireBytes(field);
    check(field.length <= 0xffffffff);
    return concat(uint(field.length, 4), field);
  });
  return concat(
    utf8("ANONCE"),
    new Uint8Array([1]),
    uint(name.length, 2),
    name,
    uint(fields.length, 2),
    ...encoded,
  );
}
export async function hashBytes(bytes) {
  return sha256(requireBytes(bytes));
}
export const guard = async (fn) => {
  try {
    return await fn();
  } catch (e) {
    if (e instanceof CryptoError) throw e;
    // Never include provider error strings: they may contain supplied data.
    throw new CryptoError("CRYPTO_OPERATION_FAILED");
  }
};
export function exactKeys(object, keys) {
  check(
    object &&
      typeof object === "object" &&
      !Array.isArray(object) &&
      Object.keys(object).length === keys.length &&
      keys.every((k) => Object.hasOwn(object, k)),
    "INVALID_SCHEMA",
  );
}
