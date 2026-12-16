// SPDX-License-Identifier: AGPL-3.0-only
import { root } from "../dom.js";
import { say, utf8Length } from "../format.js";
import { state } from "../state.js";
import { setButtonText } from "./icons.js";
import { toast } from "./toast.js";

// Associate labels with controls and mark required fields. Also used for
// markup inserted after the initial page render, such as new questions.
export function enhanceFields(scope = root) {
  scope.querySelectorAll("label:not([for])").forEach((label) => {
    if (label.querySelector("input,select,textarea")) return;
    const control = label.nextElementSibling?.matches("input,select,textarea")
      ? label.nextElementSibling
      : label.parentElement?.querySelector("input,select,textarea");
    if (!control) return;
    if (!control.id)
      control.id = `field-${Math.random().toString(36).slice(2)}`;
    label.htmlFor = control.id;
  });
  scope.querySelectorAll(".field label").forEach((label) => {
    if (!label.control?.required || label.querySelector(".required-indicator"))
      return;
    const marker = document.createElement("span");
    marker.className = "required-indicator";
    marker.setAttribute("aria-hidden", "true");
    marker.textContent = " *";
    label.appendChild(marker);
    const accessibleMarker = document.createElement("span");
    accessibleMarker.className = "sr-only";
    accessibleMarker.textContent = " required";
    label.appendChild(accessibleMarker);
  });
}
// Keep a toggle's expanded state in sync with the form it shows or hides.
export function bindDisclosure(toggleSelector, areaSelector) {
  const toggle = document.querySelector(toggleSelector);
  const area = document.querySelector(areaSelector);
  if (!toggle || !area) return;
  toggle.setAttribute("aria-controls", area.id);
  toggle.setAttribute("aria-expanded", "false");
  toggle.addEventListener("click", () => {
    const opening = area.hidden;
    area.hidden = !opening;
    toggle.setAttribute("aria-expanded", String(opening));
    if (opening) area.querySelector("input,select,textarea")?.focus();
  });
}
export function formError(roleAlert = false) {
  return `<p class="form-error"${roleAlert ? ' role="alert"' : ""}></p>`;
}
export function bind(form, fn) {
  document.querySelector(form)?.addEventListener("submit", async (e) => {
    e.preventDefault();
    const form = e.currentTarget;
    if (state.busy) return;
    state.busy = true;
    let b = form.querySelector("[type=submit]");
    if (b) {
      b.disabled = true;
      b.dataset.old = b.textContent;
      setButtonText(b, b.dataset.busy || "Please wait…");
    }
    try {
      await fn(new FormData(form), form);
    } catch (err) {
      toast(say(err));
    } finally {
      state.busy = false;
      if (b) {
        b.disabled = false;
        setButtonText(b, b.dataset.old);
      }
    }
  });
}
// maxlength counts UTF-16 units, which never exceed UTF-8 bytes, so it only
// stops oversized pastes. The protocol limits are in bytes: report the real
// size so the author knows how much to cut.
export function checkByteLimit(field) {
  const max = Number(field.dataset.maxBytes);
  const used = utf8Length(field.value);
  field.setCustomValidity(
    used > max
      ? `${field.dataset.limitLabel} is ${used} bytes; the limit is ${max}. Letters outside basic English use up to 4 bytes each. Shorten the text.`
      : "",
  );
}
export function checkSchedule(form) {
  const { opensAt, closesAt } = form.elements;
  closesAt.setCustomValidity(
    opensAt.value && closesAt.value && closesAt.value <= opensAt.value
      ? "Closing time must be after opening time."
      : "",
  );
}
// Fields added later, such as new questions, are covered by the delegated
// listener; fields already on the page are checked once here.
export function bindFormChecks(form) {
  if (!form) return;
  form.querySelectorAll("[data-max-bytes]").forEach(checkByteLimit);
  form.addEventListener("input", (event) => {
    if (event.target.matches("[data-max-bytes]")) checkByteLimit(event.target);
  });
  if (!form.elements.opensAt) return;
  checkSchedule(form);
  form.addEventListener("input", (event) => {
    if (event.target.matches("[name=opensAt],[name=closesAt]"))
      checkSchedule(form);
  });
}
