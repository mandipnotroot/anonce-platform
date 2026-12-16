// SPDX-License-Identifier: AGPL-3.0-only
import * as api from "../../app/index.js";
import {
  emptyCard,
  errorCard,
  loadingCard,
  statCard,
  statusBadge,
} from "../components/cards.js";
import { frame, head } from "../components/frame.js";
import { button, lockControl } from "../components/icons.js";
import { toast } from "../components/toast.js";
import { root } from "../dom.js";
import { countText, esc, say } from "../format.js";
import { isCurrentLoad, isCurrentLoadState, routeHash } from "../navigation.js";
import { canCreateReviews, isReviewOwner } from "../permissions.js";
import { state } from "../state.js";

export function showOverviewLoading() {
  frame(
    `${head("Overview", "")}${loadingCard("Loading your overview…")}`,
    "Overview",
  );
}
export function renderOrganizationsError(route, message) {
  const title = route === "orgs" ? "Organizations" : "Overview";
  frame(
    `${head(title, "")}${errorCard("Organizations unavailable", "We couldn’t load your organizations. Try again shortly.")}`,
    title,
  );
  toast(message);
}
export function renderNoOrganization() {
  const hasMemberships = state.orgs.length > 0;
  frame(
    hasMemberships
      ? `${head("Organization access pending", "Your organizations appear here when membership is approved.")}${emptyCard("No approved organization yet", "Pending or revoked memberships cannot open an organization. Check your membership status or contact an organization owner.", button("View membership status", "orgs"), "clock-3")}`
      : `${head("Get started", "Create an organization, then invite people who can review responses.")}${emptyCard("No organization yet", "Organizations keep reviews, members, and roles together.", button("Create organization", "orgs"), "building-2")}`,
    "Overview",
  );
}
export async function loadOverview(isCurrent) {
  const orgId = state.currentOrg.id;
  const [reviewResult, pendingResult] = await Promise.allSettled([
    api.listReviews({ orgId }),
    api.listPendingResponses(),
  ]);
  if (!isCurrent() || state.currentOrg?.id !== orgId) return;
  if (reviewResult.status === "rejected") {
    frame(
      `${head("Overview", "")}${errorCard("Reviews unavailable", "We couldn’t load reviews. Try again shortly.")}`,
      "Overview",
    );
    toast(say(reviewResult.reason));
    return;
  }
  state.reviews = reviewResult.value.items;
  state.reviewNext = reviewResult.value.next;
  if (pendingResult.status === "fulfilled") {
    state.pendingResponses = pendingResult.value.items;
  } else {
    state.pendingResponses = null;
    toast(say(pendingResult.reason));
  }
  if (!isCurrent() || state.currentOrg?.id !== orgId) return;
  renderHome();
}
export function aggregateCount(key, rows = state.reviews) {
  if (state.reviewNext) return "Unavailable";
  let total = 0n;
  for (const row of rows) {
    const value = row[key];
    if (typeof value === "string" && /^(0|[1-9]\d*)$/.test(value)) {
      total += BigInt(value);
    } else if (Number.isSafeInteger(value) && value >= 0) {
      total += BigInt(value);
    } else {
      return "Unavailable";
    }
  }
  return String(total);
}
function reviewRow(r) {
  const mine = isReviewOwner(r);
  const metrics =
    mine && r.contentState !== "locked"
      ? `<span>${countText(r.accepted_count)} accepted</span><span>${countText(r.issued_count)} issued</span>`
      : "";
  const completion =
    r.completedOnThisBrowser === true
      ? "Completed on this browser"
      : "No completion recorded here";
  const detail =
    r.contentState === "locked"
      ? "Review content is unavailable on this browser."
      : r.contentState === "corrupt"
        ? "Review content could not be verified."
        : r.status === "published"
          ? completion
          : "";
  const respond =
    r.status === "published" &&
    r.contentState !== "locked" &&
    r.contentState !== "corrupt"
      ? button(
          "Respond",
          `respond/${encodeURIComponent(r.id)}`,
          "secondary small",
        )
      : "";
  return `<article class="card review-row"><div class="review-info"><strong>${esc(r.contentState === "locked" || r.contentState === "corrupt" ? "Encrypted review" : r.title || "Untitled review")}</strong><small class="review-meta">${statusBadge(r.status)}${mine ? metrics : ""}${detail ? `<span>${esc(detail)}</span>` : ""}</small></div>${mine ? button("Manage", `review/${encodeURIComponent(r.id)}/${r.status === "draft" ? "edit" : "results"}`, "secondary small") : ""}${respond}</article>`;
}
function statGrid(creatorReviews) {
  return `<div class="stat-grid">${statCard("Your reviews shown", String(creatorReviews.length))}${statCard("Accepted responses", aggregateCount("accepted_count", creatorReviews))}${statCard("Issued authorizations", aggregateCount("issued_count", creatorReviews))}</div>${state.reviewNext ? '<p class="stat-note">Totals appear once every review is loaded.</p>' : ""}`;
}
function reviewList(canCreate) {
  if (!state.reviews.length)
    return emptyCard(
      canCreate ? "Nothing here yet" : "No open reviews",
      canCreate
        ? "Write a few questions, then publish them to your organization."
        : "Open reviews will appear here when your organization shares them.",
      canCreate ? button("Create your first review", "review/new") : "",
    );
  return `<div class="review-list">${state.reviews.map(reviewRow).join("")}</div>${state.reviewNext ? `<button class="button secondary load-more" id="load-more-reviews">Load more reviews</button>` : ""}`;
}
export function renderHome() {
  const creatorReviews = state.reviews.filter(isReviewOwner);
  const canCreate = canCreateReviews(state.currentOrg);
  frame(
    `${head("Overview", "", canCreate ? button("New review", "review/new", "", "plus") : "")}${renderPendingResponses()}${canCreate ? statGrid(creatorReviews) : ""}<div class="section-row"><h2 class="section-title" id="reviews-heading" tabindex="-1">${canCreate ? "Reviews" : "Reviews to respond to"}</h2></div>${reviewList(canCreate)}`,
    "Overview",
  );
  root
    .querySelectorAll("[data-pending]")
    .forEach((button) =>
      button.addEventListener("click", () =>
        resumePending(button.dataset.pending, button),
      ),
    );
  document
    .querySelector("#load-more-reviews")
    ?.addEventListener("click", loadMoreReviews);
}
export async function loadMoreReviews(event) {
  const button = event.currentTarget;
  const orgId = state.currentOrg.id,
    requestId = state.loadGeneration,
    requestedHash = routeHash();
  const isCurrent = () =>
    isCurrentLoad({
      requestId,
      requestedHash,
      currentRequestId: state.loadGeneration,
      currentHash: routeHash(),
      requestedOrgId: orgId,
      currentOrgId: state.currentOrg?.id,
    });
  const unlock = lockControl(button, "Loading…");
  try {
    const result = await api.listReviews({
      orgId,
      after: state.reviewNext,
    });
    if (!isCurrent()) return;
    state.reviews = [...state.reviews, ...result.items];
    state.reviewNext = result.next;
    renderHome();
    (
      document.querySelector("#load-more-reviews") ||
      document.querySelector("#reviews-heading")
    )?.focus();
  } catch (error) {
    if (!isCurrent()) return;
    toast(say(error));
    unlock();
  }
}
export function renderPendingResponses() {
  if (state.pendingResponses === null) return "";
  if (!state.pendingResponses.length) return "";
  return `<section class="pending-section"><h2 class="section-title">Responses to finish</h2><div class="review-list">${state.pendingResponses.map((item) => `<article class="card review-row"><div class="review-info"><strong>${esc(item.title || "Anonymous response")}</strong><small>Response still processing</small><small class="help" role="status" data-pending-status="${esc(item.pendingId)}"></small></div><button class="button secondary small" data-pending="${esc(item.pendingId)}">Check status</button></article>`).join("")}</div></section>`;
}
export async function resumePending(pendingId, button) {
  const status = button
    .closest(".review-row")
    .querySelector("[data-pending-status]");
  status.textContent = "";
  // The request outlives the page: remember which load it belongs to so a
  // late answer cannot render the overview over another page.
  const requestId = state.loadGeneration,
    requestedHash = routeHash();
  const unlock = lockControl(button, "Checking…");
  try {
    let result = await api.lookupReceipt({ pendingId });
    if (result.status !== "accepted")
      result = await api.submitResponse({ pendingId });
    const current = isCurrentLoadState(requestId, requestedHash);
    if (result.status === "accepted") {
      if (Array.isArray(state.pendingResponses))
        state.pendingResponses = state.pendingResponses.filter(
          (item) => item.pendingId !== pendingId,
        );
      if (current) {
        toast("Response accepted.", "success");
        renderHome();
      } else unlock();
      return;
    }
    if (current) status.textContent = "Still processing. Check again shortly.";
  } catch (e) {
    if (isCurrentLoadState(requestId, requestedHash)) toast(say(e));
  }
  unlock();
}
