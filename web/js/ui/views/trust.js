// SPDX-License-Identifier: AGPL-3.0-only
// Blocking screen shown when the server identity differs from the one pinned
// in this browser on first use.
import {
  acceptTrustAnchor,
  groupFingerprint,
  trustChange,
} from "../../app/session.js";
import { callout } from "../components/cards.js";
import { frame, head } from "../components/frame.js";
import { actionButton, lockControl } from "../components/icons.js";
import { toast } from "../components/toast.js";
import { esc, say } from "../format.js";
import { load } from "../navigation.js";

const REASONS = {
  deployment: "The deployment identifier is different.",
  ca: "The certificate authority is different.",
  "receipt-key-removed":
    "A receipt signing key this browser trusted is no longer offered. The fingerprints below stay the same because they do not cover receipt keys.",
  unreadable: "The identity saved in this browser could not be read.",
};
function fingerprintBlock(label, value) {
  return `<div class="field"><dt class="label">${label}</dt><dd><code class="fingerprint">${value ? esc(groupFingerprint(value)) : "Not available"}</code></dd></div>`;
}
export function trustMarkup(change) {
  const reason = REASONS[change?.reason];
  return `${head("Server identity changed", "")}<section class="card card-stack">${callout("danger", "<strong>Stop and verify before you continue.</strong> This server presents a different identity than the one this browser trusted before. This happens when the service is rebuilt or replaced, and also if someone is impersonating it. Compare the new fingerprint with one your organization published through a separate channel.")}${reason ? `<p id="trust-reason">${esc(reason)}</p>` : ""}<dl class="stack">${fingerprintBlock("Previously trusted", change?.pinned)}${fingerprintBlock("Now presented", change?.served)}</dl><p class="help">Everything is blocked until you decide. Trusting a new identity cannot be undone from this page.</p><p id="trust-error" class="form-error" role="alert"></p><div class="form-actions">${actionButton("retry", "Check again", 'id="trust-retry"', "secondary")}${actionButton("approve", "Trust this new server identity", 'id="trust-accept"')}</div></section>`;
}
export function renderTrustChanged() {
  const change = trustChange();
  frame(trustMarkup(change), "Server identity changed", "form");
  document.querySelector("#trust-retry").onclick = () => load();
  document.querySelector("#trust-accept").onclick = async (event) => {
    const unlock = lockControl(event.currentTarget, "Trusting…");
    try {
      await acceptTrustAnchor(change?.served);
      load();
    } catch (e) {
      // Stay on the blocking screen; the previous pin is unchanged.
      toast(say(e));
      if (
        e?.code === "TRUST_ANCHOR_CHANGED" &&
        trustChange()?.served !== change?.served
      ) {
        // The server presented another identity: show and bind the new one.
        renderTrustChanged();
        return;
      }
      unlock();
      const message = document.querySelector("#trust-error");
      if (message) message.textContent = say(e);
    }
  };
}
