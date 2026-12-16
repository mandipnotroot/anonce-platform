// SPDX-License-Identifier: AGPL-3.0-only
import * as api from "../../app/index.js";
import { frame, head } from "../components/frame.js";
import { bind, bindFormChecks, formError } from "../components/forms.js";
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

export function reviewFields({
  descriptionLimit,
  maxQuestionLabelBytes,
  review = null,
}) {
  const questions = review?.questions || [];
  return `<div class="field"><label>Title</label><input name="title" required maxlength="${api.MAX_TITLE_BYTES}" data-max-bytes="${api.MAX_TITLE_BYTES}" data-limit-label="Title" ${review ? `value="${esc(review.title)}"` : 'placeholder="What would you like to learn?"'}></div><div class="field"><label>Description</label><textarea name="description" data-max-bytes="${descriptionLimit}" data-limit-label="Description" maxlength="${descriptionLimit}">${review ? esc(review.description) : ""}</textarea><p class="help">Optional. Everyone who responds sees it.</p></div><div class="field"><label>Responses per member</label><input name="maxResponses" type="number" min="1" max="100" value="${review ? esc(review.maxResponses || 1) : "1"}" required><p class="help">How many times each member can respond, from 1 to 100.</p></div><div class="inline"><div class="field"><label>Opens</label><input type="datetime-local" name="opensAt" value="${review ? dt(review.opensAt) : ""}"><p class="help">Optional. Leave blank to open when published.</p></div><div class="field"><label>Closes</label><input type="datetime-local" name="closesAt" value="${review ? dt(review.closesAt) : ""}"><p class="help">Optional. Leave blank to stay open until you close it.</p></div></div>${reviewQuestionEditor(maxQuestionLabelBytes, questions)}`;
}
export function reviewPreview(title, description, questions) {
  return `<div class="card response-card"><h2>${esc(title || "Untitled review")}</h2>${description ? `<p class="subtitle">${esc(description)}</p>` : ""}${questions.map((q) => `<div class="question-preview"><strong><span>${esc(q.text || "Question")}</span>${q.required ? '&nbsp;<span class="required-indicator" aria-hidden="true">*</span><span class="sr-only"> required</span>' : ""}</strong><div class="answer-options">${q.type === "text" ? '<textarea aria-label="Answer preview" disabled></textarea>' : q.options.map((o) => `<label class="answer-option"><input type="${q.type === "multiple" ? "checkbox" : "radio"}" disabled> ${esc(o)}</label>`).join("")}</div></div>`).join("")}</div>`;
}
// The editable draft form with its Save and Preview controls.
export function draftEditorMarkup(limits, review) {
  return `<section class="card form-card"><form id="edit-review">${reviewFields({ descriptionLimit: limits.max_description_bytes, maxQuestionLabelBytes: limits.max_question_label_bytes, review })}${formError()}<div class="form-actions"><div class="toolbar"><button class="button" type="submit" data-busy="Saving…">Save draft</button><button class="button secondary" type="button" id="preview">Preview</button></div><p class="footnote">Changes are saved only when you select Save draft.</p></div></form></section><div id="preview-area"></div>`;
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
    `${head("Create a review", "")}<section class="card form-card"><form id="review-setup">${reviewFields({ descriptionLimit: limits.max_description_bytes, maxQuestionLabelBytes: limits.max_question_label_bytes })}${formError(true)}<div class="toolbar"><button class="button" type="submit" data-busy="Creating…">Create review</button></div></form></section>`,
    "Create review",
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
    area.innerHTML = `<div class="section-row"><h2 class="section-title" tabindex="-1">Preview</h2></div>${reviewPreview(data.get("title"), data.get("description"), readReviewQuestions())}`;
    const heading = area.querySelector("h2");
    heading.focus({ preventScroll: true });
    heading.scrollIntoView({ block: "center" });
  });
  return draftValues;
}
