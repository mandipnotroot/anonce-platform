// SPDX-License-Identifier: AGPL-3.0-only
import { esc } from "../format.js";
import { icon } from "./icons.js";

let openDialog = null;
let counter = 0;

// Ask the visitor to confirm a step that cannot be undone, or that discards
// something. Resolves true only when the confirm button is chosen; Escape, the
// Cancel button and a click outside the dialog all resolve false. Focus starts
// on Cancel and returns to the control that opened the dialog.
//   title         what is being decided, as a question
//   message       the consequence, in plain words
//   confirmLabel  the specific action, such as "Close review"
//   confirmIcon   the icon of that action (see ICONS)
//   tone          "danger" for destructive steps, otherwise "primary"
export function confirmDialog({
  title,
  message,
  confirmLabel,
  confirmIcon,
  cancelLabel = "Cancel",
  tone = "primary",
}) {
  // Only one decision is open at a time; a newer question replaces it.
  openDialog?.settle(false);
  const opener = document.activeElement;
  const id = `dialog-${++counter}`;
  const dialog = document.createElement("dialog");
  dialog.className = `dialog dialog-${tone}`;
  dialog.setAttribute("aria-labelledby", `${id}-title`);
  dialog.setAttribute("aria-describedby", `${id}-message`);
  const confirmClass = tone === "danger" ? "button danger" : "button";
  dialog.innerHTML = `<form method="dialog" class="dialog-body"><div class="dialog-head"><span class="dialog-mark" aria-hidden="true">${icon(tone === "danger" ? "warning" : "info")}</span><h2 id="${id}-title">${esc(title)}</h2></div><p class="dialog-message" id="${id}-message">${esc(message)}</p><div class="dialog-actions"><button class="${confirmClass}" type="submit" value="confirm">${icon(confirmIcon)}<span class="button-label">${esc(confirmLabel)}</span></button><button class="button secondary" type="submit" value="cancel" formnovalidate autofocus>${icon("dismiss")}<span class="button-label">${esc(cancelLabel)}</span></button></div></form>`;
  return new Promise((resolve) => {
    let settled = false;
    const settle = (confirmed) => {
      if (settled) return;
      settled = true;
      if (openDialog?.dialog === dialog) openDialog = null;
      if (dialog.open) dialog.close();
      dialog.remove();
      if (opener?.isConnected) opener.focus?.();
      resolve(confirmed);
    };
    dialog.addEventListener("close", () =>
      settle(dialog.returnValue === "confirm"),
    );
    // Clicks on the dim area outside the box land on the dialog itself.
    dialog.addEventListener("click", (event) => {
      if (event.target === dialog) settle(false);
    });
    openDialog = { dialog, settle };
    document.body.appendChild(dialog);
    dialog.showModal();
  });
}
