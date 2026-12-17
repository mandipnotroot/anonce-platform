// SPDX-License-Identifier: AGPL-3.0-only
import test from "node:test";
import assert from "node:assert/strict";
import { deferred, loadModule, markup, plain, sourceOf } from "./helpers.mjs";

const membersSource = sourceOf("views/members.js");
const CONTROL = "[data-role],[data-approve],[data-revoke]";

// A page stand-in whose markup is parsed for the controls the tests need.
function pageHarness({ members, listMembers, hash = "/orgs" }) {
  const notices = [];
  const unlocks = [];
  let activeElement = null;
  const body = { name: "body" };
  const heading = {
    name: "heading",
    focus() {
      activeElement = this;
    },
  };
  const control = (kind, id) => ({
    dataset: { [kind]: id },
    closest: (selector) => (selector === CONTROL ? control.self : null),
    focus() {
      activeElement = this;
    },
    addEventListener() {},
  });
  const box = {
    isConnected: true,
    renders: 0,
    elements: [],
    set innerHTML(markup) {
      this.renders++;
      this.markup = markup;
      this.elements = [
        ...markup.matchAll(/data-(role|approve|revoke)="([^"]*)"/g),
      ].map(([, kind, id]) => {
        const element = control(kind, id);
        element.closest = () => element;
        return element;
      });
      if (markup.includes('id="load-more-members"')) {
        const more = {
          id: "load-more-members",
          dataset: {},
          closest: () => null,
          focus() {
            activeElement = this;
          },
          addEventListener() {},
        };
        this.elements.push(more);
      }
    },
    get innerHTML() {
      return this.markup;
    },
    contains(node) {
      return this.elements.includes(node);
    },
    querySelector(selector) {
      if (selector === "#load-more-members")
        return this.elements.find((e) => e.id === "load-more-members") || null;
      return null;
    },
    querySelectorAll(selector) {
      if (selector === CONTROL)
        return this.elements.filter((e) => e.id !== "load-more-members");
      const match = /^\[data-(\w+)\]$/.exec(selector);
      return match
        ? this.elements.filter((e) => e.dataset[match[1]] !== undefined)
        : [];
    },
  };
  const state = {
    loadGeneration: 2,
    currentOrg: { id: "org", role: "owner", status: "approved" },
    members: { orgId: "org", items: [], next: null, epoch: 0, ...members },
    memberFocus: null,
  };
  const globals = {
    state,
    location: {
      get hash() {
        return `#${hash}`;
      },
    },
    api: { listMembers },
    document: {
      get activeElement() {
        return activeElement;
      },
      body,
      querySelector: (selector) =>
        selector === "#member-area"
          ? box
          : selector === "#members-heading"
            ? heading
            : null,
    },
    toast: (message, type = "error") => notices.push({ message, type }),
    lockControl: () => () => unlocks.push(true),
    actionButton: markup.actionButton,
    selectControl: (attributes, options) =>
      `<select ${attributes}>${options}</select>`,
    icon: () => "",
    esc: String,
    say: String,
    statusBadge: () => "",
    emptyCard: (title) => `empty:${title}`,
    errorCard: () => "error",
    loadingCard: () => "loading",
    retryButton: () => "retry",
    protectRecoveryPhrase: () => true,
    confirmDialog: async () => true,
  };
  return {
    box,
    heading,
    state,
    globals,
    notices,
    unlocks,
    body,
    setActive: (element) => (activeElement = element),
    get active() {
      return activeElement;
    },
    navigate: (value) => (hash = value),
  };
}
const ids = (items) => Array.from(items, (m) => m.id);
const row = (id, extra = {}) => ({
  id,
  email: `${id}@example.net`,
  role: "reviewer",
  status: "approved",
  ...extra,
});
const load = (page) =>
  loadModule("views/members.js", {
    real: ["navigation.js", "format.js"],
    globals: page.globals,
  });

test("Load more members appends the next page, dedupes by id, and moves focus", async () => {
  const calls = [];
  const page = pageHarness({
    members: { items: [row("a"), row("b")], next: "cursor-1" },
    listMembers: async (input) => {
      calls.push(input);
      return { items: [row("b"), row("c")], next: null };
    },
  });
  const members = await load(page);
  const button = { currentTarget: { disabled: false, isConnected: true } };
  await members.loadMoreMembers(button, page.box);
  assert.deepEqual(plain(calls), [{ orgId: "org", after: "cursor-1" }]);
  assert.deepEqual(
    ids(page.state.members.items),
    ["a", "b", "c"],
    "pages append and duplicates are dropped",
  );
  assert.equal(page.state.members.next, null);
  assert.doesNotMatch(page.box.markup, /load-more-members/);
  assert.equal(page.active, page.heading, "focus falls back to the heading");
  assert.deepEqual(page.notices, []);
});

