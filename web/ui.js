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
      target.style.visibility = "hidden";
  },
  true,
);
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
const isWorkspaceRouteAllowed = (account, route) =>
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
async function copyText(value, label = "Text") {
  try {
    if (!navigator.clipboard?.writeText)
      throw new Error("Clipboard unavailable");
    await navigator.clipboard.writeText(value);
    toast(`${label} copied.`, "success");
  } catch {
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
  return `<section class="notice receipt-notice" aria-labelledby="receipt-heading"><h2 id="receipt-heading">Response accepted</h2><p class="receipt-status" role="status">Receipt signature verified</p><p>${acceptedTime}</p><p>Your response was accepted. The signed receipt confirms acceptance, not what your response said.</p></section>`;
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
function frame(body, title = "Workspace") {
  root.setAttribute("aria-busy", "false");
  const sourceURL = esc(api.getSourceURL());
  const sourceLink = `<a class="source-link" href="${sourceURL}" target="_blank" rel="noopener noreferrer">${icon("arrow-up-right")} Source code</a>`;
  const active = path()[0];
  const workspaceLabel =
    session && currentOrg
      ? `<div class="workspace-label" aria-label="Current workspace: ${esc(currentOrg.name || "Organization")}"><span class="workspace-icon">${icon("building-2")}</span><strong>${esc(currentOrg.name || "Organization")}</strong></div>`
      : "";
  root.innerHTML = `<a class="skip-link" href="#main-content">Skip to main content</a><div class="shell"><header class="site-header"><a class="brand" href="#/" aria-label="Anonce home"><picture><source srcset="./assets/branding/anonce-logo-on-dark.svg" media="(prefers-color-scheme: dark)"><img class="brand-logo" src="./assets/branding/anonce-logo-on-light.svg" alt="Anonce"></picture></a>${workspaceLabel}<nav class="nav" aria-label="Workspace"><a href="#/" aria-label="Overview" ${!active ? 'aria-current="page"' : ""} class="${!active ? "active" : ""}"><span class="nav-item">${icon("house")}<span>Overview</span></span></a><a href="#/orgs" aria-label="Organizations" ${active === "orgs" ? 'aria-current="page"' : ""} class="${active === "orgs" ? "active" : ""}"><span class="nav-item">${icon("building-2")}<span>Organizations</span></span></a><a href="#/account" aria-label="Account and recovery" ${active === "account" ? 'aria-current="page"' : ""} class="${active === "account" ? "active" : ""}"><span class="nav-item">${icon("user-round")}<span class="nav-label"><span>Account</span><span class="nav-detail">&amp; recovery</span></span></span></a></nav><div class="header-account">${session ? esc(session.email || "Member") : '<a href="#/login">Sign in</a>'}</div></header><main class="main" id="main-content" tabindex="-1"><div class="content">${body}</div></main><footer class="site-footer"><p>Responses are designed to be anonymous. See your organization’s privacy policy for its trust assumptions.</p>${sourceLink}</footer></div>`;
  if (session?.scope !== "full")
    root
      .querySelectorAll('.nav a[href="#/"], .nav a[href="#/orgs"]')
      .forEach((link) => link.remove());
  renderButtonIcons();
  root.querySelector(".skip-link").addEventListener("click", (event) => {
    event.preventDefault();
    const main = root.querySelector("#main-content");
    main.focus();
    main.scrollIntoView({ block: "start" });
  });
  root.querySelectorAll("label:not([for])").forEach((label) => {
    if (label.querySelector("input,select,textarea")) return;
    const control = label.nextElementSibling?.matches("input,select,textarea")
      ? label.nextElementSibling
      : label.parentElement?.querySelector("input,select,textarea");
    if (!control) return;
    if (!control.id)
      control.id = `field-${Math.random().toString(36).slice(2)}`;
    label.htmlFor = control.id;
  });
  root.querySelectorAll(".field label").forEach((label) => {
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
  const currentRouteHash = routeHash();
  if (currentRouteHash !== lastFocusedRouteHash) {
    lastFocusedRouteHash = currentRouteHash;
    const main = root.querySelector("#main-content");
    const heading = main.querySelector("h1");
    if (heading) heading.tabIndex = -1;
    (heading || main).focus({ preventScroll: true });
  }
}
function head(title, sub, action = "") {
  return `<div class="page-head"><div><h1>${esc(title)}</h1>${sub ? `<p class="subtitle">${esc(sub)}</p>` : ""}</div>${action}</div>`;
}
function headWithBadge(title, badge, detail, action = "") {
  return `<div class="page-head"><div><h1>${esc(title)}</h1><p class="subtitle">${badge} ${esc(detail)}</p></div>${action}</div>`;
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
  return `<div class="word-grid">${words.map((w, i) => `<div class="word"><b>${String(i + 1).padStart(2, "0")}</b>${esc(w)}</div>`).join("")}</div><div class="recovery-actions"><button id="${prefix}-copy" class="button secondary" data-icon="copy" type="button">${icon("copy")}Copy phrase</button><button id="${prefix}-download" class="button secondary" data-icon="download" type="button">${icon("download")}Download .txt</button></div>`;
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
        toast("Phrase copied.", "success");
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
      setButtonText(b, "Please wait…");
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
      emptyCard(
        "Unsupported response link",
        "Open this review from your signed-in dashboard instead.",
      ),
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
      `${head("Overview", "")}<section class="card empty overview-loading" role="status" aria-live="polite" aria-busy="true"><span class="loading-indicator" aria-hidden="true"></span><span>Loading your overview…</span></section>`,
      "Overview",
    );
  }
  if (!isWorkspaceRouteAllowed(session, route[0])) {
    frame(
      emptyCard(
        "Workspace unavailable",
        "Your account is in recovery mode. Return to account settings to finish recovery.",
        button("Account & recovery", "account"),
      ),
      "Workspace",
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
      `${head("You’re invited", "")}<section class="card form-card"><button class="button" id="accept-invite">Accept invitation</button></section>`,
      "Invitation",
    );
    document.querySelector("#accept-invite").onclick = async () => {
      try {
        await api.acceptInvite({ token: p[1] });
        go("/orgs");
        load();
      } catch (e) {
        toast(say(e));
      }
    };
    return;
  }
  if (p[0] === "account") return renderAccount();
  if (p[0] === "orgs") return renderOrgs();
  if (p[0] === "review" && p[1]) return renderReview(p[1], p[2], isCurrentLoad);
  if (organizationError) {
    frame(
      `${head("Organizations unavailable", "We couldn’t load your organizations. Try again shortly.")}`,
      "Overview",
    );
    toast(organizationError);
    return;
  }
  if (!currentOrg) {
    const hasMemberships = orgs.length > 0;
    frame(
      hasMemberships
        ? `${head("Organization access pending", "Your organizations appear here when membership is approved.")}${emptyCard("No approved organization yet", "Pending or revoked memberships cannot open workspaces. Check membership status or contact an organization owner.", button("View membership status", "orgs"))}`
        : `${head("Get started", "Create an organization, then invite people who can review responses.")}${emptyCard("No organization yet", "", button("Create organization", "orgs"))}`,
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
      `${head("Reviews unavailable", "We couldn’t load reviews. Try again shortly.")}`,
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
function emptyCard(t, d, act = "") {
  return `<section class="card empty"><strong>${esc(t)}</strong>${d ? esc(d) : ""}${act ? `<div class="empty-action">${act}</div>` : ""}</section>`;
}
function formError(roleAlert = false) {
  return `<p class="form-error"${roleAlert ? ' role="alert"' : ""}></p>`;
}
function reviewQuestionEditor(maxQuestionLabelBytes, questions = []) {
  return `<div class="section-row"><h2 class="section-title">Questions</h2><button type="button" class="button secondary small" id="add-question">Add question</button></div><p id="question-limit" class="help" aria-live="polite"></p><div id="questions">${questions.map((question) => questionHTML(question, maxQuestionLabelBytes)).join("")}</div>`;
}
function reviewFields({
  descriptionLimit,
  maxQuestionLabelBytes,
  review = null,
}) {
  const questions = review?.questions || [];
  return `<div class="field"><label>Title</label><input name="title" required maxlength="160" ${review ? `value="${esc(review.title)}"` : 'placeholder="What would you like to learn?"'}></div><div class="field"><label>Description</label><textarea name="description" maxlength="${descriptionLimit}">${review ? esc(review.description) : ""}</textarea></div><div class="field"><label>Responses per member</label><input name="maxResponses" type="number" min="1" value="${review ? esc(review.maxResponses || 1) : "1"}" required></div><div class="inline"><div class="field"><label>Opens</label><input type="datetime-local" name="opensAt" value="${review ? dt(review.opensAt) : ""}"></div><div class="field"><label>Closes</label><input type="datetime-local" name="closesAt" value="${review ? dt(review.closesAt) : ""}"></div></div>${reviewQuestionEditor(maxQuestionLabelBytes, questions)}`;
}
function renderHome() {
  const creatorReviews = reviews.filter(isReviewOwner);
  const canCreate = canCreateReviews(currentOrg);
  frame(
    `${head("Overview", "", canCreate ? button("New review", "review/new", "", "plus") : "")}${renderPendingResponses()}${canCreate ? `<div class="stat-grid"><div class="card stat"><div class="stat-label">Your reviews shown</div><div class="stat-value">${creatorReviews.length}</div></div><div class="card stat"><div class="stat-label">Accepted responses</div><div class="stat-value">${aggregateCount("accepted_count", creatorReviews)}</div></div><div class="card stat"><div class="stat-label">Issued authorizations</div><div class="stat-value">${aggregateCount("issued_count", creatorReviews)}</div></div></div>` : ""}<div class="section-row"><h2 class="section-title" id="reviews-heading" tabindex="-1">${canCreate ? "Your reviews" : "Reviews to respond to"}</h2><a class="top-link" href="#/orgs">Organizations</a></div>${
      reviews.length
        ? `<div class="review-list">${reviews
            .map((r) => {
              const mine = isReviewOwner(r);
              const metrics =
                mine && r.contentState !== "locked"
                  ? ` <span aria-label="Accepted responses">${countText(r.accepted_count)} accepted</span> <span aria-label="Issued authorizations">${countText(r.issued_count)} issued</span>`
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
                    : completion;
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
              return `<article class="card review-row"><div class="review-info"><strong>${esc(r.contentState === "locked" || r.contentState === "corrupt" ? "Encrypted review" : r.title || "Untitled review")}</strong><small>${statusBadge(r.status)}${mine ? metrics : ""} ${esc(detail)}</small></div>${mine ? button("Manage", `review/${encodeURIComponent(r.id)}`, "secondary small") : ""}${respond}</article>`;
            })
            .join(
              "",
            )}</div>${reviewNext ? `<button class="button secondary load-more" id="load-more-reviews">Load more reviews</button>` : ""}`
        : emptyCard(
            canCreate ? "Nothing here yet" : "No open reviews",
            canCreate
              ? ""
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
  button.disabled = true;
  setButtonText(button, "Loading…");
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
    button.disabled = false;
    setButtonText(button, "Load more reviews");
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
function isReviewOwner(r) {
  return r.is_creator === true;
}
function renderPendingResponses() {
  if (pendingResponses === null) return "";
  if (!pendingResponses.length) return "";
  return `<section class="section-row"><h2 class="section-title">Responses to finish</h2></section><div class="review-list">${pendingResponses.map((item) => `<article class="card review-row"><div class="review-info"><strong>${esc(item.title || "Anonymous response")}</strong><small>Submission still processing</small></div><button class="button secondary small" data-pending="${esc(item.pendingId)}">Check status</button></article>`).join("")}</div>`;
}
async function resumePending(pendingId, button) {
  const old = button.textContent;
  button.disabled = true;
  setButtonText(button, "Checking…");
  try {
    let result = await api.lookupReceipt({ pendingId });
    if (result.status !== "accepted")
      result = await api.submitResponse({ pendingId });
    if (result.status === "accepted") {
      pendingResponses = pendingResponses.filter(
        (item) => item.pendingId !== pendingId,
      );
      renderHome();
    } else {
      setButtonText(button, "Still processing");
      setTimeout(() => {
        if (button.isConnected) {
          button.disabled = false;
          setButtonText(button, old);
        }
      }, 1800);
    }
  } catch (e) {
    toast(say(e));
    setButtonText(button, old);
    button.disabled = false;
  }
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
      ? `<form id="auth" class="form-card auth-inner-form"><div class="field"><label for="email">Email address</label><input id="email" name="email" type="email" maxlength="254" required autocomplete="email"></div><div class="field"><label for="words">12-word recovery phrase</label><textarea id="words" name="words" required autocomplete="off" placeholder="Enter all 12 words in order"></textarea></div><div class="field"><label for="password">New password</label><input id="password" name="newPassword" type="password" minlength="12" required autocomplete="new-password"><p class="help">At least 12 characters.</p></div>${formError()}<button class="button" type="submit">Recover account</button></form>`
      : `<form id="auth" class="form-card auth-inner-form"><div class="field"><label for="email">Email address</label><input id="email" name="email" type="email" maxlength="254" required autocomplete="email" placeholder="you@organization.org"></div><div class="field"><label for="password">Password</label><input id="password" name="password" type="password" minlength="12" required autocomplete="${mode === "register" ? "new-password" : "current-password"}">${mode === "register" ? '<p class="help">At least 12 characters.</p>' : ""}</div>${formError()}<button class="button" type="submit">${mode === "register" ? "Create account" : "Sign in"}</button></form>`;
  frame(
    `<div class="auth-wrap"><section class="card auth-card">${words ? `<p class="eyebrow">Save this once</p><h1>Your recovery phrase</h1><p>Write these 12 words down somewhere private. You cannot view them again.</p><div class="alert"><strong>Keep it secret.</strong> Anyone with this phrase may recover your account. Downloaded copies are sensitive credentials.</div>${recoveryPhrasePanel(words)}<label class="check"><input id="saved" type="checkbox"> I saved my 12-word phrase somewhere safe.</label><button id="continue" class="button" disabled>Continue to Anonce</button>` : `<h1>${title}</h1>${intent === "respond" ? "<p>Sign in to continue to this response form.</p>" : intent === "invite" ? "<p>Sign in to accept your invitation.</p>" : ""}${body}<div class="divider"></div><p class="help">${mode === "register" ? `Already have an account? <a href="${authHref("login")}">Sign in</a>` : `New to Anonce? <a href="${authHref("register")}">Create an account</a> or <a href="${authHref("recover")}">recover your account</a>`}</p>`}</section></div>`,
    title,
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
      ? `<section class="members-section" aria-labelledby="members-heading"><div class="section-row"><div class="members-heading"><p class="members-context">${esc(currentOrg.name)}</p><h2 id="members-heading" class="section-title">Members</h2></div><div class="toolbar"><button class="button secondary small" id="add-toggle">${icon("user-plus")} Add by email</button><button class="button ghost small" id="invite-toggle">${icon("link-2")} Invite link</button></div></div></section>`
      : "";
  const roleOptions = (includeAdmin) =>
    `${includeAdmin ? '<option value="admin">Admin</option>' : ""}<option value="reviewer">Reviewer</option><option value="respondent">Respondent</option>`;
  frame(
    `${head("Organizations", "", `<button class="button" id="new-org">${icon("plus")} New organization</button>`)}<div class="card org-list">${orgs.length ? orgs.map((o) => `<div class="review-row org-row"><div class="avatar org-avatar">${icon("building-2")}</div><div class="review-info org-info"><strong>${esc(o.name)}</strong><div class="org-meta"><span class="org-role">${esc(o.role || "Member")}</span>${statusBadge(o.status || "active")}</div></div><button class="button secondary org-open" data-org="${esc(o.id)}">${icon("arrow-right")} Open</button></div>`).join("") : emptyCard("No organizations yet", "")}</div><div id="org-form" class="card form-card hidden org-form-spaced"><form id="create-org"><div class="field"><label for="orgname">Organization name</label><input id="orgname" name="name" required maxlength="100"></div>${formError()}<button class="button" type="submit">Create organization</button></form></div>${currentOrg && canManage ? `${membersHeading}<div id="add-area" class="card form-card hidden"><form id="add-member"><div class="inline"><div class="field"><label for="member-email">Member email</label><input id="member-email" name="email" type="email" maxlength="254" required autocomplete="email" placeholder="person@organization.org"></div><div class="field"><label for="member-role">Role</label><select id="member-role" name="role">${roleOptions(currentOrg.role === "owner")}</select></div></div>${formError()}<button class="button" type="submit">${icon("user-plus")} Add member</button><p class="help">This adds an existing account immediately. New members can register first or join with an invite link.</p></form></div><div id="invite-area" class="card form-card hidden"><form id="invite"><div class="inline"><div class="field"><label for="invite-role">Role</label><select id="invite-role" name="role"><option value="reviewer">Reviewer</option><option value="respondent">Respondent</option></select></div><div class="field"><label for="invite-expires">Invite expires</label><input id="invite-expires" name="expiresAt" type="datetime-local" required></div></div>${formError()}<button class="button" type="submit">${icon("link-2")} Create invite</button><div id="invite-result"></div></form></div><div id="member-area" class="card empty">Loading membership…</div>` : ""}`,
    "Organizations",
  );
  document.querySelectorAll("[data-org]").forEach((button) => {
    if (
      !isApprovedOrganization(orgs.find((org) => org.id === button.dataset.org))
    )
      button.hidden = true;
  });
  document.querySelector("#new-org").onclick = () =>
    document.querySelector("#org-form").classList.toggle("hidden");
  document.querySelector("#create-org") &&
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
      }),
  );
  if (currentOrg && canManage) {
    document.querySelector("#add-toggle")?.addEventListener("click", () => {
      const area = document.querySelector("#add-area");
      const opening = area.classList.contains("hidden");
      area.classList.toggle("hidden");
      if (opening) area.querySelector("input,select,textarea")?.focus();
    });
    document.querySelector("#invite-toggle")?.addEventListener("click", () => {
      const area = document.querySelector("#invite-area");
      const opening = area.classList.contains("hidden");
      area.classList.toggle("hidden");
      if (opening) area.querySelector("input,select,textarea")?.focus();
    });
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
      toast("Invitation created.", "success");
      document.querySelector("#invite-result").innerHTML =
        `<div class="notice">Invite created. Share this link with the member:<div class="share-box"><input readonly value="${esc(location.origin + location.pathname + "#/invite/" + r.token)}" aria-label="Invitation link"><button class="button small" data-icon="copy" type="button" id="copy">Copy</button></div></div>`;
      renderButtonIcons(document.querySelector("#invite-result"));
      document.querySelector("#copy").onclick = () =>
        copyText(
          location.origin + location.pathname + "#/invite/" + r.token,
          "Invitation link",
        );
    });
    loadMembersIfAllowed(currentOrg, loadMembers);
  }
}
async function loadMembers() {
  const organization = currentOrg,
    orgId = organization.id;
  let box = document.querySelector("#member-area");
  try {
    const rows = (await api.listMembers({ orgId })).items;
    if (!box.isConnected || currentOrg?.id !== orgId) return;
    const owner = organization.role === "owner";
    const admin = organization.role === "admin";
    box.innerHTML = rows.length
      ? `<div class="table-wrap"><table class="simple-table"><thead><tr><th>Email</th><th>Role</th><th>Status</th>${owner || admin ? "<th>Actions</th>" : ""}</tr></thead><tbody>${rows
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
            return `<tr><td data-label="Email"><span class="member-email">${icon("mail")}<span>${esc(m.email || "Email unavailable")}</span></span></td><td data-label="Role">${editableRole ? `<label class="sr-only" for="role-${esc(memberId)}">Role for ${esc(m.email || "member")}</label><select id="role-${esc(memberId)}" data-role="${esc(memberId)}" aria-label="Role for ${esc(m.email || "member")}">${owner ? `<option value="admin" ${memberRole === "admin" ? "selected" : ""}>Admin</option>` : ""}<option value="reviewer" ${memberRole === "reviewer" ? "selected" : ""}>Reviewer</option><option value="respondent" ${memberRole === "respondent" ? "selected" : ""}>Respondent</option></select>` : esc(m.role || "Member")}</td><td data-label="Status">${statusBadge(memberStatus)}</td>${owner || admin ? `<td class="member-actions" data-label="Actions">${manageable && memberStatus === "pending" ? `<button class="icon-btn" data-approve="${esc(memberId)}" aria-label="Approve ${esc(m.email || "member")}" title="Approve">${icon("check")}</button>` : ""}${canRevoke ? `<button class="icon-btn danger-icon" data-revoke="${esc(memberId)}" aria-label="Revoke ${esc(m.email || "member")}" title="Revoke">${icon("trash-2")}</button>` : ""}</td>` : ""}</tr>`;
          })
          .join("")}</tbody></table></div>`
      : emptyCard("No members yet", "");
    box.querySelectorAll("[data-role]").forEach((select) =>
      select.addEventListener("change", async () => {
        try {
          await api.changeMemberRole({
            orgId,
            memberId: select.dataset.role,
            role: select.value,
          });
          toast("Member role updated.", "success");
          loadMembers();
        } catch (e) {
          toast(say(e));
          loadMembers();
        }
      }),
    );
    box.querySelectorAll("[data-approve]").forEach(
      (b) =>
        (b.onclick = async () => {
          try {
            await api.approveMember({
              orgId,
              memberId: b.dataset.approve,
            });
            toast("Member approved.", "success");
            loadMembers();
          } catch (e) {
            toast(say(e));
          }
        }),
    );
    box.querySelectorAll("[data-revoke]").forEach(
      (b) =>
        (b.onclick = async () => {
          if (confirm("Revoke this membership?"))
            try {
              await api.revokeMember({
                orgId,
                memberId: b.dataset.revoke,
              });
              toast("Membership revoked.", "success");
              loadMembers();
            } catch (e) {
              toast(say(e));
            }
        }),
    );
  } catch (e) {
    if (!box.isConnected || currentOrg?.id !== orgId) return;
    box.textContent = "Membership could not be loaded.";
    toast(say(e));
  }
}
async function renderAccount() {
  frame(
    `${head("Account & recovery", "")}<section class="card form-card"><h2 class="section-title">Change password</h2><form id="password" class="form-spaced"><div class="field"><label>Current password</label><input type="password" name="currentPassword" required autocomplete="current-password"></div><div class="field"><label>New password</label><input type="password" name="newPassword" minlength="12" required autocomplete="new-password"><p class="help">At least 12 characters.</p></div>${formError()}<button class="button" type="submit">Update password</button></form><div class="divider"></div><h2 class="section-title">Recovery phrase</h2><p class="subtitle">Replacing it disables your old phrase.</p><form id="rotate" class="form-spaced"><div class="field"><label>Confirm with current password</label><input type="password" name="currentPassword" required autocomplete="current-password"></div>${formError()}<button class="button secondary" type="submit">Rotate recovery phrase</button></form><div id="new-phrase"></div><div class="divider"></div><button id="logout" class="button ghost">Sign out</button></section>`,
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
      `<div class="alert"><strong>Save your new phrase now.</strong> The old phrase is replaced. Copies and downloaded files are sensitive recovery credentials.</div>${recoveryPhrasePanel(phrase, "rotated-recovery")}<label class="check"><input id="rotated-saved" type="checkbox"> I saved the new phrase</label>`;
    renderButtonIcons(document.querySelector("#new-phrase"));
    bindRecoveryPhraseTools(phrase, "rotated-recovery");
    document.querySelector("#rotated-saved").onchange = (e) => {
      if (e.target.checked && e.target.isConnected && phrase) {
        phrase = null;
        document.querySelector("#new-phrase").innerHTML =
          '<div class="notice">Phrase hidden. Keep your saved copy private.</div>';
        if (!r.session) {
          toast("Sign in with your current password to continue.", "success");
          go("/login");
        }
      }
    };
  });
  document.querySelector("#logout").onclick = async () => {
    if (!protectRecoveryPhrase()) return;
    const button = document.querySelector("#logout");
    button.disabled = true;
    try {
      await api.logout();
      session = null;
      toast("Signed out.", "success");
      go("/login");
    } catch (error) {
      toast(say(error));
      button.disabled = false;
    }
  };
}
function readReviewQuestions() {
  return [...document.querySelectorAll(".question")].map((question) => ({
    text: question.querySelector("[name=qtext]").value,
    type: question.querySelector("[name=qtype]").value,
    required: question.querySelector("[name=qrequired]").checked,
    options: question
      .querySelector("[name=qoptions]")
      .value.split("\n")
      .map((option) => option.trim())
      .filter(Boolean),
  }));
}
function bindQuestionControls(limits) {
  const addButton = document.querySelector("#add-question");
  const updateCount = () => {
    const count = document.querySelectorAll("#questions .question").length;
    if (addButton) addButton.disabled = count >= limits.max_questions;
    const status = document.querySelector("#question-limit");
    if (status)
      status.textContent = `${count} of ${limits.max_questions} questions`;
  };
  updateCount();
  addButton?.addEventListener("click", () => {
    if (
      document.querySelectorAll("#questions .question").length >=
      limits.max_questions
    )
      return;
    document
      .querySelector("#questions")
      .insertAdjacentHTML(
        "beforeend",
        questionHTML(
          { text: "", type: "text", required: false, options: [] },
          limits.max_question_label_bytes,
        ),
      );
    updateCount();
  });
  document.querySelector("#questions")?.addEventListener("click", (event) => {
    if (event.target.matches("[data-remove]")) {
      event.target.closest(".question").remove();
      updateCount();
    }
  });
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
      `${head("Create a review", "")}<section class="card form-card"><form id="review-setup">${reviewFields({ descriptionLimit: limits.max_description_bytes, maxQuestionLabelBytes: limits.max_question_label_bytes })}${formError(true)}<div class="toolbar"><button class="button" type="submit">Create review</button></div></form></section>`,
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
      `${head("Encrypted review", "Review content is unavailable or cannot be decrypted.")}${button("Back to reviews", "", "secondary")}`,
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
  frame(
    `${headWithBadge(review.title || "Untitled review", statusBadge(status), review.revision !== undefined ? "Revision " + review.revision : "Review workspace", `<div class="toolbar">${canManage ? (status === "draft" ? '<button class="button" id="publish">Publish review</button>' : '<button class="button secondary" id="close">Close review</button>') : ""}</div>`)}${canManage && status === "draft" ? '<p class="member-help">Publishing gives all currently approved organization members access to the questions. Members approved later need a future review.</p>' : ""}<div class="tabs">${canManage ? `<a href="#/review/${encodeURIComponent(id)}/edit" class="${tab === "edit" ? "active" : ""}">Build</a>` : ""}${canReviewResponses ? `<a href="#/review/${encodeURIComponent(id)}/results" class="${tab === "results" ? "active" : ""}">Responses</a>` : ""}</div>${tab === "results" && canReviewResponses ? `<div id="response-results" aria-live="polite" tabindex="-1">${renderResponseResults(responseResult, responseError, review)}</div>` : canManage ? `<section class="card form-card"><form id="edit-review">${reviewFields({ descriptionLimit: maxDescriptionBytes, maxQuestionLabelBytes, review })}${formError()}<div class="toolbar"><button class="button" type="submit">Save draft</button><button class="button secondary" type="button" id="preview">Preview</button></div></form></section><div id="preview-area"></div><div class="footnote">Draft changes are saved to this review only when you select Save draft.</div>` : ""}`,
    "Review",
  );
  if (responseError) toast(responseError);
  document
    .querySelector("#retry-responses")
    ?.addEventListener("click", () => renderReview(id, "results", isCurrent));
  const loadMoreResponses = async (event) => {
    const button = event.currentTarget;
    button.disabled = true;
    setButtonText(button, "Loading…");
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
      bindResponseExports(id, isCurrent);
      panel
        .querySelector("#load-more-responses")
        ?.addEventListener("click", loadMoreResponses);
    } catch (e) {
      if (!isCurrent()) return;
      toast(say(e));
      button.disabled = false;
      setButtonText(button, "Load more responses");
    }
  };
  document
    .querySelector("#load-more-responses")
    ?.addEventListener("click", loadMoreResponses);
  document.querySelector("#publish")?.addEventListener("click", async () => {
    try {
      await api.publishReview({
        reviewId: id,
        expectedRevision: review.revision,
      });
      toast("Review published.", "success");
      load();
    } catch (e) {
      toast(say(e));
    }
  });
  document.querySelector("#close")?.addEventListener("click", async () => {
    if (confirm("Close this review to new responses?"))
      try {
        await api.closeReview({
          reviewId: id,
          expectedRevision: review.revision,
        });
        toast("Review closed.", "success");
        load();
      } catch (e) {
        toast(say(e));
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
  bindQuestionControls(limits);
  document.querySelector("#preview")?.addEventListener("click", () => {
    let f = document.querySelector("#edit-review"),
      data = new FormData(f),
      qs = [...document.querySelectorAll(".question")].map((q) => ({
        text: q.querySelector("[name=qtext]").value,
        type: q.querySelector("[name=qtype]").value,
        required: q.querySelector("[name=qrequired]").checked,
        options: q
          .querySelector("[name=qoptions]")
          .value.split("\n")
          .filter(Boolean),
      }));
    document.querySelector("#preview-area").innerHTML =
      `<div class="section-row"><h2 class="section-title">Preview</h2></div><div class="card response-card"><h2>${esc(data.get("title"))}</h2><p>${esc(data.get("description"))}</p>${qs.map((q) => `<div class="question-preview"><strong>${esc(q.text || "Question")}</strong><div>${q.type === "text" ? '<textarea aria-label="Answer preview" disabled></textarea>' : q.options.map((o) => `<label class="answer-option"><input type="${q.type === "multiple" ? "checkbox" : "radio"}" disabled> ${esc(o)}</label>`).join("")}</div></div>`).join("")}</div>`;
  });
  bindResponseExports(id, isCurrent);
}
function bindResponseExports(id, isCurrent) {
  for (const [fmt, idbtn] of [
    ["json", "export-json"],
    ["csv", "export-csv"],
  ])
    document.querySelector("#" + idbtn)?.addEventListener("click", async () => {
      try {
        const f = await api.exportResponses({ reviewId: id, format: fmt });
        if (!isCurrent()) return;
        downloadBlob(f.blob, f.filename);
        toast(`${fmt.toUpperCase()} export download started.`, "success");
      } catch (e) {
        if (isCurrent()) toast(say(e));
      }
    });
}
function renderResponseResults(result, error, r) {
  if (error)
    return `<section class="card empty"><strong>Could not load responses</strong>Try again shortly.<button class="button secondary retry-button" id="retry-responses">Try again</button></section>`;
  if (!result)
    return `<section class="card form-card"><div class="skeleton-group" aria-label="Loading responses"><div class="skeleton skeleton-line"></div><div class="skeleton skeleton-block"></div><div class="skeleton skeleton-block"></div></div></section>`;
  const items = Array.isArray(result.items) ? result.items : [],
    questions = r.questions || [];
  if (!items.length)
    return `<section class="card empty"><strong>No responses yet</strong></section>${result.next ? '<button class="button secondary load-more" id="load-more-responses">Load more responses</button>' : ""}<div class="toolbar export-toolbar"><button class="button secondary" id="export-json">Export JSON</button><button class="button secondary" id="export-csv">Export CSV</button></div>`;
  return `<div class="section-row"><div><h2 class="section-title">Responses</h2><p class="subtitle">${items.length} ${items.length === 1 ? "response" : "responses"} loaded${result.next ? ". More responses are available." : ""}</p></div></div><div class="review-list">${items
    .map(
      (item, index) =>
        `<article class="card form-card response-content-card"><div class="question-top"><strong>Response ${index + 1}</strong><span class="help">${item.acceptedAt ? esc(formatReceiptTime(item.acceptedAt)) : ""}</span></div>${
          item.status === "invalid"
            ? '<p class="alert" role="status">This response could not be decrypted or validated.</p>'
            : questions
                .map((q) => {
                  const answer = (item.answers || []).find(
                      (a) => a.questionId === q.id,
                    ),
                    value = answer?.value;
                  return `<div class="question-preview"><strong>${esc(q.text || "Question")}</strong><p class="answer-copy">${value === undefined || value === null ? "No answer" : esc(Array.isArray(value) ? value.join(", ") : value)}</p></div>`;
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
    )}</div>${result.next ? '<button class="button secondary load-more" id="load-more-responses">Load more responses</button>' : ""}<div class="toolbar export-toolbar"><button class="button secondary" id="export-json">Export JSON</button><button class="button secondary" id="export-csv">Export CSV</button></div>`;
}
function questionHTML(q = {}, maxLabelBytes) {
  return `<div class="question"><div class="question-top"><strong>Question</strong><button class="icon-btn" type="button" data-remove aria-label="Remove question">${icon("trash-2")}</button></div><div class="field"><label>Question text</label><input name="qtext" required maxlength="${maxLabelBytes}" value="${esc(q.text)}"></div><div class="inline"><div class="field"><label>Answer type</label><select name="qtype"><option value="text" ${q.type === "text" ? "selected" : ""}>Text</option><option value="single" ${q.type === "single" ? "selected" : ""}>Choose one</option><option value="multiple" ${q.type === "multiple" ? "selected" : ""}>Choose multiple</option></select></div><label class="check"><input name="qrequired" type="checkbox" ${q.required ? "checked" : ""}> Required</label></div><div class="field"><label>Choices <span class="help">(one per line, for choice questions)</span></label><textarea name="qoptions">${esc((q.options || []).join("\n"))}</textarea></div></div>`;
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
      `${head("This review is unavailable", "We couldn’t load this review. Try again shortly.")}`,
      "Respond",
    );
    toast(say(e));
    return;
  }
  if (!isCurrent()) return;
  if (r.contentState === "locked" || !Array.isArray(r.questions)) {
    frame(
      emptyCard(
        "This invitation could not be read",
        "This review’s content is locked or could not be verified for this membership.",
      ),
      "Respond",
    );
    return;
  }
  const questions = r.questions || [];
  frame(
    `<section class="card response-card"><p class="eyebrow">Anonymous feedback</p><h1>${esc(r.title || "Share your thoughts")}</h1>${r.description ? `<p class="subtitle">${esc(r.description)}</p>` : ""}<div class="alert">Your response is submitted without account credentials. Availability follows review status and limits.</div><form id="respond">${questions.map((q, i) => `<fieldset class="question-preview answer-group"><legend class="label">${esc(q.text)}${q.required ? ' <span aria-label="required">*</span>' : ""}</legend>${q.type === "text" ? `<textarea id="answer-${i}" name="q-${i}" aria-label="${esc(q.text)}" ${q.required ? "required" : ""} maxlength="5000"></textarea>` : (q.options || []).map((o, j) => `<label class="answer-option"><input name="q-${i}" type="${q.type === "multiple" ? "checkbox" : "radio"}" value="${esc(o)}" ${q.required && q.type === "single" && j === 0 ? "required" : ""}${q.required && q.type === "multiple" ? ` aria-describedby="q-error-${i}"` : ""}> ${esc(o)}</label>`).join("") + (q.required && q.type === "multiple" ? `<p class="form-error" id="q-error-${i}" role="alert"></p>` : "")}</fieldset>`).join("")}${formError()}<button class="button" type="submit">Send response</button></form><div id="receipt"></div><p class="footnote">Anonce cannot prevent network or timing correlation. Avoid identifying details in answers.</p></section>`,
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
      box.innerHTML = `<div class="alert"><p>Your response is still processing. You can return to this signed-in browser later and check its status.</p><p><button type="button" class="button secondary" id="retry">Check status</button> <span id="pending-state" role="status"></span></p></div>`;
      renderButtonIcons(box);
      document.querySelector("#respond").classList.add("hidden");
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
      document.querySelector("#respond").classList.add("hidden");
      box.innerHTML = receiptHTML(result.receipt);
      renderButtonIcons(box);
    }
  });
}
load();
