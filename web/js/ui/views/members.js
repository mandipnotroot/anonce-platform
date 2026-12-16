// SPDX-License-Identifier: AGPL-3.0-only
import * as api from "../../app/index.js";
import {
  emptyCard,
  errorCard,
  loadingCard,
  statusBadge,
} from "../components/cards.js";
import {
  icon,
  lockControl,
  renderButtonIcons,
  retryButton,
} from "../components/icons.js";
import { toast } from "../components/toast.js";
import { esc, say } from "../format.js";
import { isCurrentLoad, routeHash } from "../navigation.js";
import { state } from "../state.js";

const MEMBER_CONTROL = "[data-role],[data-approve],[data-revoke]";
// The API returns members in pages; a reload after an action refetches at
// most this many pages to restore what was already on screen.
const MAX_RELOAD_PAGES = 50;
const memberId = (m) => m.id || m.memberId;

// Start a fresh list for an organization, dropping any earlier pages.
export function resetMembers(orgId) {
  Object.assign(state.members, {
    orgId,
    items: [],
    next: null,
    epoch: state.members.epoch + 1,
  });
  state.memberFocus = null;
}
function appendUnique(items, page) {
  const known = new Set(items.map(memberId));
  for (const member of page) {
    if (known.has(memberId(member))) continue;
    known.add(memberId(member));
    items.push(member);
  }
}
// Reload from the first page, then keep fetching until as many members as
// were already shown are back, so an action never collapses the loaded pages.
async function fetchMembers(orgId, wanted) {
  let page = await api.listMembers({ orgId });
  const items = [];
  appendUnique(items, page.items);
  for (
    let pages = 1;
    page.next && items.length < wanted && pages < MAX_RELOAD_PAGES;
    pages++
  ) {
    page = await api.listMembers({ orgId, after: page.next });
    appendUnique(items, page.items);
  }
  return { items, next: page.next ?? null };
}
function memberControlKey(control) {
  const attr = ["role", "approve", "revoke"].find(
    (name) => control.dataset[name] !== undefined,
  );
  return attr ? { attr, id: control.dataset[attr] } : null;
}
// Note which member control has focus, or last had it: a control disabled
// while its request ran loses focus to the page body.
function captureMemberFocus(box) {
  const active = document.activeElement;
  const remembered = state.memberFocus;
  state.memberFocus = null;
  if (active && box.contains(active)) {
    const control = active.closest(MEMBER_CONTROL);
    return control ? memberControlKey(control) : null;
  }
  return !active || active === document.body ? remembered : null;
}
// Prefer the same control, then another control of the same member, then the
// section heading so keyboard users never fall back to the page body.
function restoreMemberFocus(box, key) {
  if (!key) return;
  const controls = [...box.querySelectorAll(MEMBER_CONTROL)];
  const target =
    controls.find((control) => control.dataset[key.attr] === key.id) ||
    controls.find((control) => memberControlKey(control)?.id === key.id) ||
    document.querySelector("#members-heading");
  target?.focus();
}
function roleCell(m, id, memberRole, owner, editableRole) {
  const email = esc(m.email || "member");
  return editableRole
    ? `<label class="sr-only" for="role-${esc(id)}">Role for ${email}</label><select id="role-${esc(id)}" data-role="${esc(id)}" aria-label="Role for ${email}">${owner ? `<option value="admin" ${memberRole === "admin" ? "selected" : ""}>Admin</option>` : ""}<option value="reviewer" ${memberRole === "reviewer" ? "selected" : ""}>Reviewer</option><option value="respondent" ${memberRole === "respondent" ? "selected" : ""}>Respondent</option></select>`
    : `<span class="member-role">${esc(m.role || "Member")}</span>`;
}
function memberRow(m, organization) {
  const owner = organization.role === "owner";
  const admin = organization.role === "admin";
  const id = memberId(m);
  const memberRole = String(m.role || "member").toLowerCase();
  const memberStatus = String(m.status || m.state || "active").toLowerCase();
  const manageable = owner
    ? memberRole !== "owner"
    : admin && !["owner", "admin"].includes(memberRole);
  const editableRole =
    owner && memberRole !== "owner" && memberStatus === "approved";
  const canRevoke = manageable && memberStatus !== "revoked";
  return `<tr><td data-label="Email"><span class="member-email">${icon("mail")}<span>${esc(m.email || "Email unavailable")}</span></span></td><td data-label="Role">${roleCell(m, id, memberRole, owner, editableRole)}</td><td data-label="Status">${statusBadge(memberStatus)}</td>${owner || admin ? `<td class="member-actions" data-label="Actions">${manageable && memberStatus === "pending" ? `<button class="icon-btn" data-approve="${esc(id)}" aria-label="Approve ${esc(m.email || "member")}" title="Approve">${icon("check")}</button>` : ""}${canRevoke ? `<button class="icon-btn danger-icon" data-revoke="${esc(id)}" aria-label="Revoke ${esc(m.email || "member")}" title="Revoke">${icon("trash-2")}</button>` : ""}</td>` : ""}</tr>`;
}
function memberTable(rows, organization) {
  const actions =
    organization.role === "owner" || organization.role === "admin";
  return `<div class="card member-table-card"><div class="table-wrap"><table class="simple-table"><thead><tr><th>Email</th><th>Role</th><th>Status</th>${actions ? "<th>Actions</th>" : ""}</tr></thead><tbody>${rows.map((m) => memberRow(m, organization)).join("")}</tbody></table></div></div>`;
}
function renderMembers(box, organization) {
  const { items, next } = state.members;
  const focusKey = captureMemberFocus(box);
  box.innerHTML = `${
    items.length
      ? memberTable(items, organization)
      : emptyCard("No members yet", "Members you add or approve appear here.")
  }${next ? '<button class="button secondary load-more" id="load-more-members">Load more members</button>' : ""}`;
  renderButtonIcons(box);
  bindMemberControls(box, organization.id);
  restoreMemberFocus(box, focusKey);
}
function bindMemberControls(box, orgId) {
  box.querySelectorAll("[data-role]").forEach((select) =>
    select.addEventListener("change", async () => {
      state.memberFocus = memberControlKey(select);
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
        state.memberFocus = memberControlKey(b);
        const unlock = lockControl(b);
        try {
          await api.approveMember({
            orgId,
            memberId: b.dataset.approve,
          });
          toast("Member approved.", "success");
          loadMembers();
        } catch (e) {
          state.memberFocus = null;
          toast(say(e));
          unlock();
        }
      }),
  );
  box.querySelectorAll("[data-revoke]").forEach(
    (b) =>
      (b.onclick = async () => {
        const member = state.members.items.find(
          (m) => memberId(m) === b.dataset.revoke,
        );
        if (
          !confirm(
            `Revoke ${member?.email || "this member"}? They lose access to this organization’s reviews but keep anything they already received.`,
          )
        )
          return;
        state.memberFocus = memberControlKey(b);
        const unlock = lockControl(b);
        try {
          await api.revokeMember({
            orgId,
            memberId: b.dataset.revoke,
          });
          toast("Membership revoked.", "success");
          loadMembers();
        } catch (e) {
          state.memberFocus = null;
          toast(say(e));
          unlock();
        }
      }),
  );
  box
    .querySelector("#load-more-members")
    ?.addEventListener("click", (event) => loadMoreMembers(event, box));
}
export async function loadMembers() {
  const organization = state.currentOrg,
    orgId = organization.id;
  const box = document.querySelector("#member-area");
  const wanted = state.members.orgId === orgId ? state.members.items.length : 0;
  const epoch = ++state.members.epoch;
  const isCurrent = () =>
    box.isConnected &&
    state.currentOrg?.id === orgId &&
    state.members.epoch === epoch;
  try {
    const { items, next } = await fetchMembers(orgId, wanted);
    if (!isCurrent()) return;
    Object.assign(state.members, { orgId, items, next });
    renderMembers(box, organization);
  } catch (e) {
    if (!isCurrent()) return;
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
export async function loadMoreMembers(event, box) {
  const button = event.currentTarget;
  const organization = state.currentOrg,
    orgId = organization.id,
    epoch = state.members.epoch,
    after = state.members.next,
    requestId = state.loadGeneration,
    requestedHash = routeHash();
  const isCurrent = () =>
    box.isConnected &&
    state.members.epoch === epoch &&
    isCurrentLoad({
      requestId,
      requestedHash,
      currentRequestId: state.loadGeneration,
      currentHash: routeHash(),
      requestedOrgId: orgId,
      currentOrgId: state.currentOrg?.id,
    });
  const unlock = lockControl(button, "Loading…");
  try {
    const page = await api.listMembers({ orgId, after });
    if (!isCurrent()) return;
    appendUnique(state.members.items, page.items);
    state.members.next = page.next ?? null;
    renderMembers(box, organization);
    (
      box.querySelector("#load-more-members") ||
      document.querySelector("#members-heading")
    )?.focus();
  } catch (error) {
    if (!isCurrent()) return;
    toast(say(error));
    unlock();
  }
}
