// SPDX-License-Identifier: AGPL-3.0-only
export const root = document.querySelector("#app");
export function downloadBlob(blob, filename) {
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = filename;
  document.body.appendChild(link);
  try {
    link.click();
  } finally {
    link.remove();
    // Browsers may start consuming the blob after the click handler returns.
    setTimeout(() => URL.revokeObjectURL(url), 60_000);
  }
}
