// SPDX-License-Identifier: AGPL-3.0-only
import { esc, utf8Length } from "../format.js";
import { enhanceFields } from "./forms.js";
import { icon } from "./icons.js";

export function questionHTML(q = {}, maxLabelBytes) {
  return `<div class="question"><div class="question-top"><strong data-question-number>Question</strong><button class="icon-btn danger-icon" type="button" data-remove aria-label="Remove question">${icon("trash-2")}</button></div><div class="field"><label>Question text</label><input name="qtext" required maxlength="${maxLabelBytes}" data-max-bytes="${maxLabelBytes}" data-limit-label="Question text" value="${esc(q.text)}"></div><div class="inline"><div class="field"><label>Answer type</label><select name="qtype"><option value="text" ${q.type === "text" ? "selected" : ""}>Text</option><option value="single" ${q.type === "single" ? "selected" : ""}>Choose one</option><option value="multiple" ${q.type === "multiple" ? "selected" : ""}>Choose multiple</option></select></div><label class="check question-required"><input name="qrequired" type="checkbox" ${q.required ? "checked" : ""}> Required</label></div><div class="field" data-choices${q.type === "single" || q.type === "multiple" ? "" : " hidden"}><label>Choices <span class="help">(one per line, at least two)</span></label><textarea name="qoptions">${esc((q.options || []).join("\n"))}</textarea></div></div>`;
}
export function reviewQuestionEditor(maxQuestionLabelBytes, questions = []) {
  return `<div class="section-row"><h2 class="section-title">Questions</h2><p id="question-limit" class="help" aria-live="polite"></p></div><div id="questions">${questions.map((question) => questionHTML(question, maxQuestionLabelBytes)).join("")}</div><button type="button" class="button secondary add-question" id="add-question" data-icon="plus">Add question</button>`;
}
export function readReviewQuestions() {
  return [...document.querySelectorAll(".question")].map((question) => {
    const type = question.querySelector("[name=qtype]").value;
    return {
      text: question.querySelector("[name=qtext]").value,
      type,
      required: question.querySelector("[name=qrequired]").checked,
      // Text questions have no choices. Choices typed before switching type
      // stay in the hidden field in case the author switches back.
      options:
        type === "text"
          ? []
          : question
              .querySelector("[name=qoptions]")
              .value.split("\n")
              .map((option) => option.trim())
              .filter(Boolean),
    };
  });
}
export function syncQuestionChoices(question, limits) {
  const isChoice = question.querySelector("[name=qtype]").value !== "text";
  const choices = question.querySelector("[name=qoptions]");
  question.querySelector("[data-choices]").hidden = !isChoice;
  const options = choices.value
    .split("\n")
    .map((option) => option.trim())
    .filter(Boolean);
  let message = "";
  if (isChoice && options.length < 2)
    message = "Add at least two choices, one per line.";
  else if (isChoice && options.length > limits.max_choices)
    message = `Use at most ${limits.max_choices} choices.`;
  else if (
    isChoice &&
    options.some((option) => utf8Length(option) > limits.max_choice_label_bytes)
  )
    message = `Keep each choice within ${limits.max_choice_label_bytes} bytes. Letters outside basic English use up to 4 bytes each.`;
  choices.setCustomValidity(message);
}
export function bindQuestionControls(limits) {
  const list = document.querySelector("#questions");
  const addButton = document.querySelector("#add-question");
  if (!list || !addButton) return;
  const update = () => {
    const questions = [...list.querySelectorAll(".question")];
    addButton.disabled = questions.length >= limits.max_questions;
    document.querySelector("#question-limit").textContent =
      `${questions.length} of ${limits.max_questions} questions`;
    questions.forEach((question, index) => {
      question.querySelector("[data-question-number]").textContent =
        `Question ${index + 1}`;
      question
        .querySelector("[data-remove]")
        .setAttribute("aria-label", `Remove question ${index + 1}`);
      syncQuestionChoices(question, limits);
    });
  };
  update();
  addButton.addEventListener("click", () => {
    if (list.querySelectorAll(".question").length >= limits.max_questions)
      return;
    list.insertAdjacentHTML(
      "beforeend",
      questionHTML(
        { text: "", type: "text", required: false, options: [] },
        limits.max_question_label_bytes,
      ),
    );
    enhanceFields(list.lastElementChild);
    update();
    list.lastElementChild.querySelector("[name=qtext]").focus();
  });
  list.addEventListener("click", (event) => {
    // The click usually lands on the icon inside the button.
    const removeButton = event.target.closest("[data-remove]");
    if (!removeButton) return;
    const question = removeButton.closest(".question");
    const neighbor =
      question.nextElementSibling || question.previousElementSibling;
    question.remove();
    update();
    (neighbor?.querySelector("[name=qtext]") || addButton).focus();
  });
  for (const type of ["input", "change"])
    list.addEventListener(type, (event) => {
      if (event.target.matches("[name=qtype],[name=qoptions]"))
        syncQuestionChoices(event.target.closest(".question"), limits);
    });
}
