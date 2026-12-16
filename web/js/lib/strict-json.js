// SPDX-License-Identifier: AGPL-3.0-only
import { APIError } from "./api.js";

/** Parse bounded vault JSON, rejecting duplicate decoded keys at every depth. */
export function strictJSON(text) {
  const invalid = () => {
    throw new APIError("INVALID_JSON", "Invalid JSON.");
  };
  if (
    typeof text !== "string" ||
    text.length > 65536 ||
    new TextEncoder().encode(text).length > 65536
  )
    invalid();
  let i = 0;
  const space = () => {
    while (/[\x20\t\r\n]/.test(text[i] || "!")) i++;
  };
  const string = () => {
    const start = i++;
    while (i < text.length) {
      const c = text[i++];
      if (c === '"') {
        try {
          return JSON.parse(text.slice(start, i));
        } catch {
          invalid();
        }
      }
      if (c === "\\") i++;
    }
    invalid();
  };
  function value(depth = 0) {
    if (depth > 32) invalid();
    space();
    if (text[i] === '"') {
      string();
      return;
    }
    if (text[i] === "{" || text[i] === "[") {
      const object = text[i++] === "{",
        end = object ? "}" : "]",
        keys = new Set();
      space();
      if (text[i] === end) {
        i++;
        return;
      }
      for (;;) {
        space();
        if (object) {
          if (text[i] !== '"') invalid();
          const key = string();
          if (keys.has(key)) invalid();
          keys.add(key);
          space();
          if (text[i++] !== ":") invalid();
        }
        value(depth + 1);
        space();
        if (text[i] === end) {
          i++;
          return;
        }
        if (text[i++] !== ",") invalid();
      }
    }
    const token =
      /^(?:true|false|null|-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?)/.exec(
        text.slice(i),
      );
    if (!token) invalid();
    i += token[0].length;
  }
  value();
  space();
  if (i !== text.length) invalid();
  return JSON.parse(text);
}
