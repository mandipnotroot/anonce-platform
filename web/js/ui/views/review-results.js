// SPDX-License-Identifier: AGPL-3.0-only
import * as api from "../../app/index.js";
import { callout, emptyCard, errorCard } from "../components/cards.js";
import { actionButton, lockControl, retryButton } from "../components/icons.js";
import { toast } from "../components/toast.js";
import { downloadBlob } from "../dom.js";
import { esc, formatReceiptDate, say } from "../format.js";

const LOAD_MORE = actionButton(
  "loadMore",
  "Load more responses",
  'id="load-more-responses"',
  "secondary load-more",
);

function answerText(value) {
  return value === undefined || value === null || value.length === 0
    ? "No answer"
    : esc(Array.isArray(value) ? value.join(", ") : value);
}
function responseCard(item, index, questions) {
  const answers = item.answers || [];
  const notice = {
    invalid: ["danger", "This response could not be decrypted or validated."],
    superseded: [
      "warning",
      "This response was submitted under a superseded publication of this review and cannot be decrypted.",
    ],
    duplicate: [
      "warning",
      "Duplicate of an earlier response (same authorization or content). It is not counted.",
    ],
  }[item.status];
  const body = notice
    ? callout(notice[0], notice[1], 'role="status"')
    : questions
        .map((q) => {
          const answer = answers.find((a) => a.questionId === q.id);
          return `<div class="question-preview"><strong>${esc(q.text || "Question")}</strong><p class="answer-copy">${answerText(answer?.value)}</p></div>`;
        })
        .join("");
  const extra = answers
    .filter((a) => !questions.some((q) => q.id === a.questionId))
    .map(
      (a) =>
        `<div class="question-preview"><strong>Answer</strong><p class="answer-copy">${esc(Array.isArray(a.value) ? a.value.join(", ") : (a.value ?? ""))}</p></div>`,
    )
    .join("");
  return `<article class="card card-stack"><div class="question-top"><strong>Response ${index + 1}</strong><span class="help">${item.acceptedAt ? esc(formatReceiptDate(item.acceptedAt)) : ""}</span></div>${body}${extra}</article>`;
}
export function renderResponseResults(result, error, r) {
  if (error)
    return errorCard(
      "Could not load responses",
      "Try again shortly.",
      retryButton('id="retry-responses"'),
    );
  const items = Array.isArray(result.items) ? result.items : [],
    counted = items.filter((item) => item.status !== "duplicate").length,
    questions = r.questions || [];
  if (!items.length)
    return `${emptyCard("No responses yet", r.status === "draft" ? "Publish this review to start collecting responses." : "Accepted responses will appear here.", "", "responses")}${result.next ? LOAD_MORE : ""}`;
  return `<div class="section-head"><div><h2 class="section-title" id="responses-heading" tabindex="-1">Responses</h2><p class="subtitle">${counted} ${counted === 1 ? "response" : "responses"} loaded${result.next ? ". More responses are available." : ""}</p></div><div class="toolbar">${actionButton("download", "Export JSON", 'id="export-json"', "secondary small")}${actionButton("download", "Export CSV", 'id="export-csv"', "secondary small")}</div></div><div class="stack">${items.map((item, index) => responseCard(item, index, questions)).join("")}</div>${result.next ? LOAD_MORE : ""}`;
}
export function bindResponseExports(id, isCurrent) {
  for (const [fmt, idbtn] of [
    ["json", "export-json"],
    ["csv", "export-csv"],
  ])
    document
      .querySelector("#" + idbtn)
      ?.addEventListener("click", async (event) => {
        const unlock = lockControl(event.currentTarget, "Preparing…");
        try {
          const f = await api.exportResponses({ reviewId: id, format: fmt });
          if (!isCurrent()) return;
          downloadBlob(f.blob, f.filename);
          toast(`${fmt.toUpperCase()} export download started.`, "success");
        } catch (e) {
          if (isCurrent()) toast(say(e));
        } finally {
          unlock();
        }
      });
}
// The "Load more responses" handler for one rendered results panel. Pages
// accumulate in the panel's own result; a replaced page is left alone.
export function createLoadMoreResponses({ id, review, result, isCurrent }) {
  let loaded = result;
  const loadMoreResponses = async (event) => {
    const unlock = lockControl(event.currentTarget, "Loading…");
    try {
      const page = await api.listResponses({
        reviewId: id,
        after: loaded.next,
      });
      if (!isCurrent()) return;
      loaded = {
        items: [...loaded.items, ...page.items],
        next: page.next,
      };
      const panel = document.querySelector("#response-results");
      panel.innerHTML = renderResponseResults(loaded, "", review);
      bindResponseExports(id, isCurrent);
      const more = panel.querySelector("#load-more-responses");
      more?.addEventListener("click", loadMoreResponses);
      // The pressed button was replaced: keep keyboard focus in the panel.
      (more || panel.querySelector("#responses-heading") || panel).focus();
    } catch (e) {
      if (!isCurrent()) return;
      toast(say(e));
      unlock();
    }
  };
  return loadMoreResponses;
}
export function bindResponseResults({
  id,
  review,
  result,
  error,
  isCurrent,
  retry,
}) {
  if (error) toast(error);
  document.querySelector("#retry-responses")?.addEventListener("click", retry);
  document
    .querySelector("#load-more-responses")
    ?.addEventListener(
      "click",
      createLoadMoreResponses({ id, review, result, isCurrent }),
    );
  bindResponseExports(id, isCurrent);
}