test("Load more members keeps the button focused while more pages remain", async () => {
  const page = pageHarness({
    members: { items: [row("a")], next: "cursor-1" },
    listMembers: async () => ({ items: [row("b")], next: "cursor-2" }),
  });
  const members = await load(page);
  await members.loadMoreMembers({ currentTarget: {} }, page.box);
  assert.equal(page.state.members.next, "cursor-2");
  assert.equal(page.active.id, "load-more-members");
});

test("Load more members ignores stale pages and restores the control on failure", async () => {
  for (const [label, change] of [
    ["route", (page) => page.navigate("/account")],
    ["reload", (page) => page.state.loadGeneration++],
    ["organization", (page) => (page.state.currentOrg = { id: "other" })],
    ["list reset", (page) => page.state.members.epoch++],
    ["detached", (page) => (page.box.isConnected = false)],
  ]) {
    for (const rejected of [false, true]) {
      const wait = deferred();
      const page = pageHarness({
        members: { items: [row("a")], next: "cursor-1" },
        listMembers: () => wait.promise,
      });
      const members = await load(page);
      const request = members.loadMoreMembers({ currentTarget: {} }, page.box);
      change(page);
      rejected
        ? wait.reject(new Error("stale"))
        : wait.resolve({ items: [row("z")], next: null });
      await request;
      assert.deepEqual(
        ids(page.state.members.items),
        ["a"],
        `${label}: a replaced page is not extended`,
      );
      assert.deepEqual(page.notices, [], `${label}: no stale toast`);
      assert.deepEqual(page.unlocks, [], `${label}: control left alone`);
    }
  }
  const failing = pageHarness({
    members: { items: [row("a")], next: "cursor-1" },
    listMembers: async () => {
      throw new Error("page failed");
    },
  });
  const members = await load(failing);
  await members.loadMoreMembers({ currentTarget: {} }, failing.box);
  assert.deepEqual(failing.notices, [
    { message: "page failed", type: "error" },
  ]);
  assert.equal(failing.unlocks.length, 1, "the button is restored");
  assert.equal(failing.state.members.next, "cursor-1", "the cursor is kept");
});

test("reloading after an action refetches the pages already loaded", async () => {
  const calls = [];
  const pages = {
    first: { items: [row("a", { status: "pending" }), row("b")], next: "c1" },
    c1: { items: [row("c")], next: null },
  };
  const page = pageHarness({
    members: { items: [row("a"), row("b"), row("c")], next: null },
    listMembers: async (input) => {
      calls.push(input);
      return input.after ? pages[input.after] : pages.first;
    },
  });
  const members = await load(page);
  await members.loadMembers();
  assert.deepEqual(plain(calls), [
    { orgId: "org" },
    { orgId: "org", after: "c1" },
  ]);
  assert.deepEqual(
    ids(page.state.members.items),
    ["a", "b", "c"],
    "loaded pages survive the reload",
  );
  assert.equal(page.state.members.next, null);
  // A first load only fetches the first page.
  calls.length = 0;
  page.state.members.items = [];
  await members.loadMembers();
  assert.deepEqual(plain(calls), [{ orgId: "org" }]);
  assert.equal(page.state.members.next, "c1");
  assert.match(page.box.markup, /id="load-more-members"/);
});

test("a late reload for an earlier list is ignored", async () => {
  const slow = deferred();
  const page = pageHarness({
    members: { items: [], next: null },
    listMembers: () => slow.promise,
  });
  const members = await load(page);
  const reload = members.loadMembers();
  page.state.members.epoch++;
  slow.resolve({ items: [row("late")], next: null });
  await reload;
  assert.deepEqual(plain(page.state.members.items), []);
  assert.equal(page.box.renders, 0);
});

