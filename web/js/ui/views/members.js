// SPDX-License-Identifier: AGPL-3.0-only
import * as api from "../../app/index.js";
import {
  emptyCard,
  errorCard,
  loadingCard,
  statusBadge,
} from "../components/cards.js";
import { confirmDialog } from "../components/dialog.js";
import { selectControl } from "../components/forms.js";
import { actionButton, lockControl, retryButton } from "../components/icons.js";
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
  const option = (value, label) =>
    `<option value="${value}" ${memberRole === value ? "selected" : ""}>${label}</option>`;
  return editableRole
    ? `<label class="sr-only" for="role-${esc(id)}">Role for ${email}</label>${selectControl(`id="role-${esc(id)}" data-role="${esc(id)}" aria-label="Role for ${email}"`, `${owner ? option("admin", "Admin") : ""}${option("reviewer", "Reviewer")}${option("respondent", "Respondent")}`)}`
    : `<span class="member-role-text">${esc(m.role || "Member")}</span>`;
}
function memberActions(m, id, manageable, memberStatus) {
  const email = esc(m.email || "member");
  const approve =
    manageable && memberStatus === "pending"
      ? actionButton(
          "approve",
          "Approve",
          `data-approve="${esc(id)}" aria-label="Approve ${email}"`,
          "secondary small",
        )
      : "";
  const revoke =
    manageable && memberStatus !== "revoked"
      ? actionButton(
          "revoke",
          "Revoke",
          `data-revoke="${esc(id)}" aria-label="Revoke ${email}"`,
          "danger-outline small",
        )
      : "";
  return approve || revoke
    ? `<div class="member-actions">${approve}${revoke}</div>`
    : "";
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
  return `<li class="member-row${editableRole ? " has-role-control" : ""}"><div class="member-email">${esc(m.email || "Email unavailable")}</div><div class="member-role">${roleCell(m, id, memberRole, owner, editableRole)}</div><div class="member-status">${statusBadge(memberStatus)}</div>${memberActions(m, id, manageable, memberStatus)}</li>`;
}
function memberList(rows, organization) {
  return `<ul class="card card-list" role="list">${rows.map((m) => memberRow(m, organization)).join("")}</ul>`;
}
function renderMembers(box, organization) {
  const { items, next } = state.members;
  const focusKey = captureMemberFocus(box);
  box.innerHTML = `${
    items.length
      ? memberList(items, organization)
      : emptyCard(
          "No members yet",
          "Members you add or approve appear here.",
          "",
          "members",
        )
  }${next ? actionButton("loadMore", "Load more members", 'id="load-more-members"', "secondary load-more") : ""}`;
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
        const confirmed = await confirmDialog({
          title: `Revoke ${member?.email || "this member"}?`,
          message:
            "They lose access to this organization’s reviews but keep anything they already received.",
          confirmLabel: "Revoke access",
          confirmIcon: "revoke",
          tone: "danger",
        });
        if (!confirmed || !b.isConnected) return;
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
