// SPDX-License-Identifier: AGPL-3.0-only
import * as api from "../../app/index.js";
import { loadingCard, statusBadge } from "../components/cards.js";
import { frame, head } from "../components/frame.js";
import {
  bind,
  bindDisclosure,
  bindFormChecks,
  formError,
} from "../components/forms.js";
import { icon, lockControl, renderButtonIcons } from "../components/icons.js";
import { copyText, toast } from "../components/toast.js";
import { dt, esc, say } from "../format.js";
import { go, load } from "../navigation.js";
import {
  canManageMemberships,
  isApprovedOrganization,
  loadMembersIfAllowed,
} from "../permissions.js";
import { resetOrganizationView, state } from "../state.js";
import { loadMembers, resetMembers } from "./members.js";

// The organization name limit is in UTF-8 bytes and not exposed by the public
// configuration; see docs/protocol.md and internal/protocol/limits.go.
const MAX_ORGANIZATION_NAME_BYTES = 200;
const SEVEN_DAYS = 7 * 86400000;

export function renderInvite(token) {
  frame(
    `${head("You’re invited", "Accepting asks to join the organization that shared this link. An owner or admin must approve you before you can open it.")}<section class="card form-card"><p class="member-help">Accept only if you recognize who sent you the invitation.</p><button class="button" id="accept-invite">Accept invitation</button></section>`,
    "Invitation",
  );
  document.querySelector("#accept-invite").onclick = async (event) => {
    const unlock = lockControl(event.currentTarget, "Accepting…");
    try {
      await api.acceptInvite({ token });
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
}
function createOrganizationForm(hasOrgs) {
  return `<div id="org-form" class="card form-card"${hasOrgs ? " hidden" : ""}><h2 class="section-title">${hasOrgs ? "New organization" : "Create your first organization"}</h2><form id="create-org" class="form-spaced"><div class="field"><label for="orgname">Organization name</label><input id="orgname" name="name" required maxlength="${MAX_ORGANIZATION_NAME_BYTES}" data-max-bytes="${MAX_ORGANIZATION_NAME_BYTES}" data-limit-label="Organization name"><p class="help">Members see this name.</p></div>${formError()}<button class="button" type="submit" data-busy="Creating…">Create organization</button></form></div>`;
}
function organizationRow(o) {
  const current = o.id === state.currentOrg?.id;
  return `<div class="review-row org-row${current ? " is-current" : ""}"><div class="org-avatar">${icon("building-2")}</div><div class="review-info org-info"><strong>${esc(o.name)}</strong><div class="org-meta"><span class="org-role">${esc(o.role || "Member")}</span>${statusBadge(o.status || "active")}</div></div><button class="button secondary org-open" data-org="${esc(o.id)}" aria-pressed="${current}" aria-label="${current ? "Current organization" : "Open"}: ${esc(o.name)}" data-icon="${current ? "check" : "arrow-right"}">${current ? "Current" : "Open"}</button></div>`;
}
function membersHeading(organization) {
  return `<section class="members-section" aria-labelledby="members-heading"><div class="section-row"><div class="members-heading"><p class="members-context">${esc(organization.name)}</p><h2 id="members-heading" class="section-title" tabindex="-1">Members</h2></div><div class="toolbar"><button class="button secondary small" id="add-toggle" data-icon="user-plus">Add by email</button><button class="button secondary small" id="invite-toggle" data-icon="link-2">Invite link</button></div></div></section>`;
}
function roleOptions(includeAdmin) {
  return `${includeAdmin ? '<option value="admin">Admin</option>' : ""}<option value="reviewer">Reviewer</option><option value="respondent">Respondent</option>`;
}
function memberAdminMarkup(organization) {
  return `${membersHeading(organization)}<div id="add-area" class="card form-card" hidden><form id="add-member"><div class="inline"><div class="field"><label for="member-email">Member email</label><input id="member-email" name="email" type="email" maxlength="254" required autocomplete="email" placeholder="person@organization.org"></div><div class="field"><label for="member-role">Role</label><select id="member-role" name="role">${roleOptions(organization.role === "owner")}</select></div></div>${formError()}<button class="button" type="submit" data-busy="Adding…">Add member</button><p class="help">This adds an existing account immediately. New members can register first or join with an invite link.</p></form></div><div id="invite-area" class="card form-card" hidden><form id="invite"><div class="inline"><div class="field"><label for="invite-role">Role</label><select id="invite-role" name="role"><option value="reviewer">Reviewer</option><option value="respondent">Respondent</option></select></div><div class="field"><label for="invite-expires">Invite link expires</label><input id="invite-expires" name="expiresAt" type="datetime-local" value="${dt(Date.now() + SEVEN_DAYS)}" required><p class="help">Up to 30 days from now.</p></div></div>${formError()}<button class="button" type="submit" data-busy="Creating…">Create invite link</button><div id="invite-result"></div></form></div><div id="member-area">${loadingCard("Loading members…")}</div>`;
}
function showInviteLink(link) {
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
}
async function createInviteLink(fd) {
  const expiresAt = new Date(fd.get("expiresAt")).toISOString(),
    r = await api.createInvite({
      orgId: state.currentOrg.id,
      role: fd.get("role"),
      expiresAt,
    });
  if (typeof r?.token !== "string" || !r.token)
    throw new Error("Could not create the invite link. Please try again.");
  const link = location.origin + location.pathname + "#/invite/" + r.token;
  showInviteLink(link);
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
}
function bindMemberAdmin() {
  bindDisclosure("#add-toggle", "#add-area");
  bindDisclosure("#invite-toggle", "#invite-area");
  bind("#add-member", async (fd) => {
    await api.addMember({
      orgId: state.currentOrg.id,
      email: fd.get("email").trim(),
      role: fd.get("role"),
    });
    toast("Member added.", "success");
    document.querySelector("#add-member").reset();
    loadMembers();
  });
  bind("#invite", createInviteLink);
  resetMembers(state.currentOrg.id);
  loadMembersIfAllowed(state.currentOrg, loadMembers);
}
function bindOrganizationList() {
  document.querySelectorAll("[data-org]").forEach((button) => {
    if (
      !isApprovedOrganization(
        state.orgs.find((org) => org.id === button.dataset.org),
      )
    )
      button.hidden = true;
  });
  document.querySelectorAll("[data-org]").forEach(
    (b) =>
      (b.onclick = () => {
        const selected = state.orgs.find((o) => o.id === b.dataset.org);
        if (!isApprovedOrganization(selected)) return;
        state.currentOrg = selected;
        resetOrganizationView();
        renderOrgs();
        // Rendering replaces the pressed button; keep keyboard focus in place.
        [...document.querySelectorAll("[data-org]")]
          .find((button) => button.dataset.org === selected.id)
          ?.focus();
      }),
  );
}
export function renderOrgs() {
  const { orgs, currentOrg } = state;
  const canManage = canManageMemberships(currentOrg);
  frame(
    `${head("Organizations", "", orgs.length ? '<button class="button" id="new-org" data-icon="plus">New organization</button>' : "")}${createOrganizationForm(orgs.length > 0)}${orgs.length ? `<div class="card org-list">${orgs.map(organizationRow).join("")}</div>` : ""}${currentOrg && canManage ? memberAdminMarkup(currentOrg) : ""}`,
    "Organizations",
  );
  bindOrganizationList();
  bindDisclosure("#new-org", "#org-form");
  bindFormChecks(document.querySelector("#create-org"));
  bind("#create-org", async (fd) => {
    await api.createOrganization({ name: fd.get("name") });
    toast("Organization created.", "success");
    load();
  });
  if (currentOrg && canManage) bindMemberAdmin();
}
