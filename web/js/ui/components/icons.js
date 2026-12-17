// SPDX-License-Identifier: AGPL-3.0-only
import { esc } from "../format.js";

// Icon rule:
//  - One meaning, one icon: every icon is named here by what it means, and no
//    two meanings share a drawing. Screens ask for a meaning, never a file.
//  - The same action looks the same everywhere: same icon, same label, same
//    variant (primary for the page's main action and form submits, secondary
//    for row actions, danger only to confirm a destructive step) and the same
//    place (the primary action comes first).
//  - A button with a text label carries its icon before the label. Icon-only
//    controls exist only where the meaning is unmistakable (dismiss, show or
//    hide a password) and always have an accessible name and tooltip.
//  - Icons name a destination (navigation), an action (buttons), a state
//    (status badges, empty and error states) or the kind of a message
//    (callouts, notifications, dialogs). Headings, statistic labels and form
//    section titles carry no icon: the text names them.
//  - Icons are decoration for sighted users; the label carries the meaning.
// Drawings come from the sprite at assets/icons.svg and take the text color.
export const ICONS = Object.freeze({
  // Places
  overview: "house",
  organization: "building-2",
  account: "user-round",
  members: "users",
  reviews: "clipboard-list",
  responses: "inbox",
  // Actions
  create: "plus",
  addPerson: "user-plus",
  inviteLink: "link-2",
  edit: "pencil",
  save: "save",
  preview: "eye",
  hide: "eye-off",
  publish: "megaphone",
  close: "lock",
  respond: "message-square",
  send: "send",
  switchOrganization: "arrow-left-right",
  signIn: "log-in",
  signOut: "log-out",
  password: "key-round",
  recovery: "life-buoy",
  copy: "copy",
  download: "download",
  retry: "rotate-cw",
  approve: "check",
  revoke: "user-x",
  remove: "trash-2",
  back: "arrow-left",
  continue: "arrow-right",
  loadMore: "chevrons-down",
  external: "external-link",
  dismiss: "x",
  expand: "chevron-down",
  // Messages and states
  info: "info",
  warning: "triangle-alert",
  success: "circle-check",
  pending: "clock",
  revoked: "ban",
  neutral: "circle",
});
export const SPRITE_URL = "./assets/icons.svg";

export function icon(meaning, extraClass = "") {
  const id = ICONS[meaning];
  return id
    ? `<svg class="icon${extraClass ? ` ${extraClass}` : ""}" aria-hidden="true" focusable="false"><use href="${SPRITE_URL}#${id}"></use></svg>`
    : "";
}
function labelled(meaning, label) {
  return `${icon(meaning)}<span class="button-label">${esc(label)}</span>`;
}
// A button that runs an action on this page.
export function actionButton(meaning, label, attributes = "", variant = "") {
  return `<button class="button${variant ? ` ${variant}` : ""}" type="button" ${attributes}>${labelled(meaning, label)}</button>`;
}
// A form submit button. data-busy names the label shown while it works.
export function submitButton(meaning, label, busyLabel, variant = "") {
  return `<button class="button${variant ? ` ${variant}` : ""}" type="submit" data-busy="${esc(busyLabel)}">${labelled(meaning, label)}</button>`;
}
// A link that looks like a button; href is a route without the leading "#/".
export function linkButton(meaning, label, href, variant = "") {
  return `<a class="button${variant ? ` ${variant}` : ""}" href="#/${href}">${labelled(meaning, label)}</a>`;
}
// An icon-only control. The name is also the tooltip.
export function iconButton(meaning, name, attributes = "") {
  return `<button class="icon-button" type="button" aria-label="${esc(name)}" title="${esc(name)}" ${attributes}>${icon(meaning)}</button>`;
}
export function retryButton(attributes = "data-retry") {
  return actionButton("retry", "Try again", attributes, "secondary");
}
function labelOf(control) {
  return control.querySelector(".button-label") || control;
}
export function setButtonText(control, text) {
  labelOf(control).textContent = text;
}
// Disable a control while its request runs so repeated activation cannot send
// it twice. Call the returned function to restore the control after a failure
// or after an action that leaves the page in place.
export function lockControl(control, busyText) {
  const idleText = labelOf(control).textContent.trim();
  control.disabled = true;
  if (busyText) setButtonText(control, busyText);
  return () => {
    if (!control.isConnected) return;
    control.disabled = false;
    if (busyText) setButtonText(control, idleText);
  };
}
