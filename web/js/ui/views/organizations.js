// SPDX-License-Identifier: AGPL-3.0-only
import * as api from "../../app/index.js";
import { callout, loadingCard, statusBadge } from "../components/cards.js";
import { frame, head } from "../components/frame.js";
import {
  bind,
  bindDisclosure,
  bindDisclosureGroup,
  bindFormChecks,
  formError,
  selectControl,
  showFormError,
} from "../components/forms.js";
import {
  actionButton,
  icon,
  lockControl,
  submitButton,
} from "../components/icons.js";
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
    `${head("You’re invited", "Accepting asks to join the organization that shared this link. An owner or admin must approve you before you can open it.")}<section id="invite-card" class="card card-stack">${callout("info", "Accept only if you recognize who sent you the invitation.")}${formError()}<div class="form-actions">${actionButton("approve", "Accept invitation", 'id="accept-invite"')}</div></section>`,
    "Invitation",
    "narrow",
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
      showFormError(document.querySelector("#invite-card"), say(e));
      unlock();
    }
  };
}
function createOrganizationForm(hasOrgs) {
  return `<section id="org-form" class="card card-stack"${hasOrgs ? " hidden" : ""}><h2 class="section-title">${hasOrgs ? "New organization" : "Create your first organization"}</h2><form id="create-org" class="form"><div class="field"><label for="orgname">Organization name</label><input id="orgname" name="name" required maxlength="${MAX_ORGANIZATION_NAME_BYTES}" data-max-bytes="${MAX_ORGANIZATION_NAME_BYTES}" data-limit-label="Organization name"><p class="help">Members see this name.</p></div>${formError()}<div class="form-actions">${submitButton("create", "Create organization", "Creating…")}</div></form></section>`;
}
function organizationAction(o, current) {
  if (current) return statusBadge("current");
  if (!isApprovedOrganization(o)) return "";
  return actionButton(
    "switchOrganization",
    "Switch",
    `data-org="${esc(o.id)}" aria-label="Switch to ${esc(o.name)}"`,
    "secondary small",
  );
}
function organizationRow(o) {
  const current = o.id === state.currentOrg?.id;
  const approved = isApprovedOrganization(o);
  return `<li class="org-row${current ? " is-current" : ""}"><span class="org-avatar">${icon("organization")}</span><div class="org-info"><strong>${esc(o.name)}</strong><div class="org-meta"><span class="org-role">${esc(o.role || "Member")}</span>${approved ? "" : statusBadge(o.status || "active")}</div></div>${organizationAction(o, current)}</li>`;
}
function organizationList(orgs) {
  if (!orgs.length) return "";
  return `<section class="page-section" aria-labelledby="orgs-heading"><div class="section-head"><h2 id="orgs-heading" class="section-title" tabindex="-1">Your organizations</h2></div><ul class="card card-list" role="list">${orgs.map(organizationRow).join("")}</ul></section>`;
}
function membersHeading(organization) {
  return `<div class="section-head"><div><p class="section-context">${esc(organization.name)}</p><h2 id="members-heading" class="section-title" tabindex="-1">Members</h2></div><div class="toolbar">${actionButton("addPerson", "Add by email", 'id="add-toggle"', "secondary small")}${actionButton("inviteLink", "Invite link", 'id="invite-toggle"', "secondary small")}</div></div>`;
}
function roleOptions(includeAdmin) {
  return `${includeAdmin ? '<option value="admin">Admin</option>' : ""}<option value="reviewer">Reviewer</option><option value="respondent">Respondent</option>`;
}
function memberAdminMarkup(organization) {
  return `<section class="page-section" aria-labelledby="members-heading">${membersHeading(organization)}<section id="add-area" class="card card-stack" hidden><form id="add-member" class="form"><div class="field-row"><div class="field"><label for="member-email">Member email</label><input id="member-email" name="email" type="email" maxlength="254" required autocomplete="email" placeholder="person@organization.org"></div><div class="field"><label for="member-role">Role</label>${selectControl('id="member-role" name="role"', roleOptions(organization.role === "owner"))}</div></div>${formError()}<div class="form-actions">${submitButton("addPerson", "Add member", "Adding…")}<p class="help">This adds an existing account immediately. New members can register first or join with an invite link.</p></div></form></section><section id="invite-area" class="card card-stack" hidden><form id="invite" class="form"><div class="field-row"><div class="field"><label for="invite-role">Role</label>${selectControl('id="invite-role" name="role"', '<option value="reviewer">Reviewer</option><option value="respondent">Respondent</option>')}</div><div class="field"><label for="invite-expires">Invite link expires</label><input id="invite-expires" name="expiresAt" type="datetime-local" value="${dt(Date.now() + SEVEN_DAYS)}" required><p class="help">Up to 30 days from now.</p></div></div>${formError()}<div class="form-actions">${submitButton("inviteLink", "Create invite link", "Creating…")}</div><div id="invite-result"></div></form></section><div id="member-area">${loadingCard("Loading members…")}</div></section>`;
}
function showInviteLink(link) {
  const result = document.querySelector("#invite-result");
  result.innerHTML = callout(
    "success",
    `Invite link created. Share it with one person: it works once, expires at the time you chose, and anyone who has it can ask to join.<div class="share-box"><input readonly value="${esc(link)}" aria-label="Invite link">${actionButton("copy", "Copy", 'id="copy"')}</div>`,
    'id="invite-notice"',
  );
  const field = result.querySelector("input");
  result.querySelector("#copy").onclick = () =>
    copyText(link, "Invite link", field);
  // Centering keeps the field and Copy button clear of the sticky header
  // and the mobile bottom navigation.
  result.querySelector("#invite-notice").scrollIntoView({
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
  bindDisclosureGroup([
    ["#add-toggle", "#add-area"],
    ["#invite-toggle", "#invite-area"],
  ]);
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
  document.querySelectorAll("[data-org]").forEach(
    (b) =>
      (b.onclick = () => {
        const selected = state.orgs.find((o) => o.id === b.dataset.org);
        if (!isApprovedOrganization(selected)) return;
        state.currentOrg = selected;
        resetOrganizationView();
        renderOrgs();
        // Rendering replaces the pressed button; keep keyboard focus on the list.
        document.querySelector("#orgs-heading")?.focus();
        toast(`Switched to ${selected.name}.`, "success");
      }),
  );
}
export function renderOrgs() {
  const { orgs, currentOrg } = state;
  const canManage = canManageMemberships(currentOrg);
  frame(
    `${head("Organizations", orgs.length ? "Switch between your organizations, or create a new one." : "", orgs.length ? actionButton("create", "New organization", 'id="new-org"') : "")}${createOrganizationForm(orgs.length > 0)}${organizationList(orgs)}${currentOrg && canManage ? memberAdminMarkup(currentOrg) : ""}`,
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
