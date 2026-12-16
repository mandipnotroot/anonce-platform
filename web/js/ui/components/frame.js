// SPDX-License-Identifier: AGPL-3.0-only
import * as api from "../../app/index.js";
import { root } from "../dom.js";
import { esc } from "../format.js";
import { load, path, routeHash } from "../navigation.js";
import { state } from "../state.js";
import { enhanceFields } from "./forms.js";
import { icon, renderButtonIcons } from "./icons.js";

// Move keyboard focus to the page heading (or the main region) after a render.
function focusHeading() {
  const main = root.querySelector("#main-content");
  const heading = main.querySelector("h1");
  if (heading) heading.tabIndex = -1;
  (heading || main).focus({ preventScroll: true });
}
export function frame(body, title) {
  // Replacing the markup drops focus to the page body, so remember whether
  // the visitor was working inside the page.
  const hadFocus = root.contains(document.activeElement);
  root.setAttribute("aria-busy", "false");
  document.title = `${title} · Anonce`;
  const session = state.session;
  const currentOrg = state.currentOrg;
  const sourceURL = esc(api.getSourceURL());
  const sourceLink = `<a class="source-link" href="${sourceURL}" target="_blank" rel="noopener noreferrer">${icon("arrow-up-right")} Source code</a>`;
  const active = path()[0];
  const workspaceLabel =
    session && currentOrg
      ? `<div class="workspace-label" title="${esc(currentOrg.name || "Organization")}" aria-label="Current organization: ${esc(currentOrg.name || "Organization")}"><span class="workspace-icon">${icon("building-2")}</span><strong>${esc(currentOrg.name || "Organization")}</strong></div>`
      : "";
  root.innerHTML = `<a class="skip-link" href="#main-content">Skip to main content</a><header class="site-header"><div class="site-header-inner"><a class="brand" href="#/" aria-label="Anonce home"><picture><source srcset="./assets/branding/anonce-logo-on-dark.svg" media="(prefers-color-scheme: dark)"><img class="brand-logo" src="./assets/branding/anonce-logo-on-light.svg" alt="Anonce"></picture></a>${workspaceLabel}${session ? `<nav class="nav" aria-label="Main">${session.scope === "full" ? `<a href="#/" aria-label="Overview" ${!active ? 'aria-current="page"' : ""} class="${!active ? "active" : ""}"><span class="nav-item">${icon("house")}<span>Overview</span></span></a><a href="#/orgs" aria-label="Organizations" ${active === "orgs" ? 'aria-current="page"' : ""} class="${active === "orgs" ? "active" : ""}"><span class="nav-item">${icon("building-2")}<span>Organizations</span></span></a>` : ""}<a href="#/account" aria-label="Account and recovery" ${active === "account" ? 'aria-current="page"' : ""} class="${active === "account" ? "active" : ""}"><span class="nav-item">${icon("user-round")}<span class="nav-label"><span>Account</span><span class="nav-detail">&amp; recovery</span></span></span></a></nav>` : ""}<div class="header-account">${session ? esc(session.email || "Member") : active === "register" || active === "recover" ? '<a href="#/login">Sign in</a>' : '<a href="#/register">Create account</a>'}</div></div></header><div class="shell${session ? " has-nav" : ""}"><main class="main" id="main-content" tabindex="-1"><div class="content">${body}</div></main><footer class="site-footer"><p>Responses are designed to be anonymous. See your organization’s privacy policy for its trust assumptions.</p>${sourceLink}</footer></div>`;
  renderButtonIcons();
  root.querySelector(".skip-link").addEventListener("click", (event) => {
    event.preventDefault();
    const main = root.querySelector("#main-content");
    main.focus();
    main.scrollIntoView({ block: "start" });
  });
  root.querySelector("[data-retry]")?.addEventListener("click", load);
  enhanceFields();
  const currentRouteHash = routeHash();
  if (currentRouteHash !== state.lastFocusedRouteHash) {
    state.lastFocusedRouteHash = currentRouteHash;
    focusHeading();
    window.scrollTo(0, 0);
  } else if (hadFocus) {
    // A same-route re-render keeps the visitor's place near the top of the
    // page instead of leaving focus on the body.
    focusHeading();
  }
}
export function head(title, sub, action = "") {
  return `<div class="page-head"><div><h1>${esc(title)}</h1>${sub ? `<p class="subtitle">${esc(sub)}</p>` : ""}</div>${action}</div>`;
}
export function headWithBadge(title, badge, detail, action = "") {
  return `<div class="page-head"><div><h1>${esc(title)}</h1><p class="subtitle head-meta">${badge} <span>${esc(detail)}</span></p></div>${action}</div>`;
}
