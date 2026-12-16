// SPDX-License-Identifier: AGPL-3.0-only
import { esc } from "../format.js";
import { icon, retryButton } from "./icons.js";

export function emptyCard(t, d, act = "", iconName = "inbox") {
  return `<section class="card empty"><span class="empty-icon">${icon(iconName)}</span><strong>${esc(t)}</strong>${d ? `<p>${esc(d)}</p>` : ""}${act ? `<div class="empty-action">${act}</div>` : ""}</section>`;
}
export function errorCard(title, description, action = retryButton()) {
  return emptyCard(title, description, action, "triangle-alert");
}
export function loadingCard(text) {
  return `<section class="card loading-card" role="status" aria-live="polite" aria-busy="true"><span class="loading-indicator" aria-hidden="true"></span><span>${esc(text)}</span></section>`;
}
export function statCard(label, value) {
  const isFigure = /^\d+$/.test(value);
  return `<div class="card stat"><div class="stat-label">${esc(label)}</div><div class="stat-value${isFigure ? "" : " stat-text"}">${esc(value)}</div></div>`;
}
export function statusBadge(value) {
  const status = String(value || "active").toLowerCase();
  const known = {
    published: ["Open", "positive"],
    open: ["Open", "positive"],
    closed: ["Closed", "closed"],
    draft: ["Draft", "muted"],
    pending: ["Pending", "warning"],
    approved: ["Approved", "positive"],
    active: ["Active", "positive"],
    revoked: ["Revoked", "danger"],
    valid: ["Valid", "positive"],
    invalid: ["Unreadable", "danger"],
  };
  const [label, tone] = known[status] || [
    status.replace(/[-_]/g, " "),
    "muted",
  ];
  return `<span class="status-badge status-${tone}">${icon(tone === "positive" ? "check-circle-2" : tone === "warning" ? "clock-3" : tone === "danger" ? "ban" : "circle-dot")}<span>${esc(label)}</span></span>`;
}
