// SPDX-License-Identifier: AGPL-3.0-only
import * as api from "../../app/index.js";
import { errorCard, statusBadge } from "../components/cards.js";
import { frame, head, headWithBadge } from "../components/frame.js";
import { button, lockControl, retryButton } from "../components/icons.js";
import { toast } from "../components/toast.js";
import { say } from "../format.js";
import { go, load } from "../navigation.js";
import {
  isApprovedOrganization,
  isPermissionError,
  isReviewOwner,
} from "../permissions.js";
import { state } from "../state.js";
import {
  bindDraftEditor,
  draftEditorMarkup,
  renderNewReview,
  reviewPreview,
} from "./review-editor.js";
import {
  bindResponseResults,
  renderResponseResults,
} from "./review-results.js";

// Fetch the review for the page; false means a redirect or error page took over.
async function fetchReview(id, isCurrent) {
  try {
    const loadedReview = await api.getReview({ reviewId: id });
    if (!isCurrent()) return false;
    state.review = loadedReview;
  } catch (e) {
    if (!isCurrent()) return false;
    if (isPermissionError(e)) {
      go("/");
      return false;
    }
    frame(
      `${head("Review", "")}${errorCard("This review is unavailable", "Its content could not be loaded or decrypted. Try again, or go back to your overview.", `<div class="toolbar">${retryButton()}${button("Back to overview", "", "ghost")}</div>`)}`,
      "Review",
    );
    return false;
  }
  if (!isCurrent()) return false;
  if (state.review.contentState === "locked") {
    go("/");
    return false;
  }
  return true;
}
// Select the review's organization; false when it is not an approved one.
function enterReviewOrganization() {
  const reviewOrgId = state.review.org_id || state.review.orgId;
  state.currentOrg =
    state.orgs.find((organization) => organization.id === reviewOrgId) || null;
  if (
    !state.currentOrg ||
    state.session?.scope !== "full" ||
    !isApprovedOrganization(state.currentOrg)
  ) {
    go("/");
    return false;
  }
  return true;
}
function reviewHead(review, status, canManage) {
  const isDraft = status === "draft";
  const isOpen = status === "published" || status === "open";
  const action = canManage
    ? isDraft
      ? '<button class="button" id="publish">Publish review</button>'
      : isOpen
        ? '<button class="button secondary" id="close">Close review</button>'
        : ""
    : "";
  return `${headWithBadge(review.title || "Untitled review", statusBadge(status), review.revision !== undefined ? "Revision " + review.revision : "Review", `<div class="toolbar">${action}</div>`)}${canManage && isDraft ? '<p class="member-help">Publishing gives all currently approved organization members access to the questions. Members approved later need a future review.</p>' : ""}`;
}
function reviewTabs(id, canManage, canReviewResponses, showResults) {
  return `<nav class="tabs" aria-label="Review sections">${canManage ? `<a href="#/review/${encodeURIComponent(id)}/edit" ${showResults ? "" : 'class="active" aria-current="page"'}>Questions</a>` : ""}${canReviewResponses ? `<a href="#/review/${encodeURIComponent(id)}/results" ${showResults ? 'class="active" aria-current="page"' : ""}>Responses</a>` : ""}</nav>`;
}
function reviewBody({
  review,
  status,
  canManage,
  showResults,
  results,
  limits,
}) {
  if (showResults)
    return `<div id="response-results" aria-live="polite" tabindex="-1">${renderResponseResults(results.result, results.error, review)}</div>`;
  if (!canManage) return "";
  if (status === "draft") return draftEditorMarkup(limits, review);
  return `<p class="member-help">Questions cannot be changed after a review is published.</p>${reviewPreview(review.title, review.description, review.questions || [])}`;
}
function bindPublish(id, draftValues, savedDraftValues) {
  document
    .querySelector("#publish")
    ?.addEventListener("click", async (event) => {
      if (draftValues() !== savedDraftValues) {
        toast("Save your draft first. Publishing uses the last saved version.");
        return;
      }
      if (!state.review.questions?.length) {
        toast(
          "Add at least one question and save your draft before publishing.",
        );
        return;
      }
      const unlock = lockControl(event.currentTarget, "Publishing…");
      try {
        await api.publishReview({
          reviewId: id,
          expectedRevision: state.review.revision,
        });
        toast("Review published.", "success");
        load();
      } catch (e) {
        toast(say(e));
        unlock();
      }
    });
}
function bindClose(id) {
  document.querySelector("#close")?.addEventListener("click", async (event) => {
    if (
      !confirm(
        "Close this review? It will stop accepting new responses, and it cannot be reopened.",
      )
    )
      return;
    const unlock = lockControl(event.currentTarget, "Closing…");
    try {
      await api.closeReview({
        reviewId: id,
        expectedRevision: state.review.revision,
      });
      toast("Review closed.", "success");
      load();
    } catch (e) {
      toast(say(e));
      unlock();
    }
  });
}
async function fetchResponses(id, tab, isCurrent) {
  const results = { result: null, error: "" };
  if (tab !== "results") return results;
  try {
    results.result = await api.listResponses({ reviewId: id });
  } catch (e) {
    if (!isCurrent()) return null;
    results.error = say(e);
  }
  return results;
}
export async function renderReview(id, tab, isCurrent) {
  if (id === "new") return renderNewReview(isCurrent);
  if (!(await fetchReview(id, isCurrent))) return;
  if (!isCurrent()) return;
  if (!enterReviewOrganization()) return;
  const review = state.review;
  const canManage = isReviewOwner(review);
  const canReviewResponses = canManage;
  const limits = await api.getLimits();
  if (!canManage && !canReviewResponses) {
    if (review.status === "published" || review.status === "open") {
      go(`/respond/${encodeURIComponent(id)}`);
    } else go("/");
    return;
  }
  const status = review.status || "draft";
  const results = await fetchResponses(id, tab, isCurrent);
  if (!results || !isCurrent()) return;
  const showResults = tab === "results" && canReviewResponses;
  frame(
    `${reviewHead(review, status, canManage)}${reviewTabs(id, canManage, canReviewResponses, showResults)}${reviewBody({ review, status, canManage, showResults, results, limits })}`,
    "Review",
  );
  const draftValues = bindDraftEditor(id, limits);
  const savedDraftValues = draftValues();
  if (showResults)
    bindResponseResults({
      id,
      review,
      result: results.result,
      error: results.error,
      isCurrent,
      retry: () => renderReview(id, "results", isCurrent),
    });
  bindPublish(id, draftValues, savedDraftValues);
  bindClose(id);
}
