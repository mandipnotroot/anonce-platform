// SPDX-License-Identifier: AGPL-3.0-only
import * as api from "../../app/index.js";
import { callout, errorCard, statusBadge } from "../components/cards.js";
import { confirmDialog } from "../components/dialog.js";
import { frame, head, headWithBadge } from "../components/frame.js";
import { formError, reportError } from "../components/forms.js";
import {
  actionButton,
  linkButton,
  lockControl,
  retryButton,
} from "../components/icons.js";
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
      `${head("Review", "")}${errorCard("This review is unavailable", "Its content could not be loaded or decrypted. Try again, or go back to your overview.", `<div class="toolbar">${retryButton()}${linkButton("back", "Back to overview", "", "secondary")}</div>`)}`,
      "Review",
      "form",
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
      ? actionButton("publish", "Publish review", 'id="publish"')
      : isOpen
        ? actionButton("close", "Close review", 'id="close"', "danger-outline")
        : ""
    : "";
  return `${headWithBadge(review.title || "Untitled review", statusBadge(status), review.revision !== undefined ? "Version " + review.revision : "Review", action)}${formError("review-status")}`;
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
    return `<div id="response-results" class="page-section" aria-live="polite" tabindex="-1">${renderResponseResults(results.result, results.error, review)}</div>`;
  if (!canManage) return "";
  if (status === "draft")
    return `${callout("info", "Publishing gives all currently approved organization members access to the questions. Members approved later need a future review.")}${draftEditorMarkup(limits, review)}`;
  return `${callout("info", "Questions cannot be changed after a review is published.")}${reviewPreview(review.title, review.description, review.questions || [])}`;
}
// Failures of Publish and Close appear under the page heading, next to the
// buttons that caused them.
const statusArea = () => document.querySelector("#review-status");
const clearStatus = () => statusArea().replaceChildren();
function bindPublish(id, draftValues, savedDraftValues) {
  document
    .querySelector("#publish")
    ?.addEventListener("click", async (event) => {
      if (draftValues() !== savedDraftValues) {
        reportError(
          statusArea(),
          "Save your draft first. Publishing uses the last saved version.",
        );
        return;
      }
      if (!state.review.questions?.length) {
        reportError(
          statusArea(),
          "Add at least one question and save your draft before publishing.",
        );
        return;
      }
      clearStatus();
      const unlock = lockControl(event.currentTarget, "Publishing…");
      try {
        await api.publishReview({
          reviewId: id,
          expectedRevision: state.review.revision,
        });
        toast("Review published.", "success");
        load();
      } catch (e) {
        reportError(statusArea(), say(e));
        unlock();
      }
    });
}
export function bindClose(id) {
  document.querySelector("#close")?.addEventListener("click", async (event) => {
    const control = event.currentTarget;
    const confirmed = await confirmDialog({
      title: "Close this review?",
      message:
        "It will stop accepting new responses, and it cannot be reopened.",
      confirmLabel: "Close review",
      confirmIcon: "close",
      tone: "danger",
    });
    if (!confirmed || !control.isConnected) return;
    clearStatus();
    const unlock = lockControl(control, "Closing…");
    try {
      await api.closeReview({
        reviewId: id,
        expectedRevision: state.review.revision,
      });
      toast("Review closed.", "success");
      load();
    } catch (e) {
      reportError(statusArea(), say(e));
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
    `${reviewHead(review, status, canManage)}<div class="page-section">${reviewTabs(id, canManage, canReviewResponses, showResults)}${reviewBody({ review, status, canManage, showResults, results, limits })}</div>`,
    "Review",
    "form",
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
