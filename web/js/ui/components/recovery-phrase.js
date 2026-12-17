// SPDX-License-Identifier: AGPL-3.0-only
import { downloadBlob } from "../dom.js";
import { esc } from "../format.js";
import { state } from "../state.js";
import { confirmDialog } from "./dialog.js";
import { actionButton } from "./icons.js";
import { toast } from "./toast.js";

export function recoveryPhrasePanel(words, prefix = "recovery") {
  return `<div class="word-grid">${words.map((w, i) => `<div class="word"><b>${String(i + 1).padStart(2, "0")}</b>${esc(w)}</div>`).join("")}</div><div class="recovery-actions">${actionButton("copy", "Copy phrase", `id="${prefix}-copy"`, "secondary")}${actionButton("download", "Download .txt", `id="${prefix}-download"`, "secondary")}</div>`;
}
export function bindRecoveryPhraseTools(words, prefix = "recovery") {
  const phraseText = words.join(" ");
  const copyButton = document.querySelector(`#${prefix}-copy`);
  const downloadButton = document.querySelector(`#${prefix}-download`);
  copyButton.onclick = async () => {
    if (!copyButton.isConnected || state.phrase !== words) return;
    try {
      await navigator.clipboard.writeText(phraseText);
      if (copyButton.isConnected && state.phrase === words)
        toast("Recovery phrase copied.", "success");
    } catch {
      if (copyButton.isConnected && state.phrase === words)
        toast(
          "Could not copy recovery phrase. Select and copy the words above.",
        );
    }
  };
  downloadButton.onclick = () => {
    if (!downloadButton.isConnected || state.phrase !== words) return;
    const blob = new Blob([`${phraseText}\n`], {
      type: "text/plain;charset=utf-8",
    });
    downloadBlob(blob, "anonce-recovery-phrase.txt");
    toast("Recovery phrase download started.", "success");
  };
}
// Leaving a page that shows an unsaved phrase needs explicit confirmation. The
// phrase is dropped only after the visitor chooses to discard it; a closed
// dialog or Escape keeps it on screen.
export async function protectRecoveryPhrase() {
  if (!state.phrase) {
    state.acknowledgedPhraseHash = location.hash;
    return true;
  }
  const discard = await confirmDialog({
    title: "Leave without saving your recovery phrase?",
    message:
      "You have not confirmed saving your new recovery phrase. Discarding it without a saved copy may prevent account recovery.",
    confirmLabel: "Discard phrase",
    confirmIcon: "remove",
    cancelLabel: "Keep phrase visible",
    tone: "danger",
  });
  if (discard) {
    state.phrase = null;
    state.acknowledgedPhraseHash = location.hash;
    return true;
  }
  return false;
}
export function warnBeforeUnload(event) {
  if (!state.phrase) return;
  event.preventDefault();
  event.returnValue = "";
}
