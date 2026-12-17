// SPDX-License-Identifier: AGPL-3.0-only
import * as api from "../../app/index.js";
import { root } from "../dom.js";
import { esc } from "../format.js";
import { load, path, routeHash } from "../navigation.js";
import { state } from "../state.js";
import { enhanceFields } from "./forms.js";
import { icon, linkButton } from "./icons.js";

// Move keyboard focus to the page heading (or the main region) after a render.
function focusHeading() {
  const main = root.querySelector("#main-content");
  const heading = main.querySelector("h1");
  if (heading) heading.tabIndex = -1;
  (heading || main).focus({ preventScroll: true });
}
function orgSwitch(session, currentOrg, active) {
  if (!session || !currentOrg) return "";
  const name = esc(currentOrg.name || "Organization");
  return `<a class="org-switch" href="#/orgs" title="Switch organization" aria-label="Current organization: ${name}. Switch organization"${active === "orgs" ? ' aria-current="page"' : ""}><span class="org-switch-mark">${icon("organization")}</span><span class="org-switch-text"><span class="org-switch-label">Organization</span><span class="org-switch-name">${name}</span></span>${icon("switchOrganization")}</a>`;
}
function navLink({ href, meaning, label, current, name = "" }) {
  return `<a href="${href}"${name ? ` aria-label="${name}"` : ""}${current ? ' aria-current="page" class="active"' : ""}>${icon(meaning)}<span class="nav-label">${label}</span></a>`;
}
function mainNav(session, active) {
  if (!session) return "";
  const full = session.scope === "full";
  return `<nav class="nav" aria-label="Main">${full ? navLink({ href: "#/", meaning: "overview", label: "Overview", current: !active }) + navLink({ href: "#/orgs", meaning: "organization", label: "Organizations", current: active === "orgs" }) : ""}${navLink({ href: "#/account", meaning: "account", label: 'Account<span class="nav-detail"> &amp; recovery</span>', current: active === "account", name: "Account and recovery" })}</nav>`;
}
function accountArea(session, active) {
  if (session)
    return `<div class="header-account" title="${esc(session.email || "Member")}"><span>${esc(session.email || "Member")}</span></div>`;
  return `<div class="header-account">${
    active === "register" || active === "recover"
      ? linkButton("signIn", "Sign in", "login", "secondary small")
      : linkButton("addPerson", "Create account", "register", "secondary small")
  }</div>`;
}
// width picks the page column: "wide" (lists), "form" (forms and review
// pages) or "narrow" (sign-in and invitations).
export function frame(body, title, width = "wide") {
  // Replacing the markup drops focus to the page body, so remember whether
  // the visitor was working inside the page.
  const hadFocus = root.contains(document.activeElement);
  root.setAttribute("aria-busy", "false");
  document.body.classList.toggle("has-nav", Boolean(state.session));
  document.title = `${title} · Anonce`;
  const session = state.session;
  const currentOrg = state.currentOrg;
  const sourceURL = esc(api.getSourceURL());
  const active = path()[0];
  const switcher = orgSwitch(session, currentOrg, active);
  const headerClasses = `site-header-inner${session ? " has-nav" : ""}${switcher ? " has-switch" : ""}`;
  root.innerHTML = `<a class="skip-link" href="#main-content">Skip to main content</a><header class="site-header"><div class="${headerClasses}"><a class="brand" href="#/" aria-label="Anonce home"><picture><source srcset="./assets/branding/anonce-logo-on-dark.svg" media="(prefers-color-scheme: dark)"><img class="brand-logo" src="./assets/branding/anonce-logo-on-light.svg" alt="Anonce"></picture></a>${switcher}${mainNav(session, active)}${accountArea(session, active)}</div></header><div class="shell"><main class="main" id="main-content" tabindex="-1"><div class="content${width === "wide" ? "" : ` content-${width}`}">${body}</div></main><footer class="site-footer"><p>Responses are designed to be anonymous. See your organization’s privacy policy for its trust assumptions.</p><a class="source-link" href="${sourceURL}" target="_blank" rel="noopener noreferrer">${icon("external")}<span>Source code</span></a></footer></div>`;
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
