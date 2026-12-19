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
import { actionButton, linkButton, lockControl } from "../components/icons.js";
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
      ? `${head("Organization access pending", "Your organizations appear here when membership is approved.")}${emptyCard("No approved organization yet", "Pending or revoked memberships cannot open an organization. Check your membership status or contact an organization owner.", linkButton("organization", "View membership status", "orgs"), "pending")}`
      : `${head("Get started", "Create an organization, then invite people who can review responses.")}${emptyCard("No organization yet", "Organizations keep reviews, members, and roles together.", linkButton("create", "Create organization", "orgs"), "organization")}`,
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
// Shown instead of a total that cannot be added up yet.
export const NOT_COUNTED = "Not counted yet";
export function aggregateCount(key, rows = state.reviews) {
  if (state.reviewNext) return NOT_COUNTED;
  let total = 0n;
  for (const row of rows) {
    const value = row[key];
    if (typeof value === "string" && /^(0|[1-9]\d*)$/.test(value)) {
      total += BigInt(value);
    } else if (Number.isSafeInteger(value) && value >= 0) {
      total += BigInt(value);
    } else {
      return NOT_COUNTED;
    }
  }
  return String(total);
}
const plural = (count, one, many) => (count === "1" ? one : many);
function reviewMetrics(r) {
  const accepted = countText(r.accepted_count);
  const issued = countText(r.issued_count);
  return `${accepted === null ? "" : `<span>${accepted} ${plural(accepted, "response", "responses")} accepted</span>`}${issued === null ? "" : `<span>${issued} ${plural(issued, "permission", "permissions")} issued</span>`}`;
}
function reviewRow(r) {
  const mine = isReviewOwner(r);
  const metrics = mine && r.contentState !== "locked" ? reviewMetrics(r) : "";
  const completion =
    r.completedOnThisBrowser === true
      ? "You responded on this browser"
      : "No response from this browser yet";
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
      ? linkButton(
          "respond",
          "Respond",
          `respond/${encodeURIComponent(r.id)}`,
          "secondary small",
        )
      : "";
  const manage = mine
    ? r.status === "draft"
      ? linkButton(
          "edit",
          "Edit draft",
          `review/${encodeURIComponent(r.id)}/edit`,
          "secondary small",
        )
      : linkButton(
          "responses",
          "View responses",
          `review/${encodeURIComponent(r.id)}/results`,
          "secondary small",
        )
    : "";
  const actions = manage + respond;
  return `<article class="card review-row"><div class="review-info"><strong>${esc(r.contentState === "locked" || r.contentState === "corrupt" ? "Encrypted review" : r.title || "Untitled review")}</strong><small class="review-meta">${statusBadge(r.status)}${metrics}${detail ? `<span>${esc(detail)}</span>` : ""}</small></div>${actions ? `<div class="row-actions">${actions}</div>` : ""}</article>`;
}
function statGrid(creatorReviews) {
  return `<div class="stack"><div class="stat-grid">${statCard("Reviews you created", String(creatorReviews.length))}${statCard("Accepted responses", aggregateCount("accepted_count", creatorReviews))}${statCard("Response permissions issued", aggregateCount("issued_count", creatorReviews))}</div>${state.reviewNext ? '<p class="stat-note">Totals appear once every review is loaded. Load more reviews to include them.</p>' : ""}</div>`;
}
function reviewList(canCreate) {
  if (!state.reviews.length)
    return emptyCard(
      canCreate ? "No reviews yet" : "No open reviews",
      canCreate
        ? "Write a few questions, then publish them to your organization."
        : "Open reviews will appear here when your organization shares them.",
      canCreate
        ? linkButton("create", "Create your first review", "review/new")
        : "",
      "reviews",
    );
  return `<div class="stack">${state.reviews.map(reviewRow).join("")}</div>${state.reviewNext ? actionButton("loadMore", "Load more reviews", 'id="load-more-reviews"', "secondary load-more") : ""}`;
}
export function renderHome() {
  const creatorReviews = state.reviews.filter(isReviewOwner);
  const canCreate = canCreateReviews(state.currentOrg);
  frame(
    `${head("Overview", "", canCreate ? linkButton("create", "New review", "review/new") : "")}${renderPendingResponses()}${canCreate ? statGrid(creatorReviews) : ""}<section class="page-section" aria-labelledby="reviews-heading"><div class="section-head"><h2 class="section-title" id="reviews-heading" tabindex="-1">${canCreate ? "Reviews" : "Reviews to respond to"}</h2></div>${reviewList(canCreate)}</section>`,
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
// What a response waiting on this browser is doing, in plain words.
export function pendingLabel(item) {
  if (item.status === "closed")
    return "Review closed before this response was sent";
  return "Response still processing";
}
export function renderPendingResponses() {
  if (state.pendingResponses === null) return "";
  if (!state.pendingResponses.length) return "";
  return `<section class="page-section"><div class="section-head"><h2 class="section-title">Responses to finish</h2></div><div class="stack">${state.pendingResponses.map((item) => `<article class="card review-row"><div class="review-info"><strong>${esc(item.title || "Anonymous response")}</strong><small>${esc(pendingLabel(item))}</small><small class="help" role="status" data-pending-status="${esc(item.pendingId)}"></small></div><div class="row-actions">${actionButton("retry", "Check status", `data-pending="${esc(item.pendingId)}"`, "secondary small")}</div></article>`).join("")}</div></section>`;
}
function finishLimitReached(pendingId) {
  if (Array.isArray(state.pendingResponses))
    state.pendingResponses = state.pendingResponses.filter(
      (item) => item.pendingId !== pendingId,
    );
  renderHome();
  (
    document.querySelector("[data-pending]") ||
    document.querySelector("#reviews-heading")
  )?.focus();
  toast("You’ve reached the response limit for this review.");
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
    if (result.status === "limit_reached") {
      if (isCurrentLoadState(requestId, requestedHash))
        finishLimitReached(pendingId);
      else if (Array.isArray(state.pendingResponses))
        state.pendingResponses = state.pendingResponses.filter(
          (item) => item.pendingId !== pendingId,
        );
      return;
    }
    if (result.status === "closed") {
      if (isCurrentLoadState(requestId, requestedHash))
        status.textContent = pendingLabel(result);
      unlock();
      return;
    }
    if (result.status !== "accepted")
      result = await api.submitResponse({ pendingId });
    const current = isCurrentLoadState(requestId, requestedHash);
    if (result.status === "limit_reached") {
      if (current) finishLimitReached(pendingId);
      else if (Array.isArray(state.pendingResponses))
        state.pendingResponses = state.pendingResponses.filter(
          (item) => item.pendingId !== pendingId,
        );
      return;
    }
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
