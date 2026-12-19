// SPDX-License-Identifier: AGPL-3.0-only
import * as api from "../app/index.js";
import { initialize } from "../app/session.js";
import { emptyCard } from "./components/cards.js";
import { frame, head } from "./components/frame.js";
import { linkButton } from "./components/icons.js";
import { say } from "./format.js";
import {
  hasUnsupportedResponseRoute,
  isCurrentLoadState,
  isRouteId,
  path,
  routeHash,
} from "./navigation.js";
import {
  findApprovedOrganization,
  isRouteAllowedForScope,
} from "./permissions.js";
import { state } from "./state.js";
import { renderAccount } from "./views/account.js";
import { renderAuth } from "./views/auth.js";
import { renderInvite, renderOrgs } from "./views/organizations.js";
import {
  loadOverview,
  renderNoOrganization,
  renderOrganizationsError,
  showOverviewLoading,
} from "./views/overview.js";
import { renderReview } from "./views/review-detail.js";
import { renderRespond } from "./views/respond.js";
import { renderTrustChanged } from "./views/trust.js";

function renderUnsupportedResponse() {
  frame(
    `${head("Respond", "")}${emptyCard(
      "Unsupported response link",
      "Open this review from your signed-in overview instead.",
      linkButton("back", "Back to overview", ""),
      "warning",
    )}`,
    "Respond",
    "form",
  );
}
function renderUnsupportedReview() {
  frame(
    `${head("Review", "")}${emptyCard(
      "Unsupported review link",
      "This review address is not valid. Open the review from your overview instead.",
      linkButton("back", "Back to overview", ""),
      "warning",
    )}`,
    "Review",
    "form",
  );
}
// The server identity pinned in this browser must still match. Other
// configuration errors are left to the normal session and request handling.
async function trustAnchorsHold() {
  try {
    await initialize();
  } catch (e) {
    if (e?.code === "TRUST_ANCHOR_CHANGED") {
      renderTrustChanged();
      return false;
    }
  }
  return true;
}
function renderRecoveryScope() {
  frame(
    `${head("Finish recovery", "")}${emptyCard(
      "Organizations are unavailable",
      "Your account is in recovery mode. Open Account & recovery to finish recovery.",
      linkButton("account", "Account & recovery", "account"),
      "warning",
    )}`,
    "Finish recovery",
    "form",
  );
}
// Sign-in, registration and recovery links may carry a destination.
function rememberNextRoute(route) {
  const hashParams = new URLSearchParams(routeHash().split("?")[1] || "");
  if (
    ["login", "register", "recover"].includes(route[0]) &&
    hashParams.has("next")
  )
    state.returnRoute = hashParams.get("next");
}
// Respond and invitation links survive sign-in through the return route.
function updateReturnRoute(route) {
  const continuation = route[0] === "respond" || route[0] === "invite";
  if (!state.session && continuation)
    state.returnRoute =
      route[0] === "respond"
        ? routeHash()
        : `/${route[0]}/${encodeURIComponent(route[1] || "")}`;
  else if (state.session && continuation) state.returnRoute = null;
}
function renderSignedOut(route) {
  if (route[0] === "respond") return renderAuth("login", "respond");
  if (route[0] === "invite") return renderAuth("login", "invite");
  renderAuth(
    route[0] === "register"
      ? "register"
      : route[0] === "recover"
        ? "recover"
        : "login",
  );
}
// Returns false when a newer load replaced this one.
async function refreshSession(isCurrent) {
  try {
    const result = await api.getSession();
    if (!isCurrent()) return false;
    state.session = result;
  } catch {
    if (!isCurrent()) return false;
    state.session = null;
  }
  return true;
}
// Returns null when a newer load replaced this one, else the error message
// ("" on success).
async function refreshOrganizations(isCurrent) {
  let organizationError = "";
  try {
    const result = await api.listOrganizations();
    if (!isCurrent()) return null;
    state.orgs = result.items;
  } catch (e) {
    if (!isCurrent()) return null;
    state.orgs = [];
    organizationError = say(e);
  }
  if (!isCurrent()) return null;
  state.currentOrg =
    findApprovedOrganization(state.orgs, state.currentOrg?.id) ||
    findApprovedOrganization(state.orgs);
  return organizationError;
}
export async function load() {
  const requestId = ++state.loadGeneration,
    requestedHash = routeHash(),
    isCurrent = () => isCurrentLoadState(requestId, requestedHash);
  const route = path();
  const respondHash = routeHash();
  if (hasUnsupportedResponseRoute(route, respondHash)) {
    renderUnsupportedResponse();
    return;
  }
  rememberNextRoute(route);
  if (!(await trustAnchorsHold())) return;
  if (!isCurrent()) return;
  if (!(await refreshSession(isCurrent))) return;
  updateReturnRoute(route);
  if (!state.session) return renderSignedOut(route);
  if (
    route[0] === "review" &&
    route[1] &&
    route[1] !== "new" &&
    !isRouteId(route[1])
  ) {
    renderUnsupportedReview();
    return;
  }
  if (!route[0]) showOverviewLoading();
  if (!isRouteAllowedForScope(state.session, route[0])) {
    renderRecoveryScope();
    return;
  }
  if (route[0] === "respond") {
    renderRespond(route[1], isCurrent);
    return;
  }
  const organizationError = await refreshOrganizations(isCurrent);
  if (organizationError === null) return;
  const p = path();
  if (p[0] === "invite" && p[1]) return renderInvite(p[1]);
  if (p[0] === "account") return renderAccount();
  if (p[0] === "orgs" && !organizationError) return renderOrgs();
  if (p[0] === "review" && p[1]) return renderReview(p[1], p[2], isCurrent);
  if (organizationError) {
    renderOrganizationsError(p[0], organizationError);
    return;
  }
  if (!state.currentOrg) {
    renderNoOrganization();
    return;
  }
  await loadOverview(isCurrent);
}
