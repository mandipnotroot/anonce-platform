// SPDX-License-Identifier: AGPL-3.0-only
import { downloadBlob } from "../dom.js";
import { esc } from "../format.js";
import { state } from "../state.js";
import { toast } from "./toast.js";

export function recoveryPhrasePanel(words, prefix = "recovery") {
  return `<div class="word-grid">${words.map((w, i) => `<div class="word"><b>${String(i + 1).padStart(2, "0")}</b>${esc(w)}</div>`).join("")}</div><div class="recovery-actions"><button id="${prefix}-copy" class="button secondary" data-icon="copy" type="button">Copy phrase</button><button id="${prefix}-download" class="button secondary" data-icon="download" type="button">Download .txt</button></div>`;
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
// Leaving a page that shows an unsaved phrase needs explicit confirmation.
export function protectRecoveryPhrase() {
  if (!state.phrase) {
    state.acknowledgedPhraseHash = location.hash;
    return true;
  }
  const discard = window.confirm(
    "You have not confirmed saving your new recovery phrase. Discarding it without a saved copy may prevent account recovery. Choose Cancel to keep it visible, or OK to discard it.",
  );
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
