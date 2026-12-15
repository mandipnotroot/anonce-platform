// SPDX-License-Identifier: AGPL-3.0-only
import * as api from "./app.js";

const root = document.querySelector("#app");
let session = null,
  orgs = [],
  reviews = [],
  currentOrg = null,
  phrase = null,
  returnRoute = null,
  review = null,
  pendingResponses = [],
  reviewNext = null,
  busy = false,
  loadGeneration = 0,
  lastFocusedRouteHash = location.hash.replace(/^#/, "");
let acknowledgedPhraseHash = location.hash;
function protectRecoveryPhrase() {
  if (!phrase) {
    acknowledgedPhraseHash = location.hash;
    return true;
  }
  const discard = window.confirm(
    "You have not confirmed saving your new recovery phrase. Discarding it without a saved copy may prevent account recovery. Choose Cancel to keep it visible, or OK to discard it.",
  );
  if (discard) {
    phrase = null;
    acknowledgedPhraseHash = location.hash;
    return true;
  }
  return false;
}
window.addEventListener("beforeunload", (event) => {
  if (!phrase) return;
  event.preventDefault();
  event.returnValue = "";
});
window.addEventListener("hashchange", () => {
  if (phrase && !protectRecoveryPhrase()) {
    history.replaceState(null, "", acknowledgedPhraseHash);
    return;
  }
  acknowledgedPhraseHash = location.hash;
  load();
});
// Image "error" events do not bubble; a capture-phase listener still sees
// them. Hide a broken icon rather than showing its missing-image glyph,
// keeping the space it already reserves so surrounding text does not shift.
window.addEventListener(
  "error",
  (event) => {
    const target = event.target;
    if (target instanceof HTMLImageElement && target.classList.contains("icon"))
      target.classList.add("icon-failed");
  },
  true,
);
// The organization name limit is in UTF-8 bytes and not exposed by the public
// configuration; see docs/protocol.md and internal/protocol/limits.go.
const MAX_ORGANIZATION_NAME_BYTES = 200;
const utf8Length = (value) => new TextEncoder().encode(value).length;
const canCreateReviews = (organization) =>
  isApprovedOrganization(organization) &&
  ["owner", "admin", "reviewer"].includes(organization?.role);
const isApprovedOrganization = (organization) =>
  String(organization?.status || "").toLowerCase() === "approved";
const canManageMemberships = (organization) =>
  isApprovedOrganization(organization) &&
  ["owner", "admin"].includes(organization?.role);
const loadMembersIfAllowed = (organization, load) => {
  if (canManageMemberships(organization)) load();
};
const isRouteAllowedForScope = (account, route) =>
  account?.scope === "full" || route === "account";
const isPermissionError = (error) =>
  error?.status === 403 ||
  ["forbidden", "FORBIDDEN", "recovery_scope", "RECOVERY_SCOPE"].includes(
    error?.code,
  );
const findApprovedOrganization = (memberships, id) =>
  (id
    ? memberships.find(
        (organization) =>
          organization.id === id && isApprovedOrganization(organization),
      )
    : memberships.find(isApprovedOrganization)) || null;
const isCurrentLoad = ({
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
const isCurrentLoadState = (requestId, requestedHash) =>
  isCurrentLoad({
    requestId,
    requestedHash,
    currentRequestId: loadGeneration,
    currentHash: routeHash(),
  });
const resetOrganizationView = () => {
  reviews = [];
  pendingResponses = [];
  reviewNext = null;
};
const esc = (s) =>
  String(s ?? "").replace(
    /[&<>"']/g,
    (c) =>
      ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[
        c
      ],
  );
const routeHash = () => location.hash.replace(/^#/, "");
const path = () =>
  routeHash().replace(/^\/?/, "").split(/[?]/, 1)[0].split("/").filter(Boolean);
const hasUnsupportedResponseRoute = (route, hash) =>
  route[0] === "respond" && (hash.includes("?") || route.length !== 2);
function authHref(mode) {
  return returnRoute
    ? `#/${mode}?next=${encodeURIComponent(returnRoute)}`
    : `#/${mode}`;
}
const go = (p) => {
  const next = "/" + String(p).replace(/^\/+/, "");
  if (location.hash === `#${next}`) {
    load();
    return;
  }
  location.hash = next;
};
const say = (e) =>
  typeof e === "string"
    ? e
    : typeof e?.message === "string"
      ? e.message
      : "Something went wrong. Please try again.";
function toast(message, type = "error") {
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
async function copyText(value, label = "Text", field) {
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
function receiptHTML(receipt) {
  const acceptedAt = formatReceiptTime(receipt?.accepted_at);
  const acceptedTime =
    acceptedAt === "Acceptance time unavailable"
      ? esc(acceptedAt)
      : `Accepted <time>${esc(acceptedAt)}</time>`;
  return `<section class="notice receipt-notice" aria-labelledby="receipt-heading"><h2 id="receipt-heading" tabindex="-1">Response accepted</h2><p class="receipt-status" role="status">Receipt signature verified</p><p>${acceptedTime}</p><p>Your response was accepted. The signed receipt confirms acceptance, not what your response said.</p><a class="button secondary" href="#/">Back to overview</a></section>`;
}
function icon(name) {
  return `<img class="icon" src="./assets/icons/${name}.svg" alt="" aria-hidden="true">`;
}
function renderButtonIcons(scope = root) {
  scope.querySelectorAll(".button[data-icon]").forEach((control) => {
    if (control.querySelector(".icon")) return;
    control.insertAdjacentHTML("afterbegin", icon(control.dataset.icon));
  });
}
function setButtonText(control, text) {
  const existing = control.querySelector(".icon");
  const name = control.dataset.icon;
  control.textContent = text;
  if (name) control.insertAdjacentHTML("afterbegin", icon(name));
  else if (existing) control.prepend(existing);
}
// Disable a control while its request runs so repeated activation cannot send
// it twice. Call the returned function to restore the control after a failure
// or after an action that leaves the page in place.
function lockControl(control, busyText) {
  const idleText = control.textContent.trim();
  control.disabled = true;
  if (busyText) setButtonText(control, busyText);
  return () => {
    if (!control.isConnected) return;
    control.disabled = false;
    if (busyText) setButtonText(control, idleText);
  };
}
function frame(body, title) {
  root.setAttribute("aria-busy", "false");
  document.title = `${title} · Anonce`;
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
  if (currentRouteHash !== lastFocusedRouteHash) {
    lastFocusedRouteHash = currentRouteHash;
    const main = root.querySelector("#main-content");
    const heading = main.querySelector("h1");
    if (heading) heading.tabIndex = -1;
    (heading || main).focus({ preventScroll: true });
    window.scrollTo(0, 0);
  }
}
// Associate labels with controls and mark required fields. Also used for
// markup inserted after the initial page render, such as new questions.
function enhanceFields(scope = root) {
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
function bindDisclosure(toggleSelector, areaSelector) {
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
function retryButton(attributes = "data-retry") {
  return `<button class="button secondary" type="button" ${attributes} data-icon="rotate-cw">Try again</button>`;
}
function head(title, sub, action = "") {
  return `<div class="page-head"><div><h1>${esc(title)}</h1>${sub ? `<p class="subtitle">${esc(sub)}</p>` : ""}</div>${action}</div>`;
}
function headWithBadge(title, badge, detail, action = "") {
  return `<div class="page-head"><div><h1>${esc(title)}</h1><p class="subtitle head-meta">${badge} <span>${esc(detail)}</span></p></div>${action}</div>`;
}
function statusBadge(value) {
  const status = String(value || "active").toLowerCase();
  const known = {
    published: ["Open", "positive"],
    open: ["Open", "positive"],
    closed: ["Closed", "closed"],
    draft: ["Draft", "muted"],
    pending: ["Pending", "warning"],
    approved: ["Approved", "positive"],
    active: ["Active", "positive"],
    revoked: ["Revoked", "danger"],
    valid: ["Valid", "positive"],
    invalid: ["Unreadable", "danger"],
  };
  const [label, tone] = known[status] || [
    status.replace(/[-_]/g, " "),
    "muted",
  ];
  return `<span class="status-badge status-${tone}">${icon(tone === "positive" ? "check-circle-2" : tone === "warning" ? "clock-3" : tone === "danger" ? "ban" : "circle-dot")}<span>${esc(label)}</span></span>`;
}
function button(label, href, cls = "", iconName = "") {
  const actionIcon = iconName ? ` data-icon="${esc(iconName)}"` : "";
  return `<a class="button ${cls}"${actionIcon} href="#/${href}">${esc(label)}</a>`;
}
function recoveryPhrasePanel(words, prefix = "recovery") {
  return `<div class="word-grid">${words.map((w, i) => `<div class="word"><b>${String(i + 1).padStart(2, "0")}</b>${esc(w)}</div>`).join("")}</div><div class="recovery-actions"><button id="${prefix}-copy" class="button secondary" data-icon="copy" type="button">Copy phrase</button><button id="${prefix}-download" class="button secondary" data-icon="download" type="button">Download .txt</button></div>`;
}
function downloadBlob(blob, filename) {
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
function bindRecoveryPhraseTools(words, prefix = "recovery") {
  const phraseText = words.join(" ");
  const copyButton = document.querySelector(`#${prefix}-copy`);
  const downloadButton = document.querySelector(`#${prefix}-download`);
  copyButton.onclick = async () => {
    if (!copyButton.isConnected || phrase !== words) return;
    try {
      await navigator.clipboard.writeText(phraseText);
      if (copyButton.isConnected && phrase === words)
        toast("Recovery phrase copied.", "success");
    } catch {
      if (copyButton.isConnected && phrase === words)
        toast(
          "Could not copy recovery phrase. Select and copy the words above.",
        );
    }
  };
  downloadButton.onclick = () => {
    if (!downloadButton.isConnected || phrase !== words) return;
    const blob = new Blob([`${phraseText}\n`], {
      type: "text/plain;charset=utf-8",
    });
    downloadBlob(blob, "anonce-recovery-phrase.txt");
    toast("Recovery phrase download started.", "success");
  };
}
function bind(form, fn) {
  document.querySelector(form)?.addEventListener("submit", async (e) => {
    e.preventDefault();
    const form = e.currentTarget;
    if (busy) return;
    busy = true;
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
      busy = false;
      if (b) {
        b.disabled = false;
        setButtonText(b, b.dataset.old);
      }
    }
  });
}
async function load() {
  const requestId = ++loadGeneration,
    requestedHash = routeHash(),
    isCurrentLoad = () => isCurrentLoadState(requestId, requestedHash);
  const route = path();
  const respondHash = routeHash();
  if (hasUnsupportedResponseRoute(route, respondHash)) {
    frame(
      `${head("Respond", "")}${emptyCard(
        "Unsupported response link",
        "Open this review from your signed-in overview instead.",
        button("Back to overview", ""),
        "triangle-alert",
      )}`,
      "Respond",
    );
    return;
  }
  const hashParams = new URLSearchParams(routeHash().split("?")[1] || "");
  if (
    ["login", "register", "recover"].includes(route[0]) &&
    hashParams.has("next")
  )
    returnRoute = hashParams.get("next");
  try {
    const result = await api.getSession();
    if (!isCurrentLoad()) return;
    session = result;
  } catch {
    if (!isCurrentLoad()) return;
    session = null;
  }
  if (!session && (route[0] === "respond" || route[0] === "invite"))
    returnRoute =
      route[0] === "respond"
        ? routeHash()
        : `/${route[0]}/${encodeURIComponent(route[1] || "")}`;
  else if (session && (route[0] === "respond" || route[0] === "invite"))
    returnRoute = null;
  if (!session) {
    if (route[0] === "respond") return renderAuth("login", "respond");
    if (route[0] === "invite") return renderAuth("login", "invite");
    renderAuth(
      route[0] === "register"
        ? "register"
        : route[0] === "recover"
          ? "recover"
          : "login",
    );
    return;
  }
  if (!route[0]) {
    frame(
      `${head("Overview", "")}${loadingCard("Loading your overview…")}`,
      "Overview",
    );
  }
  if (!isRouteAllowedForScope(session, route[0])) {
    frame(
      `${head("Finish recovery", "")}${emptyCard(
        "Organizations are unavailable",
        "Your account is in recovery mode. Open Account & recovery to finish recovery.",
        button("Account & recovery", "account"),
        "triangle-alert",
      )}`,
      "Finish recovery",
    );
    return;
  }
  if (route[0] === "respond") {
    renderRespond(route[1], isCurrentLoad);
    return;
  }
  let organizationError = "";
  try {
    const result = await api.listOrganizations();
    if (!isCurrentLoad()) return;
    orgs = result.items;
  } catch (e) {
    if (!isCurrentLoad()) return;
    orgs = [];
    organizationError = say(e);
  }
  if (!isCurrentLoad()) return;
  currentOrg =
    findApprovedOrganization(orgs, currentOrg?.id) ||
    findApprovedOrganization(orgs);
  const p = path();
  if (p[0] === "invite" && p[1]) {
    frame(
      `${head("You’re invited", "Accepting asks to join the organization that shared this link. An owner or admin must approve you before you can open it.")}<section class="card form-card"><p class="member-help">Accept only if you recognize who sent you the invitation.</p><button class="button" id="accept-invite">Accept invitation</button></section>`,
      "Invitation",
    );
    document.querySelector("#accept-invite").onclick = async (event) => {
      const unlock = lockControl(event.currentTarget, "Accepting…");
      try {
        await api.acceptInvite({ token: p[1] });
        toast(
          "Invitation accepted. An owner or admin must approve your membership.",
          "success",
        );
        go("/orgs");
      } catch (e) {
        toast(say(e));
        unlock();
      }
    };
    return;
  }
  if (p[0] === "account") return renderAccount();
  if (p[0] === "orgs" && !organizationError) return renderOrgs();
  if (p[0] === "review" && p[1]) return renderReview(p[1], p[2], isCurrentLoad);
  if (organizationError) {
    frame(
      `${head(p[0] === "orgs" ? "Organizations" : "Overview", "")}${errorCard("Organizations unavailable", "We couldn’t load your organizations. Try again shortly.")}`,
      p[0] === "orgs" ? "Organizations" : "Overview",
    );
    toast(organizationError);
    return;
  }
  if (!currentOrg) {
    const hasMemberships = orgs.length > 0;
    frame(
      hasMemberships
        ? `${head("Organization access pending", "Your organizations appear here when membership is approved.")}${emptyCard("No approved organization yet", "Pending or revoked memberships cannot open an organization. Check your membership status or contact an organization owner.", button("View membership status", "orgs"), "clock-3")}`
        : `${head("Get started", "Create an organization, then invite people who can review responses.")}${emptyCard("No organization yet", "Organizations keep reviews, members, and roles together.", button("Create organization", "orgs"), "building-2")}`,
      "Overview",
    );
    return;
  }
  const orgId = currentOrg.id;
  const [reviewResult, pendingResult] = await Promise.allSettled([
    api.listReviews({ orgId }),
    api.listPendingResponses(),
  ]);
  if (!isCurrentLoad() || currentOrg?.id !== orgId) return;
  if (reviewResult.status === "rejected") {
    frame(
      `${head("Overview", "")}${errorCard("Reviews unavailable", "We couldn’t load reviews. Try again shortly.")}`,
      "Overview",
    );
    toast(say(reviewResult.reason));
    return;
  }
  reviews = reviewResult.value.items;
  reviewNext = reviewResult.value.next;
  if (pendingResult.status === "fulfilled") {
    pendingResponses = pendingResult.value.items;
  } else {
    pendingResponses = null;
    toast(say(pendingResult.reason));
  }
  if (!isCurrentLoad() || currentOrg?.id !== orgId) return;
  renderHome();
}
function formatReceiptTime(value) {
  if (typeof value !== "string" || !/^(0|[1-9]\d*)$/.test(value))
    return "Acceptance time unavailable";
  const seconds = BigInt(value);
  if (seconds > 8640000000000n)
    return `Unix time ${value} (outside display range)`;
  const date = new Date(Number(seconds) * 1000);
  return Number.isNaN(date.getTime())
    ? `Unix time ${value}`
    : date.toLocaleString();
}
function emptyCard(t, d, act = "", iconName = "inbox") {
  return `<section class="card empty"><span class="empty-icon">${icon(iconName)}</span><strong>${esc(t)}</strong>${d ? `<p>${esc(d)}</p>` : ""}${act ? `<div class="empty-action">${act}</div>` : ""}</section>`;
}
function errorCard(title, description, action = retryButton()) {
  return emptyCard(title, description, action, "triangle-alert");
}
function loadingCard(text) {
  return `<section class="card loading-card" role="status" aria-live="polite" aria-busy="true"><span class="loading-indicator" aria-hidden="true"></span><span>${esc(text)}</span></section>`;
}
function formError(roleAlert = false) {
  return `<p class="form-error"${roleAlert ? ' role="alert"' : ""}></p>`;
}
function reviewQuestionEditor(maxQuestionLabelBytes, questions = []) {
  return `<div class="section-row"><h2 class="section-title">Questions</h2><p id="question-limit" class="help" aria-live="polite"></p></div><div id="questions">${questions.map((question) => questionHTML(question, maxQuestionLabelBytes)).join("")}</div><button type="button" class="button secondary add-question" id="add-question" data-icon="plus">Add question</button>`;
}
function reviewFields({
  descriptionLimit,
  maxQuestionLabelBytes,
  review = null,
}) {
  const questions = review?.questions || [];
  return `<div class="field"><label>Title</label><input name="title" required maxlength="${api.MAX_TITLE_BYTES}" data-max-bytes="${api.MAX_TITLE_BYTES}" data-limit-label="Title" ${review ? `value="${esc(review.title)}"` : 'placeholder="What would you like to learn?"'}></div><div class="field"><label>Description</label><textarea name="description" data-max-bytes="${descriptionLimit}" data-limit-label="Description" maxlength="${descriptionLimit}">${review ? esc(review.description) : ""}</textarea><p class="help">Optional. Everyone who responds sees it.</p></div><div class="field"><label>Responses per member</label><input name="maxResponses" type="number" min="1" max="100" value="${review ? esc(review.maxResponses || 1) : "1"}" required><p class="help">How many times each member can respond, from 1 to 100.</p></div><div class="inline"><div class="field"><label>Opens</label><input type="datetime-local" name="opensAt" value="${review ? dt(review.opensAt) : ""}"><p class="help">Optional. Leave blank to open when published.</p></div><div class="field"><label>Closes</label><input type="datetime-local" name="closesAt" value="${review ? dt(review.closesAt) : ""}"><p class="help">Optional. Leave blank to stay open until you close it.</p></div></div>${reviewQuestionEditor(maxQuestionLabelBytes, questions)}`;
}
function renderHome() {
  const creatorReviews = reviews.filter(isReviewOwner);
  const canCreate = canCreateReviews(currentOrg);
  frame(
    `${head("Overview", "", canCreate ? button("New review", "review/new", "", "plus") : "")}${renderPendingResponses()}${canCreate ? `<div class="stat-grid">${statCard("Your reviews shown", String(creatorReviews.length))}${statCard("Accepted responses", aggregateCount("accepted_count", creatorReviews))}${statCard("Issued authorizations", aggregateCount("issued_count", creatorReviews))}</div>${reviewNext ? '<p class="stat-note">Totals appear once every review is loaded.</p>' : ""}` : ""}<div class="section-row"><h2 class="section-title" id="reviews-heading" tabindex="-1">${canCreate ? "Reviews" : "Reviews to respond to"}</h2></div>${
      reviews.length
        ? `<div class="review-list">${reviews
            .map((r) => {
              const mine = isReviewOwner(r);
              const metrics =
                mine && r.contentState !== "locked"
                  ? `<span>${countText(r.accepted_count)} accepted</span><span>${countText(r.issued_count)} issued</span>`
                  : "";
              const completion =
                r.completedOnThisBrowser === true
                  ? "Completed on this browser"
                  : "No completion recorded here";
              const detail =
                r.contentState === "locked"
                  ? "Review content is unavailable on this browser."
                  : r.contentState === "corrupt"
                    ? "Review content could not be verified."
                    : r.status === "published"
                      ? completion
                      : "";
              const respond =
                r.status === "published" &&
                r.contentState !== "locked" &&
                r.contentState !== "corrupt"
                  ? button(
                      "Respond",
                      `respond/${encodeURIComponent(r.id)}`,
                      "secondary small",
                    )
                  : "";
              return `<article class="card review-row"><div class="review-info"><strong>${esc(r.contentState === "locked" || r.contentState === "corrupt" ? "Encrypted review" : r.title || "Untitled review")}</strong><small class="review-meta">${statusBadge(r.status)}${mine ? metrics : ""}${detail ? `<span>${esc(detail)}</span>` : ""}</small></div>${mine ? button("Manage", `review/${encodeURIComponent(r.id)}/${r.status === "draft" ? "edit" : "results"}`, "secondary small") : ""}${respond}</article>`;
            })
            .join(
              "",
            )}</div>${reviewNext ? `<button class="button secondary load-more" id="load-more-reviews">Load more reviews</button>` : ""}`
        : emptyCard(
            canCreate ? "Nothing here yet" : "No open reviews",
            canCreate
              ? "Write a few questions, then publish them to your organization."
              : "Open reviews will appear here when your organization shares them.",
            canCreate ? button("Create your first review", "review/new") : "",
          )
    }`,
    "Overview",
  );
  root
    .querySelectorAll("[data-pending]")
    .forEach((button) =>
      button.addEventListener("click", () =>
        resumePending(button.dataset.pending, button),
      ),
    );
  document
    .querySelector("#load-more-reviews")
    ?.addEventListener("click", loadMoreReviews);
}
async function loadMoreReviews(event) {
  const button = event.currentTarget;
  const orgId = currentOrg.id,
    requestId = loadGeneration,
    requestedHash = routeHash();
  const isCurrent = () =>
    isCurrentLoad({
      requestId,
      requestedHash,
      currentRequestId: loadGeneration,
      currentHash: routeHash(),
      requestedOrgId: orgId,
      currentOrgId: currentOrg?.id,
    });
  const unlock = lockControl(button, "Loading…");
  try {
    const result = await api.listReviews({
      orgId,
      after: reviewNext,
    });
    if (!isCurrent()) return;
    reviews = [...reviews, ...result.items];
    reviewNext = result.next;
    renderHome();
    (
      document.querySelector("#load-more-reviews") ||
      document.querySelector("#reviews-heading")
    )?.focus();
  } catch (error) {
    if (!isCurrent()) return;
    toast(say(error));
    unlock();
  }
}
function countText(value) {
  if (typeof value === "string" && /^(0|[1-9]\d*)$/.test(value)) return value;
  return Number.isSafeInteger(value) && value >= 0
    ? String(value)
    : "Unavailable";
}
function aggregateCount(key, rows = reviews) {
  if (reviewNext) return "Unavailable";
  let total = 0n;
  for (const row of rows) {
    const value = row[key];
    if (typeof value === "string" && /^(0|[1-9]\d*)$/.test(value)) {
      total += BigInt(value);
    } else if (Number.isSafeInteger(value) && value >= 0) {
      total += BigInt(value);
    } else {
      return "Unavailable";
    }
  }
  return String(total);
}
function statCard(label, value) {
  const isFigure = /^\d+$/.test(value);
  return `<div class="card stat"><div class="stat-label">${esc(label)}</div><div class="stat-value${isFigure ? "" : " stat-text"}">${esc(value)}</div></div>`;
}
function isReviewOwner(r) {
  return r.is_creator === true;
}
function renderPendingResponses() {
  if (pendingResponses === null) return "";
  if (!pendingResponses.length) return "";
  return `<section class="pending-section"><h2 class="section-title">Responses to finish</h2><div class="review-list">${pendingResponses.map((item) => `<article class="card review-row"><div class="review-info"><strong>${esc(item.title || "Anonymous response")}</strong><small>Response still processing</small><small class="help" role="status" data-pending-status="${esc(item.pendingId)}"></small></div><button class="button secondary small" data-pending="${esc(item.pendingId)}">Check status</button></article>`).join("")}</div></section>`;
}
async function resumePending(pendingId, button) {
  const status = button
    .closest(".review-row")
    .querySelector("[data-pending-status]");
  status.textContent = "";
  const unlock = lockControl(button, "Checking…");
  try {
    let result = await api.lookupReceipt({ pendingId });
    if (result.status !== "accepted")
      result = await api.submitResponse({ pendingId });
    if (result.status === "accepted") {
      pendingResponses = pendingResponses.filter(
        (item) => item.pendingId !== pendingId,
      );
      toast("Response accepted.", "success");
      renderHome();
      return;
    }
    status.textContent = "Still processing. Check again shortly.";
  } catch (e) {
    toast(say(e));
  }
  unlock();
}
function renderAuth(mode, intent = "") {
  let words = phrase;
  let title =
    mode === "register"
      ? "Create your account"
      : mode === "recover"
        ? "Recover your account"
        : "Welcome back";
  let body =
    mode === "recover"
      ? `<form id="auth" class="form-card auth-inner-form"><div class="field"><label for="email">Email address</label><input id="email" name="email" type="email" maxlength="254" required autocomplete="email"></div><div class="field"><label for="words">12-word recovery phrase</label><textarea id="words" name="words" required autocomplete="off" placeholder="Enter all 12 words in order"></textarea></div><div class="field"><label for="password">New password</label><input id="password" name="newPassword" type="password" minlength="12" required autocomplete="new-password"><p class="help">At least 12 characters.</p></div>${formError()}<button class="button" type="submit" data-busy="Recovering…">Recover account</button></form>`
      : `<form id="auth" class="form-card auth-inner-form"><div class="field"><label for="email">Email address</label><input id="email" name="email" type="email" maxlength="254" required autocomplete="email" placeholder="you@organization.org"></div><div class="field"><label for="password">Password</label><input id="password" name="password" type="password" minlength="12" required autocomplete="${mode === "register" ? "new-password" : "current-password"}">${mode === "register" ? '<p class="help">At least 12 characters.</p>' : ""}</div>${formError()}<button class="button" type="submit" data-busy="${mode === "register" ? "Creating account…" : "Signing in…"}">${mode === "register" ? "Create account" : "Sign in"}</button></form>`;
  const guidance =
    intent === "respond"
      ? "<p>Sign in to continue to this response form.</p>"
      : intent === "invite"
        ? "<p>Sign in to accept your invitation.</p>"
        : mode === "register"
          ? "<p>Next, you will save a 12-word recovery phrase. You need it if you forget your password.</p>"
          : mode === "recover"
            ? "<p>Use your 12-word phrase to set a new password. You will then get a new phrase to save.</p>"
            : "<p>Sign in to your account.</p>";
  const alternatives =
    mode === "register"
      ? `<p class="help">Already have an account? <a href="${authHref("login")}">Sign in</a></p>`
      : mode === "recover"
        ? `<p class="help">Remember your password? <a href="${authHref("login")}">Sign in</a></p>`
        : `<p class="help">New to Anonce? <a href="${authHref("register")}">Create an account</a></p><p class="help">Forgot your password? <a href="${authHref("recover")}">Recover your account</a></p>`;
  frame(
    `<div class="auth-wrap"><section class="card auth-card">${words ? `<p class="eyebrow">Save this once</p><h1>Your recovery phrase</h1><p>Write these 12 words down somewhere private. You cannot view them again, and you need them if you forget your password.</p><div class="alert"><strong>Keep it secret.</strong> Anyone with this phrase may recover your account. Downloaded copies are sensitive credentials.</div>${recoveryPhrasePanel(words)}<label class="check"><input id="saved" type="checkbox"> I saved my 12-word phrase somewhere safe.</label><button id="continue" class="button" disabled>Continue to Anonce</button>` : `<h1>${title}</h1>${guidance}${body}<div class="divider"></div><div class="auth-links">${alternatives}</div>`}</section></div>`,
    words ? "Save your recovery phrase" : mode === "login" ? "Sign in" : title,
  );
  if (words) {
    bindRecoveryPhraseTools(words);
    document.querySelector("#saved").onchange = (e) =>
      (document.querySelector("#continue").disabled = !e.target.checked);
    document.querySelector("#continue").onclick = () => {
      phrase = null;
      const destination = session ? returnRoute || "/" : "/login";
      returnRoute = null;
      go(destination);
      load();
    };
    return;
  }
  bind("#auth", async (fd) => {
    if (mode === "register") {
      let result = await api.register({
        email: fd.get("email").trim(),
        password: fd.get("password"),
      });
      phrase = result.recoveryWords;
      session = result.session;
      renderAuth("register");
    } else if (mode === "recover") {
      const result = await api.recover({
        email: fd.get("email").trim(),
        words: fd.get("words"),
        newPassword: fd.get("newPassword"),
      });
      phrase = result.recoveryWords;
      session = result.session;
      if (result.reauthenticationRequired)
        toast(
          "Account recovery is complete. Save your new phrase, then sign in with your new password.",
          "success",
        );
      renderAuth("recover");
    } else {
      session = await api.login({
        email: fd.get("email").trim(),
        password: fd.get("password"),
      });
      const destination = returnRoute || "/";
      returnRoute = null;
      go(destination);
    }
  });
}
function renderOrgs() {
  const canManage = canManageMemberships(currentOrg);
  const membersHeading =
    currentOrg && canManage
      ? `<section class="members-section" aria-labelledby="members-heading"><div class="section-row"><div class="members-heading"><p class="members-context">${esc(currentOrg.name)}</p><h2 id="members-heading" class="section-title">Members</h2></div><div class="toolbar"><button class="button secondary small" id="add-toggle" data-icon="user-plus">Add by email</button><button class="button secondary small" id="invite-toggle" data-icon="link-2">Invite link</button></div></div></section>`
      : "";
  const roleOptions = (includeAdmin) =>
    `${includeAdmin ? '<option value="admin">Admin</option>' : ""}<option value="reviewer">Reviewer</option><option value="respondent">Respondent</option>`;
  frame(
    `${head("Organizations", "", orgs.length ? '<button class="button" id="new-org" data-icon="plus">New organization</button>' : "")}<div id="org-form" class="card form-card"${orgs.length ? " hidden" : ""}><h2 class="section-title">${orgs.length ? "New organization" : "Create your first organization"}</h2><form id="create-org" class="form-spaced"><div class="field"><label for="orgname">Organization name</label><input id="orgname" name="name" required maxlength="${MAX_ORGANIZATION_NAME_BYTES}" data-max-bytes="${MAX_ORGANIZATION_NAME_BYTES}" data-limit-label="Organization name"><p class="help">Members see this name.</p></div>${formError()}<button class="button" type="submit" data-busy="Creating…">Create organization</button></form></div>${orgs.length ? `<div class="card org-list">${orgs.map((o) => `<div class="review-row org-row${o.id === currentOrg?.id ? " is-current" : ""}"><div class="org-avatar">${icon("building-2")}</div><div class="review-info org-info"><strong>${esc(o.name)}</strong><div class="org-meta"><span class="org-role">${esc(o.role || "Member")}</span>${statusBadge(o.status || "active")}</div></div><button class="button secondary org-open" data-org="${esc(o.id)}" aria-pressed="${o.id === currentOrg?.id}" aria-label="${o.id === currentOrg?.id ? "Current organization" : "Open"}: ${esc(o.name)}" data-icon="${o.id === currentOrg?.id ? "check" : "arrow-right"}">${o.id === currentOrg?.id ? "Current" : "Open"}</button></div>`).join("")}</div>` : ""}${currentOrg && canManage ? `${membersHeading}<div id="add-area" class="card form-card" hidden><form id="add-member"><div class="inline"><div class="field"><label for="member-email">Member email</label><input id="member-email" name="email" type="email" maxlength="254" required autocomplete="email" placeholder="person@organization.org"></div><div class="field"><label for="member-role">Role</label><select id="member-role" name="role">${roleOptions(currentOrg.role === "owner")}</select></div></div>${formError()}<button class="button" type="submit" data-busy="Adding…">Add member</button><p class="help">This adds an existing account immediately. New members can register first or join with an invite link.</p></form></div><div id="invite-area" class="card form-card" hidden><form id="invite"><div class="inline"><div class="field"><label for="invite-role">Role</label><select id="invite-role" name="role"><option value="reviewer">Reviewer</option><option value="respondent">Respondent</option></select></div><div class="field"><label for="invite-expires">Invite link expires</label><input id="invite-expires" name="expiresAt" type="datetime-local" value="${dt(Date.now() + 7 * 86400000)}" required><p class="help">Up to 30 days from now.</p></div></div>${formError()}<button class="button" type="submit" data-busy="Creating…">Create invite link</button><div id="invite-result"></div></form></div><div id="member-area">${loadingCard("Loading members…")}</div>` : ""}`,
    "Organizations",
  );
  document.querySelectorAll("[data-org]").forEach((button) => {
    if (
      !isApprovedOrganization(orgs.find((org) => org.id === button.dataset.org))
    )
      button.hidden = true;
  });
  bindDisclosure("#new-org", "#org-form");
  bindFormChecks(document.querySelector("#create-org"));
  bind("#create-org", async (fd) => {
    await api.createOrganization({ name: fd.get("name") });
    toast("Organization created.", "success");
    load();
  });
  document.querySelectorAll("[data-org]").forEach(
    (b) =>
      (b.onclick = () => {
        const selected = orgs.find((o) => o.id === b.dataset.org);
        if (!isApprovedOrganization(selected)) return;
        currentOrg = selected;
        resetOrganizationView();
        renderOrgs();
        // Rendering replaces the pressed button; keep keyboard focus in place.
        [...document.querySelectorAll("[data-org]")]
          .find((button) => button.dataset.org === selected.id)
          ?.focus();
      }),
  );
  if (currentOrg && canManage) {
    bindDisclosure("#add-toggle", "#add-area");
    bindDisclosure("#invite-toggle", "#invite-area");
    bind("#add-member", async (fd) => {
      await api.addMember({
        orgId: currentOrg.id,
        email: fd.get("email").trim(),
        role: fd.get("role"),
      });
      toast("Member added.", "success");
      document.querySelector("#add-member").reset();
      loadMembers();
    });
    bind("#invite", async (fd) => {
      const expiresAt = new Date(fd.get("expiresAt")).toISOString(),
        r = await api.createInvite({
          orgId: currentOrg.id,
          role: fd.get("role"),
          expiresAt,
        });
      if (typeof r?.token !== "string" || !r.token)
        throw new Error("Could not create the invite link. Please try again.");
      const link = location.origin + location.pathname + "#/invite/" + r.token;
      const result = document.querySelector("#invite-result");
      result.innerHTML = `<div class="notice invite-notice">Invite link created. Share it with one person: it works once, expires at the time you chose, and anyone who has it can ask to join.<div class="share-box"><input readonly value="${esc(link)}" aria-label="Invite link"><button class="button small" data-icon="copy" type="button" id="copy">Copy</button></div></div>`;
      renderButtonIcons(result);
      const field = result.querySelector("input");
      result.querySelector("#copy").onclick = () =>
        copyText(link, "Invite link", field);
      // Centering keeps the field and Copy button clear of the sticky header
      // and the mobile bottom navigation.
      result.querySelector(".invite-notice").scrollIntoView({
        block: "center",
      });
      field.focus({ preventScroll: true });
      field.select();
      let copied = false;
      try {
        await navigator.clipboard.writeText(link);
        copied = true;
      } catch {
        // The link stays visible and selected for a manual copy.
      }
      toast(
        copied
          ? "Invite link created and copied."
          : "Invite link created. Copy it from the field.",
        "success",
      );
    });
    loadMembersIfAllowed(currentOrg, loadMembers);
  }
}
async function loadMembers() {
  const organization = currentOrg,
    orgId = organization.id;
  const box = document.querySelector("#member-area");
  try {
    const rows = (await api.listMembers({ orgId })).items;
    if (!box.isConnected || currentOrg?.id !== orgId) return;
    const owner = organization.role === "owner";
    const admin = organization.role === "admin";
    box.innerHTML = rows.length
      ? `<div class="card member-table-card"><div class="table-wrap"><table class="simple-table"><thead><tr><th>Email</th><th>Role</th><th>Status</th>${owner || admin ? "<th>Actions</th>" : ""}</tr></thead><tbody>${rows
          .map((m) => {
            const memberId = m.id || m.memberId;
            const memberRole = String(m.role || "member").toLowerCase();
            const memberStatus = String(
              m.status || m.state || "active",
            ).toLowerCase();
            const manageable = owner
              ? memberRole !== "owner"
              : admin && !["owner", "admin"].includes(memberRole);
            const editableRole =
              owner && memberRole !== "owner" && memberStatus === "approved";
            const canRevoke = manageable && memberStatus !== "revoked";
            return `<tr><td data-label="Email"><span class="member-email">${icon("mail")}<span>${esc(m.email || "Email unavailable")}</span></span></td><td data-label="Role">${editableRole ? `<label class="sr-only" for="role-${esc(memberId)}">Role for ${esc(m.email || "member")}</label><select id="role-${esc(memberId)}" data-role="${esc(memberId)}" aria-label="Role for ${esc(m.email || "member")}">${owner ? `<option value="admin" ${memberRole === "admin" ? "selected" : ""}>Admin</option>` : ""}<option value="reviewer" ${memberRole === "reviewer" ? "selected" : ""}>Reviewer</option><option value="respondent" ${memberRole === "respondent" ? "selected" : ""}>Respondent</option></select>` : `<span class="member-role">${esc(m.role || "Member")}</span>`}</td><td data-label="Status">${statusBadge(memberStatus)}</td>${owner || admin ? `<td class="member-actions" data-label="Actions">${manageable && memberStatus === "pending" ? `<button class="icon-btn" data-approve="${esc(memberId)}" aria-label="Approve ${esc(m.email || "member")}" title="Approve">${icon("check")}</button>` : ""}${canRevoke ? `<button class="icon-btn danger-icon" data-revoke="${esc(memberId)}" aria-label="Revoke ${esc(m.email || "member")}" title="Revoke">${icon("trash-2")}</button>` : ""}</td>` : ""}</tr>`;
          })
          .join("")}</tbody></table></div></div>`
      : emptyCard("No members yet", "Members you add or approve appear here.");
    box.querySelectorAll("[data-role]").forEach((select) =>
      select.addEventListener("change", async () => {
        select.disabled = true;
        try {
          await api.changeMemberRole({
            orgId,
            memberId: select.dataset.role,
            role: select.value,
          });
          toast("Member role updated.", "success");
        } catch (e) {
          toast(say(e));
        }
        // Reload either way so the list always shows the saved role.
        loadMembers();
      }),
    );
    box.querySelectorAll("[data-approve]").forEach(
      (b) =>
        (b.onclick = async () => {
          const unlock = lockControl(b);
          try {
            await api.approveMember({
              orgId,
              memberId: b.dataset.approve,
            });
            toast("Member approved.", "success");
            loadMembers();
          } catch (e) {
            toast(say(e));
            unlock();
          }
        }),
    );
    box.querySelectorAll("[data-revoke]").forEach(
      (b) =>
        (b.onclick = async () => {
          const member = rows.find(
            (m) => (m.id || m.memberId) === b.dataset.revoke,
          );
          if (
            !confirm(
              `Revoke ${member?.email || "this member"}? They lose access to this organization’s reviews but keep anything they already received.`,
            )
          )
            return;
          const unlock = lockControl(b);
          try {
            await api.revokeMember({
              orgId,
              memberId: b.dataset.revoke,
            });
            toast("Membership revoked.", "success");
            loadMembers();
          } catch (e) {
            toast(say(e));
            unlock();
          }
        }),
    );
  } catch (e) {
    if (!box.isConnected || currentOrg?.id !== orgId) return;
    box.innerHTML = errorCard(
      "Members could not be loaded",
      "Try again shortly.",
      retryButton("data-retry-members"),
    );
    renderButtonIcons(box);
    box.querySelector("[data-retry-members]").onclick = () => {
      box.innerHTML = loadingCard("Loading members…");
      loadMembers();
    };
    toast(say(e));
  }
}
async function renderAccount() {
  frame(
    `${head("Account & recovery", session.email ? `Signed in as ${session.email}` : "")}<section class="card form-card"><h2 class="section-title">Change password</h2><form id="password" class="form-spaced"><div class="field"><label>Current password</label><input type="password" name="currentPassword" required autocomplete="current-password"></div><div class="field"><label>New password</label><input type="password" name="newPassword" minlength="12" required autocomplete="new-password"><p class="help">At least 12 characters.</p></div>${formError()}<button class="button" type="submit" data-busy="Updating…">Update password</button></form></section><section class="card form-card"><h2 class="section-title">Recovery phrase</h2><p class="subtitle">Replacing it disables your old phrase.</p><form id="rotate" class="form-spaced"><div class="field"><label>Confirm with current password</label><input type="password" name="currentPassword" required autocomplete="current-password"></div>${formError()}<button class="button secondary" type="submit" data-busy="Replacing…">Replace recovery phrase</button></form><div id="new-phrase"></div></section><section class="card form-card account-row"><div><h2 class="section-title">Sign out</h2><p class="subtitle">You will need your password to sign in again.</p></div><button id="logout" class="button secondary">Sign out</button></section>`,
    "Account",
  );
  bind("#password", async (fd) => {
    const result = await api.changePassword({
      currentPassword: fd.get("currentPassword"),
      newPassword: fd.get("newPassword"),
    });
    if (result?.reauthenticationRequired) {
      toast(
        "Password changed. Sign in again with your new password.",
        "success",
      );
      session = null;
      go("/login");
      return;
    }
    document.querySelector("#password").reset();
    document.querySelector("#password .form-error").textContent = "";
    toast("Password updated.", "success");
  });
  bind("#rotate", async (fd) => {
    if (phrase && !protectRecoveryPhrase()) return;
    const r = await api.rotateRecovery({
      currentPassword: fd.get("currentPassword"),
    });
    session = r.session;
    phrase = r.recoveryWords;
    toast(
      r.reauthenticationRequired
        ? "Recovery phrase replaced. Save it now, then sign in again with your current password."
        : "Recovery phrase replaced. Save your new phrase.",
      "success",
    );
    document.querySelector("#new-phrase").innerHTML =
      `<div class="alert"><strong>Save your new phrase now.</strong> The old phrase is replaced. Copies and downloaded files are sensitive recovery credentials.</div>${recoveryPhrasePanel(phrase, "rotated-recovery")}<label class="check"><input id="rotated-saved" type="checkbox"> I saved my new 12-word phrase somewhere safe.</label>`;
    renderButtonIcons(document.querySelector("#new-phrase"));
    bindRecoveryPhraseTools(phrase, "rotated-recovery");
    document.querySelector("#rotated-saved").onchange = (e) => {
      if (e.target.checked && e.target.isConnected && phrase) {
        phrase = null;
        document.querySelector("#new-phrase").innerHTML =
          '<div class="notice">Recovery phrase hidden. Keep your saved copy private.</div>';
        if (!r.session) {
          toast("Sign in with your current password to continue.", "success");
          go("/login");
        }
      }
    };
  });
  document.querySelector("#logout").onclick = async () => {
    if (!protectRecoveryPhrase()) return;
    const unlock = lockControl(
      document.querySelector("#logout"),
      "Signing out…",
    );
    try {
      await api.logout();
      session = null;
      toast("Signed out.", "success");
      go("/login");
    } catch (error) {
      toast(say(error));
      unlock();
    }
  };
}
function readReviewQuestions() {
  return [...document.querySelectorAll(".question")].map((question) => {
    const type = question.querySelector("[name=qtype]").value;
    return {
      text: question.querySelector("[name=qtext]").value,
      type,
      required: question.querySelector("[name=qrequired]").checked,
      // Text questions have no choices. Choices typed before switching type
      // stay in the hidden field in case the author switches back.
      options:
        type === "text"
          ? []
          : question
              .querySelector("[name=qoptions]")
              .value.split("\n")
              .map((option) => option.trim())
              .filter(Boolean),
    };
  });
}
function syncQuestionChoices(question, limits) {
  const isChoice = question.querySelector("[name=qtype]").value !== "text";
  const choices = question.querySelector("[name=qoptions]");
  question.querySelector("[data-choices]").hidden = !isChoice;
  const options = choices.value
    .split("\n")
    .map((option) => option.trim())
    .filter(Boolean);
  let message = "";
  if (isChoice && options.length < 2)
    message = "Add at least two choices, one per line.";
  else if (isChoice && options.length > limits.max_choices)
    message = `Use at most ${limits.max_choices} choices.`;
  else if (
    isChoice &&
    options.some((option) => utf8Length(option) > limits.max_choice_label_bytes)
  )
    message = `Keep each choice within ${limits.max_choice_label_bytes} bytes. Letters outside basic English use up to 4 bytes each.`;
  choices.setCustomValidity(message);
}
// maxlength counts UTF-16 units, which never exceed UTF-8 bytes, so it only
// stops oversized pastes. The protocol limits are in bytes: report the real
// size so the author knows how much to cut.
function checkByteLimit(field) {
  const max = Number(field.dataset.maxBytes);
  const used = utf8Length(field.value);
  field.setCustomValidity(
    used > max
      ? `${field.dataset.limitLabel} is ${used} bytes; the limit is ${max}. Letters outside basic English use up to 4 bytes each. Shorten the text.`
      : "",
  );
}
function checkSchedule(form) {
  const { opensAt, closesAt } = form.elements;
  closesAt.setCustomValidity(
    opensAt.value && closesAt.value && closesAt.value <= opensAt.value
      ? "Closing time must be after opening time."
      : "",
  );
}
// Fields added later, such as new questions, are covered by the delegated
// listener; fields already on the page are checked once here.
function bindFormChecks(form) {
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
function bindQuestionControls(limits) {
  const list = document.querySelector("#questions");
  const addButton = document.querySelector("#add-question");
  if (!list || !addButton) return;
  const update = () => {
    const questions = [...list.querySelectorAll(".question")];
    addButton.disabled = questions.length >= limits.max_questions;
    document.querySelector("#question-limit").textContent =
      `${questions.length} of ${limits.max_questions} questions`;
    questions.forEach((question, index) => {
      question.querySelector("[data-question-number]").textContent =
        `Question ${index + 1}`;
      question
        .querySelector("[data-remove]")
        .setAttribute("aria-label", `Remove question ${index + 1}`);
      syncQuestionChoices(question, limits);
    });
  };
  update();
  addButton.addEventListener("click", () => {
    if (list.querySelectorAll(".question").length >= limits.max_questions)
      return;
    list.insertAdjacentHTML(
      "beforeend",
      questionHTML(
        { text: "", type: "text", required: false, options: [] },
        limits.max_question_label_bytes,
      ),
    );
    enhanceFields(list.lastElementChild);
    update();
    list.lastElementChild.querySelector("[name=qtext]").focus();
  });
  list.addEventListener("click", (event) => {
    // The click usually lands on the icon inside the button.
    const removeButton = event.target.closest("[data-remove]");
    if (!removeButton) return;
    const question = removeButton.closest(".question");
    const neighbor =
      question.nextElementSibling || question.previousElementSibling;
    question.remove();
    update();
    (neighbor?.querySelector("[name=qtext]") || addButton).focus();
  });
  for (const type of ["input", "change"])
    list.addEventListener(type, (event) => {
      if (event.target.matches("[name=qtype],[name=qoptions]"))
        syncQuestionChoices(event.target.closest(".question"), limits);
    });
}
function reviewPreview(title, description, questions) {
  return `<div class="card response-card"><h2>${esc(title || "Untitled review")}</h2>${description ? `<p class="subtitle">${esc(description)}</p>` : ""}${questions.map((q) => `<div class="question-preview"><strong><span>${esc(q.text || "Question")}</span>${q.required ? '&nbsp;<span class="required-indicator" aria-hidden="true">*</span><span class="sr-only"> required</span>' : ""}</strong><div class="answer-options">${q.type === "text" ? '<textarea aria-label="Answer preview" disabled></textarea>' : q.options.map((o) => `<label class="answer-option"><input type="${q.type === "multiple" ? "checkbox" : "radio"}" disabled> ${esc(o)}</label>`).join("")}</div></div>`).join("")}</div>`;
}
async function renderReview(id, tab, isCurrent) {
  if (id === "new") {
    if (session?.scope !== "full" || !canCreateReviews(currentOrg)) {
      go("/");
      return;
    }
    const limits = await api.getLimits();
    if (!isCurrent()) return;
    let createdReview = null;
    // Keep setup local until submission; navigation must not create a draft.
    frame(
      `${head("Create a review", "")}<section class="card form-card"><form id="review-setup">${reviewFields({ descriptionLimit: limits.max_description_bytes, maxQuestionLabelBytes: limits.max_question_label_bytes })}${formError(true)}<div class="toolbar"><button class="button" type="submit" data-busy="Creating…">Create review</button></div></form></section>`,
      "Create review",
    );
    bind("#review-setup", async (fd) => {
      const questions = readReviewQuestions();
      if (!createdReview)
        createdReview = await api.createReview({
          orgId: currentOrg.id,
          title: fd.get("title"),
          maxResponses: Number(fd.get("maxResponses")),
        });
      try {
        // Refresh the revision on retries: a timed-out update may have committed.
        if (createdReview.needsRevisionRefresh) {
          const latest = await api.getReview({ reviewId: createdReview.id });
          createdReview.revision = latest.revision;
        }
        await api.updateReview({
          reviewId: createdReview.id,
          expectedRevision: createdReview.revision,
          title: fd.get("title"),
          description: fd.get("description"),
          maxResponses: Number(fd.get("maxResponses")),
          opensAt: fd.get("opensAt")
            ? new Date(fd.get("opensAt")).toISOString()
            : null,
          closesAt: fd.get("closesAt")
            ? new Date(fd.get("closesAt")).toISOString()
            : null,
          questions,
        });
      } catch (error) {
        createdReview.needsRevisionRefresh = true;
        document.querySelector("#review-setup .form-error").textContent =
          `Could not save the review setup. Your entries are still here; try again. ${say(error)}`;
        return;
      }
      toast("Review created.", "success");
      go(`/review/${encodeURIComponent(createdReview.id)}/edit`);
    });
    bindFormChecks(document.querySelector("#review-setup"));
    bindQuestionControls(limits);
    return;
  }
  try {
    const loadedReview = await api.getReview({ reviewId: id });
    if (!isCurrent()) return;
    review = loadedReview;
  } catch (e) {
    if (!isCurrent()) return;
    if (isPermissionError(e)) {
      go("/");
      return;
    }
    frame(
      `${head("Review", "")}${errorCard("This review is unavailable", "Its content could not be loaded or decrypted. Try again, or go back to your overview.", `<div class="toolbar">${retryButton()}${button("Back to overview", "", "ghost")}</div>`)}`,
      "Review",
    );
    return;
  }
  if (!isCurrent()) return;
  if (review.contentState === "locked") {
    go("/");
    return;
  }
  const reviewOrgId = review.org_id || review.orgId;
  currentOrg =
    orgs.find((organization) => organization.id === reviewOrgId) || null;
  if (
    !currentOrg ||
    session?.scope !== "full" ||
    !isApprovedOrganization(currentOrg)
  ) {
    go("/");
    return;
  }
  const canManage = isReviewOwner(review);
  const canReviewResponses = canManage;
  const limits = await api.getLimits();
  const maxDescriptionBytes = limits.max_description_bytes;
  const maxQuestions = limits.max_questions;
  const maxQuestionLabelBytes = limits.max_question_label_bytes;
  if (!canManage && !canReviewResponses) {
    if (review.status === "published" || review.status === "open") {
      go(`/respond/${encodeURIComponent(id)}`);
    } else go("/");
    return;
  }
  let status = review.status || "draft";
  let responseResult = null,
    responseError = "";
  if (tab === "results") {
    try {
      responseResult = await api.listResponses({ reviewId: id });
    } catch (e) {
      if (!isCurrent()) return;
      responseError = say(e);
    }
  }
  if (!isCurrent()) return;
  const isDraft = status === "draft";
  const isOpen = status === "published" || status === "open";
  const showResults = tab === "results" && canReviewResponses;
  frame(
    `${headWithBadge(review.title || "Untitled review", statusBadge(status), review.revision !== undefined ? "Revision " + review.revision : "Review", `<div class="toolbar">${canManage ? (isDraft ? '<button class="button" id="publish">Publish review</button>' : isOpen ? '<button class="button secondary" id="close">Close review</button>' : "") : ""}</div>`)}${canManage && isDraft ? '<p class="member-help">Publishing gives all currently approved organization members access to the questions. Members approved later need a future review.</p>' : ""}<nav class="tabs" aria-label="Review sections">${canManage ? `<a href="#/review/${encodeURIComponent(id)}/edit" ${showResults ? "" : 'class="active" aria-current="page"'}>Questions</a>` : ""}${canReviewResponses ? `<a href="#/review/${encodeURIComponent(id)}/results" ${showResults ? 'class="active" aria-current="page"' : ""}>Responses</a>` : ""}</nav>${showResults ? `<div id="response-results" aria-live="polite" tabindex="-1">${renderResponseResults(responseResult, responseError, review)}</div>` : !canManage ? "" : isDraft ? `<section class="card form-card"><form id="edit-review">${reviewFields({ descriptionLimit: maxDescriptionBytes, maxQuestionLabelBytes, review })}${formError()}<div class="form-actions"><div class="toolbar"><button class="button" type="submit" data-busy="Saving…">Save draft</button><button class="button secondary" type="button" id="preview">Preview</button></div><p class="footnote">Changes are saved only when you select Save draft.</p></div></form></section><div id="preview-area"></div>` : `<p class="member-help">Questions cannot be changed after a review is published.</p>${reviewPreview(review.title, review.description, review.questions || [])}`}`,
    "Review",
  );
  const draftValues = () => {
    const form = document.querySelector("#edit-review");
    return form ? JSON.stringify([...new FormData(form)]) : "";
  };
  const savedDraftValues = draftValues();
  if (responseError) toast(responseError);
  document
    .querySelector("#retry-responses")
    ?.addEventListener("click", () => renderReview(id, "results", isCurrent));
  const loadMoreResponses = async (event) => {
    const unlock = lockControl(event.currentTarget, "Loading…");
    try {
      const page = await api.listResponses({
        reviewId: id,
        after: responseResult.next,
      });
      if (!isCurrent()) return;
      responseResult = {
        items: [...responseResult.items, ...page.items],
        next: page.next,
      };
      const panel = document.querySelector("#response-results");
      panel.innerHTML = renderResponseResults(responseResult, "", review);
      renderButtonIcons(panel);
      bindResponseExports(id, isCurrent);
      panel
        .querySelector("#load-more-responses")
        ?.addEventListener("click", loadMoreResponses);
    } catch (e) {
      if (!isCurrent()) return;
      toast(say(e));
      unlock();
    }
  };
  document
    .querySelector("#load-more-responses")
    ?.addEventListener("click", loadMoreResponses);
  document
    .querySelector("#publish")
    ?.addEventListener("click", async (event) => {
      if (draftValues() !== savedDraftValues) {
        toast("Save your draft first. Publishing uses the last saved version.");
        return;
      }
      if (!review.questions?.length) {
        toast(
          "Add at least one question and save your draft before publishing.",
        );
        return;
      }
      const unlock = lockControl(event.currentTarget, "Publishing…");
      try {
        await api.publishReview({
          reviewId: id,
          expectedRevision: review.revision,
        });
        toast("Review published.", "success");
        load();
      } catch (e) {
        toast(say(e));
        unlock();
      }
    });
  document.querySelector("#close")?.addEventListener("click", async (event) => {
    if (
      !confirm(
        "Close this review? It will stop accepting new responses, and it cannot be reopened.",
      )
    )
      return;
    const unlock = lockControl(event.currentTarget, "Closing…");
    try {
      await api.closeReview({
        reviewId: id,
        expectedRevision: review.revision,
      });
      toast("Review closed.", "success");
      load();
    } catch (e) {
      toast(say(e));
      unlock();
    }
  });
  bind("#edit-review", async (fd) => {
    const questions = readReviewQuestions();
    await api.updateReview({
      reviewId: id,
      expectedRevision: review.revision,
      title: fd.get("title"),
      description: fd.get("description"),
      maxResponses: Number(fd.get("maxResponses")),
      opensAt: fd.get("opensAt")
        ? new Date(fd.get("opensAt")).toISOString()
        : null,
      closesAt: fd.get("closesAt")
        ? new Date(fd.get("closesAt")).toISOString()
        : null,
      questions,
    });
    toast("Review draft saved.", "success");
    load();
  });
  bindFormChecks(document.querySelector("#edit-review"));
  bindQuestionControls(limits);
  document.querySelector("#preview")?.addEventListener("click", () => {
    const data = new FormData(document.querySelector("#edit-review"));
    const area = document.querySelector("#preview-area");
    area.innerHTML = `<div class="section-row"><h2 class="section-title" tabindex="-1">Preview</h2></div>${reviewPreview(data.get("title"), data.get("description"), readReviewQuestions())}`;
    const heading = area.querySelector("h2");
    heading.focus({ preventScroll: true });
    heading.scrollIntoView({ block: "center" });
  });
  bindResponseExports(id, isCurrent);
}
function bindResponseExports(id, isCurrent) {
  for (const [fmt, idbtn] of [
    ["json", "export-json"],
    ["csv", "export-csv"],
  ])
    document
      .querySelector("#" + idbtn)
      ?.addEventListener("click", async (event) => {
        const unlock = lockControl(event.currentTarget, "Preparing…");
        try {
          const f = await api.exportResponses({ reviewId: id, format: fmt });
          if (!isCurrent()) return;
          downloadBlob(f.blob, f.filename);
          toast(`${fmt.toUpperCase()} export download started.`, "success");
        } catch (e) {
          if (isCurrent()) toast(say(e));
        } finally {
          unlock();
        }
      });
}
function renderResponseResults(result, error, r) {
  if (error)
    return errorCard(
      "Could not load responses",
      "Try again shortly.",
      retryButton('id="retry-responses"'),
    );
  const items = Array.isArray(result.items) ? result.items : [],
    questions = r.questions || [];
  if (!items.length)
    return `${emptyCard("No responses yet", r.status === "draft" ? "Publish this review to start collecting responses." : "Accepted responses will appear here.")}${result.next ? '<button class="button secondary load-more" id="load-more-responses">Load more responses</button>' : ""}`;
  return `<div class="section-row"><div><h2 class="section-title">Responses</h2><p class="subtitle">${items.length} ${items.length === 1 ? "response" : "responses"} loaded${result.next ? ". More responses are available." : ""}</p></div><div class="toolbar export-toolbar"><button class="button secondary small" data-icon="download" id="export-json">Export JSON</button><button class="button secondary small" data-icon="download" id="export-csv">Export CSV</button></div></div><div class="review-list">${items
    .map(
      (item, index) =>
        `<article class="card form-card response-content-card"><div class="question-top"><strong>Response ${index + 1}</strong><span class="help">${item.acceptedAt ? esc(formatReceiptTime(item.acceptedAt)) : ""}</span></div>${
          item.status === "invalid"
            ? '<p class="alert alert-danger" role="status">This response could not be decrypted or validated.</p>'
            : questions
                .map((q) => {
                  const answer = (item.answers || []).find(
                      (a) => a.questionId === q.id,
                    ),
                    value = answer?.value;
                  return `<div class="question-preview"><strong>${esc(q.text || "Question")}</strong><p class="answer-copy">${value === undefined || value === null || value.length === 0 ? "No answer" : esc(Array.isArray(value) ? value.join(", ") : value)}</p></div>`;
                })
                .join("")
        }${(item.answers || [])
          .filter((a) => !questions.some((q) => q.id === a.questionId))
          .map(
            (a) =>
              `<div class="question-preview"><strong>Answer</strong><p class="answer-copy">${esc(Array.isArray(a.value) ? a.value.join(", ") : (a.value ?? ""))}</p></div>`,
          )
          .join("")}</article>`,
    )
    .join(
      "",
    )}</div>${result.next ? '<button class="button secondary load-more" id="load-more-responses">Load more responses</button>' : ""}`;
}
function questionHTML(q = {}, maxLabelBytes) {
  return `<div class="question"><div class="question-top"><strong data-question-number>Question</strong><button class="icon-btn danger-icon" type="button" data-remove aria-label="Remove question">${icon("trash-2")}</button></div><div class="field"><label>Question text</label><input name="qtext" required maxlength="${maxLabelBytes}" data-max-bytes="${maxLabelBytes}" data-limit-label="Question text" value="${esc(q.text)}"></div><div class="inline"><div class="field"><label>Answer type</label><select name="qtype"><option value="text" ${q.type === "text" ? "selected" : ""}>Text</option><option value="single" ${q.type === "single" ? "selected" : ""}>Choose one</option><option value="multiple" ${q.type === "multiple" ? "selected" : ""}>Choose multiple</option></select></div><label class="check question-required"><input name="qrequired" type="checkbox" ${q.required ? "checked" : ""}> Required</label></div><div class="field" data-choices${q.type === "single" || q.type === "multiple" ? "" : " hidden"}><label>Choices <span class="help">(one per line, at least two)</span></label><textarea name="qoptions">${esc((q.options || []).join("\n"))}</textarea></div></div>`;
}
function dt(v) {
  if (!v) return "";
  let d = new Date(v);
  return isNaN(d)
    ? ""
    : new Date(d.getTime() - d.getTimezoneOffset() * 60000)
        .toISOString()
        .slice(0, 16);
}
async function renderRespond(id, isCurrent) {
  let r;
  try {
    r = await api.getReview({ reviewId: id });
  } catch (e) {
    if (!isCurrent()) return;
    frame(
      `${head("Respond", "")}${errorCard("This review is unavailable", "We couldn’t load this review. Try again shortly.")}`,
      "Respond",
    );
    toast(say(e));
    return;
  }
  if (!isCurrent()) return;
  if (r.contentState === "locked" || !Array.isArray(r.questions)) {
    frame(
      `${head("Respond", "")}${emptyCard(
        "This review could not be opened",
        "Its content is locked or could not be verified for your membership.",
        button("Back to overview", ""),
        "triangle-alert",
      )}`,
      "Respond",
    );
    return;
  }
  const questions = r.questions || [];
  frame(
    `<section class="card response-card"><p class="eyebrow">Anonymous feedback</p><h1>${esc(r.title || "Share your thoughts")}</h1>${r.description ? `<p class="subtitle">${esc(r.description)}</p>` : ""}<form id="respond"><div class="alert">Your response is submitted without account credentials. You can respond only while the review is open and within its response limit.</div>${questions.map((q, i) => `<fieldset class="question-preview answer-group"><legend class="label">${esc(q.text)}${q.required ? '&nbsp;<span class="required-indicator" aria-hidden="true">*</span><span class="sr-only"> required</span>' : ""}</legend><div class="answer-options">${q.type === "text" ? `<textarea id="answer-${i}" name="q-${i}" aria-label="${esc(q.text)}" ${q.required ? "required" : ""} maxlength="5000"></textarea>` : (q.options || []).map((o, j) => `<label class="answer-option"><input name="q-${i}" type="${q.type === "multiple" ? "checkbox" : "radio"}" value="${esc(o)}" ${q.required && q.type === "single" && j === 0 ? "required" : ""}${q.required && q.type === "multiple" ? ` aria-describedby="q-error-${i}"` : ""}> ${esc(o)}</label>`).join("") + (q.required && q.type === "multiple" ? `<p class="form-error" id="q-error-${i}" role="alert"></p>` : "")}</div></fieldset>`).join("")}${formError()}<div class="form-actions"><button class="button" type="submit" data-busy="Sending…">Send response</button><p class="footnote">Anonce cannot prevent network or timing correlation. Avoid identifying details in answers.</p></div></form><div id="receipt"></div></section>`,
    "Respond",
  );
  const reportGroupValidity = (name) => {
    const group = [
      ...document.querySelectorAll(`#respond input[name="${name}"]`),
    ];
    const valid = group.some((x) => x.checked);
    group[0]?.setCustomValidity(valid ? "" : "Choose at least one answer.");
    group.forEach((x) => x.setAttribute("aria-invalid", String(!valid)));
    const message = document.querySelector(
      `#q-error-${name.replace("q-", "")}`,
    );
    if (message)
      message.textContent = valid ? "" : "Choose at least one answer.";
  };
  document
    .querySelectorAll("#respond input[type=checkbox]")
    .forEach((input) =>
      input.addEventListener("change", () => reportGroupValidity(input.name)),
    );
  document.querySelector("#respond").addEventListener("submit", (e) => {
    for (const q of questions) {
      if (q.required && q.type === "multiple")
        reportGroupValidity(`q-${questions.indexOf(q)}`);
    }
    if (!e.currentTarget.reportValidity()) {
      e.preventDefault();
      e.stopImmediatePropagation();
    }
  });
  bind("#respond", async (fd) => {
    const answers = questions.map((q, i) => ({
      questionId: q.id,
      index: i,
      value: q.type === "multiple" ? fd.getAll(`q-${i}`) : fd.get(`q-${i}`),
    }));
    let p, result;
    try {
      p = await api.prepareResponse({
        reviewId: id,
        answers,
      });
      if (!isCurrent()) return;
      result = await api.submitResponse({ pendingId: p.pendingId });
      if (!isCurrent()) return;
    } catch (e) {
      if (isCurrent()) toast(say(e));
      return;
    }
    const box = document.querySelector("#receipt");
    if (result.status === "pending") {
      const pendingId = result.pendingId || p.pendingId;
      box.innerHTML = `<div class="alert pending-alert"><p>Your response is still processing. You can return to this signed-in browser later and check its status.</p><p><button type="button" class="button secondary" id="retry">Check status</button> <span id="pending-state" role="status"></span></p></div>`;
      renderButtonIcons(box);
      document.querySelector("#respond").hidden = true;
      document.querySelector("#retry").onclick = async () => {
        const btn = document.querySelector("#retry"),
          state = document.querySelector("#pending-state");
        btn.disabled = true;
        try {
          let x = await api.lookupReceipt({ pendingId });
          if (!isCurrent()) return;
          if (x.status !== "accepted")
            x = await api.submitResponse({ pendingId });
          if (!isCurrent()) return;
          if (x.status === "accepted") {
            box.innerHTML = receiptHTML(x.receipt);
            renderButtonIcons(box);
            document.querySelector("#receipt-heading")?.focus();
          } else
            state.textContent =
              "Still processing. You can check again shortly.";
        } catch (e) {
          if (isCurrent()) toast(say(e));
        } finally {
          if (isCurrent() && document.querySelector("#retry"))
            document.querySelector("#retry").disabled = false;
        }
      };
    } else {
      document.querySelector("#respond").hidden = true;
      box.innerHTML = receiptHTML(result.receipt);
      renderButtonIcons(box);
      document.querySelector("#receipt-heading")?.focus();
    }
  });
}
load();
