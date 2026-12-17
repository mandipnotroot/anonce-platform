// SPDX-License-Identifier: AGPL-3.0-only
import { esc } from "../format.js";
import { icon, retryButton } from "./icons.js";

export function emptyCard(t, d, act = "", iconName = "info") {
  return `<section class="card empty"><span class="empty-icon">${icon(iconName)}</span><strong>${esc(t)}</strong>${d ? `<p>${esc(d)}</p>` : ""}${act ? `<div class="empty-action">${act}</div>` : ""}</section>`;
}
export function errorCard(title, description, action = retryButton()) {
  return emptyCard(title, description, action, "warning");
}
export function loadingCard(text) {
  return `<section class="card loading-card" role="status" aria-live="polite" aria-busy="true"><span class="loading-indicator" aria-hidden="true"></span><span>${esc(text)}</span></section>`;
}
export function statCard(label, value) {
  const isFigure = /^\d+$/.test(value);
  return `<div class="card stat"><div class="stat-label">${esc(label)}</div><div class="stat-value${isFigure ? "" : " stat-text"}">${esc(value)}</div></div>`;
}
const CALLOUT_ICONS = {
  info: "info",
  warning: "warning",
  danger: "warning",
  success: "success",
};
// A short message in the page flow. body is trusted markup: callers escape
// any data they interpolate into it.
export function callout(tone, body, attributes = "") {
  return `<div class="callout callout-${tone}" ${attributes}>${icon(CALLOUT_ICONS[tone])}<div class="callout-body">${body}</div></div>`;
}
// One icon per status, so a state reads the same on every screen.
const STATUSES = {
  published: ["Open", "positive", "success"],
  open: ["Open", "positive", "success"],
  closed: ["Closed", "closed", "close"],
  draft: ["Draft", "muted", "edit"],
  pending: ["Pending", "warning", "pending"],
  approved: ["Approved", "positive", "success"],
  active: ["Active", "positive", "success"],
  revoked: ["Revoked", "danger", "revoked"],
  valid: ["Valid", "positive", "success"],
  invalid: ["Unreadable", "danger", "warning"],
  current: ["Current", "positive", "success"],
};
export function statusBadge(value) {
  const status = String(value || "active").toLowerCase();
  const [label, tone, iconName] = STATUSES[status] || [
    status.replace(/[-_]/g, " "),
    "muted",
    "neutral",
  ];
  return `<span class="status-badge status-${tone}">${icon(iconName)}<span>${esc(label)}</span></span>`;
}
