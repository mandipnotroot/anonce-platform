// SPDX-License-Identifier: AGPL-3.0-only
import * as api from "../../app/index.js";
import { frame, head } from "../components/frame.js";
import { bind, bindFormChecks, formError } from "../components/forms.js";
import { actionButton, submitButton } from "../components/icons.js";
import {
  bindQuestionControls,
  readReviewQuestions,
  reviewQuestionEditor,
} from "../components/question-editor.js";
import { toast } from "../components/toast.js";
import { dt, esc, say } from "../format.js";
import { go, load } from "../navigation.js";
import { canCreateReviews } from "../permissions.js";
import { state } from "../state.js";

// The review form is split into sections so each screen of it has one job.
export function reviewFields({
  descriptionLimit,
  maxQuestionLabelBytes,
  review = null,
}) {
  const questions = review?.questions || [];
  return `<section class="card form-section"><div class="section-head"><div><h2 class="section-title">Basics</h2><p class="help">Everyone who responds sees the title and description.</p></div></div><div class="form-fields"><div class="field"><label>Title</label><input name="title" required maxlength="${api.MAX_TITLE_BYTES}" data-max-bytes="${api.MAX_TITLE_BYTES}" data-limit-label="Title" ${review ? `value="${esc(review.title)}"` : 'placeholder="What would you like to learn?"'}></div><div class="field"><label>Description</label><textarea name="description" data-max-bytes="${descriptionLimit}" data-limit-label="Description" maxlength="${descriptionLimit}">${review ? esc(review.description) : ""}</textarea><p class="help">Optional.</p></div></div></section><section class="card form-section"><div class="section-head"><h2 class="section-title">Responses and schedule</h2></div><div class="form-fields"><div class="field"><label>Responses per member</label><input name="maxResponses" type="number" min="1" max="100" value="${review ? esc(review.maxResponses || 1) : "1"}" required><p class="help">How many times each member can respond, from 1 to 100.</p></div><div class="field-row"><div class="field"><label>Opens</label><input type="datetime-local" name="opensAt" value="${review ? dt(review.opensAt) : ""}"><p class="help">Optional. Leave blank to open when published.</p></div><div class="field"><label>Closes</label><input type="datetime-local" name="closesAt" value="${review ? dt(review.closesAt) : ""}"><p class="help">Optional. Leave blank to stay open until you close it.</p></div></div></div></section>${reviewQuestionEditor(maxQuestionLabelBytes, questions)}`;
}
export function reviewPreview(title, description, questions) {
  return `<div class="card card-stack response-card"><h2>${esc(title || "Untitled review")}</h2>${description ? `<p class="subtitle">${esc(description)}</p>` : ""}${questions.map((q) => `<div class="question-preview"><strong><span>${esc(q.text || "Question")}</span>${q.required ? '&nbsp;<span class="required-indicator" aria-hidden="true">*</span><span class="sr-only"> required</span>' : ""}</strong><div class="answer-options">${q.type === "text" ? '<textarea aria-label="Answer preview" disabled></textarea>' : q.options.map((o) => `<label class="answer-option"><input type="${q.type === "multiple" ? "checkbox" : "radio"}" disabled> ${esc(o)}</label>`).join("")}</div></div>`).join("")}</div>`;
}
// The editable draft form with its Save and Preview controls.
export function draftEditorMarkup(limits, review) {
  return `<form id="edit-review" class="form">${reviewFields({ descriptionLimit: limits.max_description_bytes, maxQuestionLabelBytes: limits.max_question_label_bytes, review })}${formError()}<div class="form-actions"><div class="toolbar">${submitButton("save", "Save draft", "Saving…")}${actionButton("preview", "Preview", 'id="preview"', "secondary")}</div><p class="footnote">Changes are saved only when you select Save draft.</p></div></form><div id="preview-area" class="page-section" hidden></div>`;
}
function reviewPayload(fd, questions) {
  return {
    title: fd.get("title"),
    description: fd.get("description"),
    maxResponses: Number(fd.get("maxResponses")),
    opensAt: fd.get("opensAt")
      ? new Date(fd.get("opensAt")).toISOString()
      : null,
    closesAt: fd.get("closesAt")
      ? new Date(fd.get("closesAt")).toISOString()
      : null,
    questions,
  };
}
export async function renderNewReview(isCurrent) {
  if (state.session?.scope !== "full" || !canCreateReviews(state.currentOrg)) {
    go("/");
    return;
  }
  const limits = await api.getLimits();
  if (!isCurrent()) return;
  let createdReview = null;
  // Keep setup local until submission; navigation must not create a draft.
  frame(
    `${head("Create a review", "Set up the basics and the questions. You can keep editing the draft until you publish it.")}<form id="review-setup" class="form">${reviewFields({ descriptionLimit: limits.max_description_bytes, maxQuestionLabelBytes: limits.max_question_label_bytes })}${formError()}<div class="form-actions"><div class="toolbar">${submitButton("create", "Create review", "Creating…")}</div></div></form>`,
    "Create review",
    "form",
  );
  bind("#review-setup", async (fd) => {
    const questions = readReviewQuestions();
    if (!createdReview)
      createdReview = await api.createReview({
        orgId: state.currentOrg.id,
        title: fd.get("title"),
        maxResponses: Number(fd.get("maxResponses")),
      });
    try {
      // Refresh the revision on retries: a timed-out update may have committed.
      if (createdReview.needsRevisionRefresh) {
        const latest = await api.getReview({ reviewId: createdReview.id });
        createdReview.revision = latest.revision;
      }
      await api.updateReview({
        reviewId: createdReview.id,
        expectedRevision: createdReview.revision,
        ...reviewPayload(fd, questions),
      });
    } catch (error) {
      createdReview.needsRevisionRefresh = true;
      document.querySelector("#review-setup .form-error").textContent =
        `Could not save the review setup. Your entries are still here; try again. ${say(error)}`;
      return;
    }
    toast("Review created.", "success");
    go(`/review/${encodeURIComponent(createdReview.id)}/edit`);
  });
  bindFormChecks(document.querySelector("#review-setup"));
  bindQuestionControls(limits);
}
// Wire the draft form: saving, live checks, question controls and preview.
// Returns a function reading the form's current values for change detection.
export function bindDraftEditor(id, limits) {
  const draftValues = () => {
    const form = document.querySelector("#edit-review");
    return form ? JSON.stringify([...new FormData(form)]) : "";
  };
  bind("#edit-review", async (fd) => {
    const questions = readReviewQuestions();
    await api.updateReview({
      reviewId: id,
      expectedRevision: state.review.revision,
      ...reviewPayload(fd, questions),
    });
    toast("Review draft saved.", "success");
    load();
  });
  bindFormChecks(document.querySelector("#edit-review"));
  bindQuestionControls(limits);
  document.querySelector("#preview")?.addEventListener("click", () => {
    const data = new FormData(document.querySelector("#edit-review"));
    const area = document.querySelector("#preview-area");
    area.hidden = false;
    area.innerHTML = `<div class="section-head"><h2 class="section-title" tabindex="-1">Preview</h2></div>${reviewPreview(data.get("title"), data.get("description"), readReviewQuestions())}`;
    const heading = area.querySelector("h2");
    heading.focus({ preventScroll: true });
    heading.scrollIntoView({ block: "center" });
  });
  return draftValues;
}
