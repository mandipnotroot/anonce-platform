// SPDX-License-Identifier: AGPL-3.0-only
export const esc = (s) =>
  String(s ?? "").replace(
    /[&<>"']/g,
    (c) =>
      ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[
        c
      ],
  );
export const say = (e) =>
  typeof e === "string"
    ? e
    : typeof e?.message === "string"
      ? e.message
      : "Something went wrong. Please try again.";
export const utf8Length = (value) => new TextEncoder().encode(value).length;
export function dt(v) {
  if (!v) return "";
  let d = new Date(v);
  return isNaN(d)
    ? ""
    : new Date(d.getTime() - d.getTimezoneOffset() * 60000)
        .toISOString()
        .slice(0, 16);
}
// Receipts carry Unix seconds. Show the UTC calendar date only, so the result
// never depends on the viewer's time zone.
const DATE_FORMAT = new Intl.DateTimeFormat("en-CA", {
  timeZone: "UTC",
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
});
export function formatReceiptDate(value) {
  if (typeof value !== "string" || !/^(0|[1-9]\d*)$/.test(value))
    return "Acceptance date unavailable";
  const seconds = BigInt(value);
  if (seconds > 8640000000000n)
    return `Unix time ${value} (outside display range)`;
  const date = new Date(Number(seconds) * 1000);
  return Number.isNaN(date.getTime())
    ? `Unix time ${value}`
    : DATE_FORMAT.format(date);
}
// A count as text, or null when the server sent something that is not a count.
export function countText(value) {
  if (typeof value === "string" && /^(0|[1-9]\d*)$/.test(value)) return value;
  return Number.isSafeInteger(value) && value >= 0 ? String(value) : null;
}