test("focus returns to the same member's control after the list reloads", async () => {
  const listing = (items) => async () => ({ items, next: null });
  // The same control still exists after the reload.
  const same = pageHarness({
    members: { items: [row("a", { status: "pending" })], next: null },
    listMembers: listing([row("a", { status: "pending" })]),
  });
  const sameModule = await load(same);
  await sameModule.loadMembers();
  const approve = same.box.elements.find((e) => e.dataset.approve === "a");
  same.setActive(approve);
  await sameModule.loadMembers();
  assert.notEqual(same.active, approve, "the control was re-rendered");
  assert.equal(same.active.dataset.approve, "a");

  // The control is gone, but another control of the same member remains.
  let shown = [row("a", { status: "pending" })];
  const moved = pageHarness({
    members: { items: shown, next: null },
    listMembers: async () => ({ items: shown, next: null }),
  });
  const movedModule = await load(moved);
  await movedModule.loadMembers();
  moved.setActive(moved.box.elements.find((e) => e.dataset.approve === "a"));
  shown = [row("a")];
  await movedModule.loadMembers();
  assert.notEqual(moved.active, moved.heading);
  assert.equal(
    Object.values(moved.active.dataset)[0],
    "a",
    "another control of the same member",
  );

  // The member's controls are all gone: the section heading takes focus.
  shown = [row("a", { status: "pending" })];
  const removed = pageHarness({
    members: { items: shown, next: null },
    listMembers: async () => ({ items: shown, next: null }),
  });
  const removedModule = await load(removed);
  await removedModule.loadMembers();
  removed.setActive(
    removed.box.elements.find((e) => e.dataset.approve === "a"),
  );
  shown = [row("a", { status: "revoked" })];
  await removedModule.loadMembers();
  assert.equal(removed.active, removed.heading);

  // A control disabled during its request has dropped focus to the body: the
  // control last used keeps its place.
  const lost = pageHarness({
    members: { items: [row("a", { status: "pending" })], next: null },
    listMembers: listing([row("a", { status: "pending" })]),
  });
  const lostModule = await load(lost);
  await lostModule.loadMembers();
  lost.state.memberFocus = { attr: "approve", id: "a" };
  lost.setActive(lost.body);
  await lostModule.loadMembers();
  assert.equal(lost.active.dataset.approve, "a");
  assert.equal(
    lost.state.memberFocus,
    null,
    "the remembered control is used once",
  );

  // Focus the visitor moved elsewhere is never taken.
  const elsewhere = pageHarness({
    members: { items: [row("a", { status: "pending" })], next: null },
    listMembers: listing([row("a", { status: "pending" })]),
  });
  const elsewhereModule = await load(elsewhere);
  elsewhere.state.memberFocus = { attr: "approve", id: "a" };
  const outside = { name: "outside" };
  elsewhere.setActive(outside);
  await elsewhereModule.loadMembers();
  assert.equal(elsewhere.active, outside);
});

test("the member list loads more pages with the review pattern and classes", () => {
  assert.match(
    membersSource,
    /actionButton\(\s*"loadMore",\s*"Load more members",\s*'id="load-more-members"',\s*"secondary load-more",?\s*\)/,
  );
  assert.match(membersSource, /lockControl\(button, "Loading…"\)/);
  assert.match(
    sourceOf("views/organizations.js"),
    /id="members-heading" class="section-title" tabindex="-1"/,
  );
});

test("members are a list with visible Approve and Revoke labels, not icon-only buttons", async () => {
  const items = [
    row("a", { status: "pending", role: "respondent" }),
    row("b", { role: "admin" }),
    row("c", { status: "revoked" }),
  ];
  const page = pageHarness({
    members: { items, next: null },
    listMembers: async () => ({ items, next: null }),
  });
  page.state.currentOrg = { id: "org", role: "owner", status: "approved" };
  page.globals.statusBadge = markup.statusBadge;
  const module = await load(page);
  await module.loadMembers();
  const html = page.box.markup;
  assert.match(html, /^<ul class="card card-list" role="list">/);
  assert.equal((html.match(/<li class="member-row/g) || []).length, 3);
  assert.match(
    html,
    /data-approve="a" aria-label="Approve a@example\.net"[^>]*><svg[\s\S]*?#check[\s\S]*?<span class="button-label">Approve<\/span>/,
  );
  assert.match(
    html,
    /class="button danger-outline small"[^>]*data-revoke="a"[\s\S]*?<span class="button-label">Revoke<\/span>/,
  );
  assert.doesNotMatch(html, /data-revoke="c"|data-approve="b"/);
  assert.doesNotMatch(html, /<table|data-label=|trash-2/);
  // Revoking asks in a dialog that names the member and the consequence.
  assert.match(membersSource, /await confirmDialog\(\{[\s\S]*?tone: "danger"/);
  assert.doesNotMatch(membersSource, /\bconfirm\(/);
});

test("revoking runs only after the dialog is confirmed", async () => {
  for (const answer of [false, true]) {
    const page = pageHarness({
      members: { items: [row("a")], next: null },
      listMembers: async () => ({ items: [row("a")], next: null }),
    });
    const calls = [];
    const dialogs = [];
    page.globals.api.revokeMember = async (args) => calls.push(args);
    page.globals.confirmDialog = async (options) => {
      dialogs.push(options);
      return answer;
    };
    page.globals.toast = () => {};
    const module = await load(page);
    await module.loadMembers();
    const revoke = page.box.elements.find((e) => e.dataset.revoke === "a");
    revoke.isConnected = true;
    await revoke.onclick();
    assert.equal(dialogs.length, 1);
    assert.equal(dialogs[0].title, "Revoke a@example.net?");
    assert.equal(dialogs[0].confirmLabel, "Revoke access");
    assert.equal(dialogs[0].tone, "danger");
    assert.match(dialogs[0].message, /keep anything they already received/);
    assert.equal(calls.length, answer ? 1 : 0);
  }
});
