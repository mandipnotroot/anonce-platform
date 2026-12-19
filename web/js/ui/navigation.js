// SPDX-License-Identifier: AGPL-3.0-only
// Leaf module: views import go() and load() from here, and main.js registers
// the router's load function, so views never import the router.
import { protectRecoveryPhrase } from "./components/recovery-phrase.js";
import { state } from "./state.js";

let loader = () => {};
export const registerLoader = (fn) => {
  loader = fn;
};
export const load = () => loader();

export const routeHash = () => location.hash.replace(/^#/, "");
export const path = () =>
  routeHash().replace(/^\/?/, "").split(/[?]/, 1)[0].split("/").filter(Boolean);
// Review identifiers are 16 bytes in canonical base64url (22 characters; the
// last one carries only 2 bits). Checked before any identifier reaches a URL.
export const isRouteId = (value) =>
  typeof value === "string" && /^[A-Za-z0-9_-]{21}[AQgw]$/.test(value);
export const hasUnsupportedResponseRoute = (route, hash) =>
  route[0] === "respond" &&
  (hash.includes("?") || route.length !== 2 || !isRouteId(route[1]));
export function authHref(mode) {
  return state.returnRoute
    ? `#/${mode}?next=${encodeURIComponent(state.returnRoute)}`
    : `#/${mode}`;
}
export const go = (p) => {
  const next = "/" + String(p).replace(/^\/+/, "");
  if (location.hash === `#${next}`) {
    load();
    return;
  }
  location.hash = next;
};
export const isCurrentLoad = ({
  requestId,
  requestedHash,
  currentRequestId,
  currentHash,
  requestedOrgId,
  currentOrgId,
}) =>
  requestId === currentRequestId &&
  requestedHash === currentHash &&
  (requestedOrgId === undefined || requestedOrgId === currentOrgId);
export const isCurrentLoadState = (requestId, requestedHash) =>
  isCurrentLoad({
    requestId,
    requestedHash,
    currentRequestId: state.loadGeneration,
    currentHash: routeHash(),
  });
// Leaving a page that shows an unsaved recovery phrase needs confirmation.
// The address is put back first so the phrase stays on screen while the
// visitor decides; it moves on only after they choose to discard the phrase.
export async function onHashChange() {
  if (state.phrase) {
    const target = location.hash;
    history.replaceState(null, "", state.acknowledgedPhraseHash);
    if (!(await protectRecoveryPhrase())) return;
    history.replaceState(null, "", target);
  }
  state.acknowledgedPhraseHash = location.hash;
  load();
}
