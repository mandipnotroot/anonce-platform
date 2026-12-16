// SPDX-License-Identifier: AGPL-3.0-only
import { esc, formatReceiptTime } from "../format.js";

export function receiptHTML(receipt) {
  const acceptedAt = formatReceiptTime(receipt?.accepted_at);
  const acceptedTime =
    acceptedAt === "Acceptance time unavailable"
      ? esc(acceptedAt)
      : `Accepted <time>${esc(acceptedAt)}</time>`;
  return `<section class="notice receipt-notice" aria-labelledby="receipt-heading"><h2 id="receipt-heading" tabindex="-1">Response accepted</h2><p class="receipt-status" role="status">Receipt signature verified</p><p>${acceptedTime}</p><p>Your response was accepted. The signed receipt confirms acceptance, not what your response said.</p><a class="button secondary" href="#/">Back to overview</a></section>`;
}
