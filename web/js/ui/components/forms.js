// SPDX-License-Identifier: AGPL-3.0-only
import { root } from "../dom.js";
import { esc, say, utf8Length } from "../format.js";
import { state } from "../state.js";
import { ICONS, SPRITE_URL, icon, iconButton, setButtonText } from "./icons.js";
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
// Toggles that each show one panel. Opening a panel closes the others, so only
// one form of a group is open at a time. Each toggle keeps aria-expanded in
// sync with its panel.
export function bindDisclosureGroup(pairs) {
  const entries = pairs
    .map(([toggleSelector, areaSelector]) => ({
      toggle: document.querySelector(toggleSelector),
      area: document.querySelector(areaSelector),
    }))
    .filter(({ toggle, area }) => toggle && area);
  const show = (entry, visible) => {
    entry.area.hidden = !visible;
    entry.toggle.setAttribute("aria-expanded", String(visible));
  };
  for (const entry of entries) {
    entry.toggle.setAttribute("aria-controls", entry.area.id);
    show(entry, !entry.area.hidden);
    entry.toggle.addEventListener("click", () => {
      const opening = entry.area.hidden;
      for (const other of entries) show(other, other === entry && opening);
      if (opening) entry.area.querySelector("input,select,textarea")?.focus();
    });
  }
}
export function bindDisclosure(toggleSelector, areaSelector) {
  bindDisclosureGroup([[toggleSelector, areaSelector]]);
}
// The place where a form reports a failed submit. It is announced as soon as
// text is put in it.
export function formError(id = "") {
  return `<p class="form-error" data-form-error role="alert"${id ? ` id="${id}"` : ""}></p>`;
}
export function reportError(target, message) {
  target.textContent = message;
  target.scrollIntoView?.({ block: "nearest" });
}
export function showFormError(form, message) {
  const target = form.querySelector("[data-form-error]");
  // A form that has left the page cannot show it, so say it as a notification.
  if (!target || !form.isConnected) {
    toast(message);
    return;
  }
  reportError(target, message);
}
// A select with its own caret: the sprite icon replaces the native arrow.
export function selectControl(attributes, optionsHTML) {
  return `<span class="select"><select ${attributes}>${optionsHTML}</select>${icon("expand")}</span>`;
}
// A password input with a control that shows or hides what was typed.
export function passwordField({
  id,
  name,
  label,
  autocomplete,
  minlength = 0,
  help = "",
}) {
  return `<div class="field"><label for="${esc(id)}">${esc(label)}</label><div class="password-field"><input id="${esc(id)}" name="${esc(name)}" type="password" ${minlength ? `minlength="${minlength}" ` : ""}required autocomplete="${esc(autocomplete)}">${iconButton("preview", "Show password", "data-password-toggle")}</div>${help ? `<p class="help">${esc(help)}</p>` : ""}</div>`;
}
// One delegated listener on the app root covers every password field; the
// root outlives page renders, so main.js binds it once.
export function bindPasswordToggles(scope = root) {
  scope.addEventListener("click", (event) => {
    const toggle = event.target.closest?.("[data-password-toggle]");
    if (!toggle) return;
    const input = toggle.parentElement.querySelector("input");
    const reveal = input.type === "password";
    input.type = reveal ? "text" : "password";
    toggle.setAttribute("aria-pressed", String(reveal));
    toggle
      .querySelector("use")
      .setAttribute(
        "href",
        `${SPRITE_URL}#${ICONS[reveal ? "hide" : "preview"]}`,
      );
  });
}
export function bind(form, fn) {
  document.querySelector(form)?.addEventListener("submit", async (e) => {
    e.preventDefault();
    const form = e.currentTarget;
    if (state.busy) return;
    state.busy = true;
    let b = form.querySelector("[type=submit]");
    form.querySelector("[data-form-error]")?.replaceChildren();
    if (b) {
      b.disabled = true;
      b.dataset.old = b.querySelector(".button-label")?.textContent ?? "";
      setButtonText(b, b.dataset.busy || "Please wait…");
    }
    try {
      await fn(new FormData(form), form);
    } catch (err) {
      showFormError(form, say(err));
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
