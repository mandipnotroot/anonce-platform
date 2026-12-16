// SPDX-License-Identifier: AGPL-3.0-only
import * as api from "../../app/index.js";
import { emptyCard, errorCard } from "../components/cards.js";
import {
  lockControl,
  renderButtonIcons,
  retryButton,
} from "../components/icons.js";
import { toast } from "../components/toast.js";
import { downloadBlob } from "../dom.js";
import { esc, formatReceiptTime, say } from "../format.js";

const LOAD_MORE =
  '<button class="button secondary load-more" id="load-more-responses">Load more responses</button>';

function answerText(value) {
  return value === undefined || value === null || value.length === 0
    ? "No answer"
    : esc(Array.isArray(value) ? value.join(", ") : value);
}
function responseCard(item, index, questions) {
  const answers = item.answers || [];
  const body =
    item.status === "invalid"
      ? '<p class="alert alert-danger" role="status">This response could not be decrypted or validated.</p>'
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
  return `<article class="card form-card response-content-card"><div class="question-top"><strong>Response ${index + 1}</strong><span class="help">${item.acceptedAt ? esc(formatReceiptTime(item.acceptedAt)) : ""}</span></div>${body}${extra}</article>`;
}
export function renderResponseResults(result, error, r) {
  if (error)
    return errorCard(
      "Could not load responses",
      "Try again shortly.",
      retryButton('id="retry-responses"'),
    );
  const items = Array.isArray(result.items) ? result.items : [],
    questions = r.questions || [];
  if (!items.length)
    return `${emptyCard("No responses yet", r.status === "draft" ? "Publish this review to start collecting responses." : "Accepted responses will appear here.")}${result.next ? LOAD_MORE : ""}`;
  return `<div class="section-row"><div><h2 class="section-title" id="responses-heading" tabindex="-1">Responses</h2><p class="subtitle">${items.length} ${items.length === 1 ? "response" : "responses"} loaded${result.next ? ". More responses are available." : ""}</p></div><div class="toolbar export-toolbar"><button class="button secondary small" data-icon="download" id="export-json">Export JSON</button><button class="button secondary small" data-icon="download" id="export-csv">Export CSV</button></div></div><div class="review-list">${items.map((item, index) => responseCard(item, index, questions)).join("")}</div>${result.next ? LOAD_MORE : ""}`;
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
      renderButtonIcons(panel);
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
