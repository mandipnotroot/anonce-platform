// SPDX-License-Identifier: AGPL-3.0-only
import { root } from "../dom.js";
import { esc } from "../format.js";

// Image "error" events do not bubble; main.js registers this in the capture
// phase. Hide a broken icon rather than showing its missing-image glyph,
// keeping the space it already reserves so surrounding text does not shift.
export function hideBrokenIcon(event) {
  const target = event.target;
  if (target instanceof HTMLImageElement && target.classList.contains("icon"))
    target.classList.add("icon-failed");
}
export function icon(name) {
  return `<img class="icon" src="./assets/icons/${name}.svg" alt="" aria-hidden="true">`;
}
export function renderButtonIcons(scope = root) {
  scope.querySelectorAll(".button[data-icon]").forEach((control) => {
    if (control.querySelector(".icon")) return;
    control.insertAdjacentHTML("afterbegin", icon(control.dataset.icon));
  });
}
export function setButtonText(control, text) {
  const existing = control.querySelector(".icon");
  const name = control.dataset.icon;
  control.textContent = text;
  if (name) control.insertAdjacentHTML("afterbegin", icon(name));
  else if (existing) control.prepend(existing);
}
// Disable a control while its request runs so repeated activation cannot send
// it twice. Call the returned function to restore the control after a failure
// or after an action that leaves the page in place.
export function lockControl(control, busyText) {
  const idleText = control.textContent.trim();
  control.disabled = true;
  if (busyText) setButtonText(control, busyText);
  return () => {
    if (!control.isConnected) return;
    control.disabled = false;
    if (busyText) setButtonText(control, idleText);
  };
}
export function button(label, href, cls = "", iconName = "") {
  const actionIcon = iconName ? ` data-icon="${esc(iconName)}"` : "";
  return `<a class="button ${cls}"${actionIcon} href="#/${href}">${esc(label)}</a>`;
}
export function retryButton(attributes = "data-retry") {
  return `<button class="button secondary" type="button" ${attributes} data-icon="rotate-cw">Try again</button>`;
}
