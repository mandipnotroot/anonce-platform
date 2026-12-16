// SPDX-License-Identifier: AGPL-3.0-only
export function toast(message, type = "error") {
  let region = document.querySelector("#toast-region");
  if (!region) {
    region = document.createElement("div");
    region.id = "toast-region";
    region.className = "toast-region";
    region.setAttribute("role", "region");
    region.setAttribute("aria-label", "Notifications");
    document.body.appendChild(region);
  }
  const item = document.createElement("div");
  item.className = `toast toast-${type}`;
  item.setAttribute("role", type === "error" ? "alert" : "status");
  item.setAttribute("aria-atomic", "true");
  const marker = document.createElement("span");
  marker.className = "toast-marker";
  marker.setAttribute("aria-hidden", "true");
  const markerIcon = document.createElement("img");
  markerIcon.className = "icon";
  markerIcon.alt = "";
  markerIcon.setAttribute("aria-hidden", "true");
  markerIcon.src = `./assets/icons/${type === "error" ? "ban" : "check-circle-2"}.svg`;
  marker.appendChild(markerIcon);
  const text = document.createElement("span");
  text.className = "toast-message";
  text.textContent = message;
  item.append(marker, text);
  const close = document.createElement("button");
  close.className = "toast-close";
  close.type = "button";
  close.setAttribute("aria-label", "Dismiss notification");
  close.textContent = "Close";
  close.onclick = () => {
    dismiss();
  };
  item.appendChild(close);
  let remaining = 8000;
  let startedAt = Date.now();
  const pause = () => {
    if (item.dismissTimer === undefined) return;
    clearTimeout(item.dismissTimer);
    item.dismissTimer = undefined;
    remaining = Math.max(0, remaining - (Date.now() - startedAt));
  };
  const resume = () => {
    if (
      item.dismissTimer !== undefined ||
      item.matches(":hover") ||
      item.contains(document.activeElement)
    )
      return;
    startedAt = Date.now();
    item.dismissTimer = setTimeout(dismiss, remaining);
  };
  function dismiss() {
    clearTimeout(item.dismissTimer);
    item.dismissTimer = undefined;
    item.remove();
  }
  item.addEventListener("pointerenter", pause);
  item.addEventListener("pointerleave", resume);
  item.addEventListener("focusin", pause);
  item.addEventListener("focusout", () => queueMicrotask(resume));
  region.appendChild(item);
  while (region.children.length > 3) {
    const oldest = [...region.children].find(
      (notice) =>
        !notice.matches(":hover") && !notice.contains(document.activeElement),
    );
    if (!oldest) break;
    clearTimeout(oldest.dismissTimer);
    oldest.remove();
  }
  resume();
}
export async function copyText(value, label = "Text", field) {
  try {
    if (!navigator.clipboard?.writeText)
      throw new Error("Clipboard unavailable");
    await navigator.clipboard.writeText(value);
    toast(`${label} copied.`, "success");
  } catch {
    field?.focus();
    field?.select();
    toast(
      `Could not copy ${label.toLowerCase()}. Select and copy it manually.`,
      "error",
    );
  }
}
