// SPDX-License-Identifier: AGPL-3.0-only
import * as api from "../../app/index.js";
import { callout, emptyCard, errorCard } from "../components/cards.js";
import { frame, head } from "../components/frame.js";
import { bind, formError, showFormError } from "../components/forms.js";
import {
  actionButton,
  icon,
  linkButton,
  submitButton,
} from "../components/icons.js";
import { receiptHTML } from "../components/receipt.js";
import { toast } from "../components/toast.js";
import { esc, say } from "../format.js";

const REQUIRED_MARK =
  '&nbsp;<span class="required-indicator" aria-hidden="true">*</span><span class="sr-only"> required</span>';

function answerControls(q, i) {
  if (q.type === "text")
    return `<textarea id="answer-${i}" name="q-${i}" aria-label="${esc(q.text)}" ${q.required ? "required" : ""}></textarea>`;
  const inputType = q.type === "multiple" ? "checkbox" : "radio";
  const options = (q.options || [])
    .map(
      (o, j) =>
        `<label class="answer-option"><input name="q-${i}" type="${inputType}" value="${esc(o)}" ${q.required && q.type === "single" && j === 0 ? "required" : ""}${q.required && q.type === "multiple" ? ` aria-describedby="q-error-${i}"` : ""}> ${esc(o)}</label>`,
    )
    .join("");
  return (
    options +
    (q.required && q.type === "multiple"
      ? `<p class="form-error" id="q-error-${i}" role="alert"></p>`
      : "")
  );
}
// What each party can and cannot see, in plain words. Stays closed by default;
// the open-review limit and the tip about identifying details stay visible.
const VISIBILITY_HELP = `<details class="disclosure"><summary>${icon("info", "disclosure-lead")}<span>Who can see what?</span>${icon("expand", "disclosure-chevron")}</summary><div class="disclosure-body"><p>Your response is sent without account credentials after your account is given permission to respond.</p><ul><li><strong>Review creator:</strong> sees your answers and the day they were accepted, not your name or email. While the review is open they can read answers and see new ones arrive.</li><li><strong>Server operator:</strong> can see that your account requested permission to respond, but not your answers, as long as the app they serve has not been altered. They may also see network addresses and timing, which can help link your activity to a response. Once a review closes, the records of who asked to respond are deleted; copies in backups or logs outside Anonce may remain.</li><li><strong>Keep in mind:</strong> your writing style, personal details or being in a very small group can still identify you. Anonce cannot prevent network or timing correlation, so it does not make you untraceable.</li></ul></div></details>`;
function respondMarkup(r, questions) {
  return `<section class="card card-stack response-card"><div><p class="eyebrow">Anonymous feedback</p><h1>${esc(r.title || "Share your thoughts")}</h1>${r.description ? `<p class="subtitle">${esc(r.description)}</p>` : ""}</div><form id="respond" class="response-form">${callout("info", "<p>You can respond only while the review is open and within its response limit.</p><p>Do not include details that could identify you.</p>")}${VISIBILITY_HELP}${questions.map((q, i) => `<fieldset class="question-preview answer-group"><legend class="label">${esc(q.text)}${q.required ? REQUIRED_MARK : ""}</legend><div class="answer-options">${answerControls(q, i)}</div></fieldset>`).join("")}${formError()}<div class="form-actions">${submitButton("send", "Send response", "Sending…")}</div></form><div id="receipt"></div></section>`;
}
// A required "choose multiple" group has no native required rule, so its
// validity is reported by hand.
function bindGroupValidation(questions) {
  const reportGroupValidity = (name) => {
    const group = [
      ...document.querySelectorAll(`#respond input[name="${name}"]`),
    ];
    const valid = group.some((x) => x.checked);
    group[0]?.setCustomValidity(valid ? "" : "Choose at least one answer.");
    group.forEach((x) => x.setAttribute("aria-invalid", String(!valid)));
    const message = document.querySelector(
      `#q-error-${name.replace("q-", "")}`,
    );
    if (message)
      message.textContent = valid ? "" : "Choose at least one answer.";
  };
  document
    .querySelectorAll("#respond input[type=checkbox]")
    .forEach((input) =>
      input.addEventListener("change", () => reportGroupValidity(input.name)),
    );
  document.querySelector("#respond").addEventListener("submit", (e) => {
    for (const q of questions) {
      if (q.required && q.type === "multiple")
        reportGroupValidity(`q-${questions.indexOf(q)}`);
    }
    if (!e.currentTarget.reportValidity()) {
      e.preventDefault();
      e.stopImmediatePropagation();
    }
  });
}
function showReceipt(box, receipt) {
  document.querySelector("#respond").hidden = true;
  box.innerHTML = receiptHTML(receipt);
  document.querySelector("#receipt-heading")?.focus();
}
function showLimitReached(box) {
  document.querySelector("#respond").hidden = true;
  box.innerHTML = callout(
    "warning",
    '<p id="response-limit" role="status" tabindex="-1">You’ve reached the response limit for this review.</p>',
  );
  document.querySelector("#response-limit")?.focus();
}
// The response is still being processed: offer a status check.
function showPending(box, pendingId, isCurrent) {
  box.innerHTML = callout(
    "info",
    `<p>Your response is still processing. You can return to this signed-in browser later and check its status.</p><p>${actionButton("retry", "Check status", 'id="retry"', "secondary")} <span id="pending-state" role="status"></span></p>`,
  );
  document.querySelector("#respond").hidden = true;
  document.querySelector("#retry").onclick = async () => {
    const btn = document.querySelector("#retry"),
      status = document.querySelector("#pending-state");
    btn.disabled = true;
    try {
      let x = await api.lookupReceipt({ pendingId });
      if (!isCurrent()) return;
      if (x.status === "limit_reached") {
        showLimitReached(box);
        return;
      }
      if (x.status === "closed") {
        status.textContent = "This review closed before the response was sent.";
        return;
      }
      if (x.status !== "accepted") x = await api.submitResponse({ pendingId });
      if (!isCurrent()) return;
      if (x.status === "limit_reached") {
        showLimitReached(box);
        return;
      }
      if (x.status === "closed") {
        status.textContent = "This review closed before the response was sent.";
        return;
      }
      if (x.status === "accepted") {
        box.innerHTML = receiptHTML(x.receipt);
        document.querySelector("#receipt-heading")?.focus();
      } else
        status.textContent = "Still processing. You can check again shortly.";
    } catch (e) {
      if (isCurrent()) toast(say(e));
    } finally {
      if (isCurrent() && document.querySelector("#retry"))
        document.querySelector("#retry").disabled = false;
    }
  };
}
// The whole encrypted response has a size limit. The crypto layer measures it
// exactly and reports the code with the size and limit; say so in plain words
// and keep what was typed.
export function responseTooLargeMessage(error) {
  const over = error.size - error.limit;
  const detail =
    Number.isFinite(over) && over > 0
      ? ` Your answers are ${over.toLocaleString("en-US")} bytes over the limit of ${error.limit.toLocaleString("en-US")} bytes.`
      : "";
  return `Your answers are too long to send.${detail} Shorten them and try again. Letters outside basic English use up to 4 bytes each.`;
}
function showResponseTooLarge(error) {
  const form = document.querySelector("#respond");
  const message = form.querySelector(":scope > .form-error");
  message.textContent = responseTooLargeMessage(error);
  const clear = () => {
    message.textContent = "";
    form.removeEventListener("input", clear);
  };
  form.addEventListener("input", clear);
  const longest = [...form.querySelectorAll("textarea")].sort(
    (a, b) => b.value.length - a.value.length,
  )[0];
  if (longest) longest.focus();
  else {
    message.tabIndex = -1;
    message.focus();
  }
}
function bindResponseSubmit(id, questions, isCurrent) {
  bind("#respond", async (fd) => {
    const answers = questions.map((q, i) => ({
      questionId: q.id,
      index: i,
      value: q.type === "multiple" ? fd.getAll(`q-${i}`) : fd.get(`q-${i}`),
    }));
    let p, result;
    try {
      p = await api.prepareResponse({
        reviewId: id,
        answers,
      });
      if (!isCurrent()) return;
      result = await api.submitResponse({ pendingId: p.pendingId });
      if (!isCurrent()) return;
    } catch (e) {
      if (!isCurrent()) return;
      if (e?.code === "RESPONSE_TOO_LARGE") showResponseTooLarge(e);
      else showFormError(document.querySelector("#respond"), say(e));
      return;
    }
    const box = document.querySelector("#receipt");
    if (result.status === "limit_reached") showLimitReached(box);
    else if (result.status === "closed")
      box.innerHTML = callout(
        "warning",
        "<p>This review closed before your response could be sent.</p>",
        'role="status"',
      );
    else if (result.status === "pending")
      showPending(box, result.pendingId || p.pendingId, isCurrent);
    else showReceipt(box, result.receipt);
  });
}
export async function renderRespond(id, isCurrent) {
  let r;
  try {
    r = await api.getReview({ reviewId: id });
  } catch (e) {
    if (!isCurrent()) return;
    frame(
      `${head("Respond", "")}${errorCard("This review is unavailable", "We couldn’t load this review. Try again shortly.")}`,
      "Respond",
      "form",
    );
    toast(say(e));
    return;
  }
  if (!isCurrent()) return;
  if (r.contentState === "locked" || !Array.isArray(r.questions)) {
    frame(
      `${head("Respond", "")}${emptyCard(
        "This review could not be opened",
        "Its content is locked or could not be verified for your membership.",
        linkButton("back", "Back to overview", ""),
        "warning",
      )}`,
      "Respond",
      "form",
    );
    return;
  }
  const questions = r.questions || [];
  frame(respondMarkup(r, questions), "Respond", "form");
  bindGroupValidation(questions);
  bindResponseSubmit(id, questions, isCurrent);
}
