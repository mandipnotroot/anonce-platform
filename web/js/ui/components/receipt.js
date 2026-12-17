// SPDX-License-Identifier: AGPL-3.0-only
import { esc, formatReceiptDate } from "../format.js";
import { callout } from "./cards.js";
import { linkButton } from "./icons.js";

export function receiptHTML(receipt) {
  const acceptedAt = formatReceiptDate(receipt?.accepted_at);
  const acceptedTime =
    acceptedAt === "Acceptance date unavailable"
      ? esc(acceptedAt)
      : `Accepted on <time>${esc(acceptedAt)}</time>`;
  return `<section aria-labelledby="receipt-heading">${callout("success", `<h2 id="receipt-heading" tabindex="-1">Response accepted</h2><p class="receipt-status" role="status">Receipt signature verified</p><p>${acceptedTime}</p><p>Your response was accepted. The signed receipt confirms acceptance, not what your response said.</p>${linkButton("back", "Back to overview", "", "secondary")}`)}</section>`;
}
