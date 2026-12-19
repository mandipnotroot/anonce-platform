// SPDX-License-Identifier: AGPL-3.0-only
import test from "node:test";
import assert from "node:assert/strict";
import {
  allSource,
  deferred,
  loadModule,
  plain,
  sourceOf,
} from "./helpers.mjs";

const routerSource = sourceOf("router.js");
const navigationSource = sourceOf("navigation.js");
const permissionsSource = sourceOf("permissions.js");

function guardHarness({ confirm }) {
  let hash = "#/account";
  const dialogs = [];
  const state = { phrase: ["new", "phrase"], acknowledgedPhraseHash: hash };
  const globals = {
    state,
    location: {
      get hash() {
        return hash;
      },
    },
    history: {
      replaceState(_state, _title, value) {
        hash = value;
      },
    },
    actionButton: () => "",
    // The dialog answers with a promise the test settles itself.
    confirmDialog(options) {
      const answer = deferred();
      dialogs.push({ options, answer });
      if (confirm !== undefined) answer.resolve(confirm);
      return answer.promise;
    },
  };
  return {
    state,
    globals,
    dialogs,
    setHash: (value) => (hash = value),
    get hash() {
      return hash;
    },
  };
}

test("cancelled route change preserves page and unsaved phrase; unload warns", async () => {
  const h = guardHarness({ confirm: false });
  const navigation = await loadModule("navigation.js", {
    real: ["components/recovery-phrase.js"],
    globals: { ...h.globals, toast() {}, esc: String },
  });
  const recovery = await loadModule("components/recovery-phrase.js", {
    globals: { ...h.globals, toast() {}, esc: String },
  });
  let loads = 0;
  navigation.registerLoader(() => loads++);
  h.setHash("#/overview");
  await navigation.onHashChange();
  assert.equal(h.hash, "#/account");
  assert.equal(h.state.phrase.length, 2);
  assert.equal(h.dialogs.length, 1);
  assert.equal(loads, 0);
  const event = {
    preventDefault() {
      this.prevented = true;
    },
  };
  recovery.warnBeforeUnload(event);
  assert.equal(event.prevented, true);
  assert.equal(event.returnValue, "");
  assert.equal(loads, 0);
});

test("the phrase guard asks in a dialog that keeps every warning fact", async () => {
  const h = guardHarness({ confirm: false });
  const navigation = await loadModule("navigation.js", {
    real: ["components/recovery-phrase.js"],
    globals: { ...h.globals, toast() {}, esc: String },
  });
  navigation.registerLoader(() => {});
  h.setHash("#/overview");
  await navigation.onHashChange();
  const { options } = h.dialogs[0];
  assert.equal(options.tone, "danger");
  assert.equal(options.confirmLabel, "Discard phrase");
  assert.equal(options.cancelLabel, "Keep phrase visible");
  assert.match(options.title, /without saving your recovery phrase/);
  assert.match(
    options.message,
    /have not confirmed saving your new recovery phrase\. Discarding it without a saved copy may prevent account recovery\./,
  );
});

test("while the dialog is open the phrase page stays in place and nothing loads", async () => {
  const h = guardHarness({});
  const navigation = await loadModule("navigation.js", {
    real: ["components/recovery-phrase.js"],
    globals: { ...h.globals, toast() {}, esc: String },
  });
  let loads = 0;
  navigation.registerLoader(() => loads++);
  h.setHash("#/overview");
  const pending = navigation.onHashChange();
  assert.equal(h.hash, "#/account", "the address is put back at once");
  assert.equal(h.state.phrase.length, 2, "the phrase is kept until decided");
  assert.equal(loads, 0);
  h.dialogs[0].answer.resolve(true);
  await pending;
  assert.equal(h.state.phrase, null);
  assert.equal(h.hash, "#/overview", "the chosen address is restored");
  assert.equal(loads, 1);
});

test("confirmed route discard clears phrase and phrase-free unload stays quiet", async () => {
  const h = guardHarness({ confirm: true });
  const navigation = await loadModule("navigation.js", {
    real: ["components/recovery-phrase.js"],
    globals: { ...h.globals, toast() {}, esc: String },
  });
  const recovery = await loadModule("components/recovery-phrase.js", {
    globals: { ...h.globals, toast() {}, esc: String },
  });
  let loads = 0;
  navigation.registerLoader(() => loads++);
  h.setHash("#/overview");
  await navigation.onHashChange();
  assert.equal(h.state.phrase, null);
  assert.equal(h.hash, "#/overview");
  assert.equal(loads, 1);
  const event = {
    preventDefault() {
      this.prevented = true;
    },
  };
  recovery.warnBeforeUnload(event);
  assert.equal(event.prevented, undefined);
});

test("main registers the window listeners and the first load, nothing else does", async () => {
  const listeners = [];
  let loads = 0;
  let toggles = 0;
  let registered;
  await loadModule("../main.js", {
    globals: {
      window: {
        addEventListener: (...args) => listeners.push(args),
      },
      bindPasswordToggles: () => toggles++,
      warnBeforeUnload: () => {},
      onHashChange: () => {},
      registerLoader: (fn) => (registered = fn),
      load: () => loads++,
    },
  });
  assert.deepEqual(
    listeners.map(([name, , capture]) => [name, capture]),
    [
      ["beforeunload", undefined],
      ["hashchange", undefined],
    ],
  );
  assert.equal(toggles, 1, "password toggles are bound once, on the root");
  assert.equal(loads, 1, "main starts the first load");
  assert.equal(typeof registered, "function");
  assert.doesNotMatch(
    allSource,
    /window\.addEventListener/,
    "views and components do not register window listeners",
  );
  assert.doesNotMatch(
    allSource,
    /^load\(\);/m,
    "only main starts the first load",
  );
});

test("response routes reject query parameters and extra path segments before auth or review fetch", async () => {
  const { hasUnsupportedResponseRoute: unsupported } = await loadModule(
    "navigation.js",
    {
      real: ["components/recovery-phrase.js"],
      globals: { state: {}, location: { hash: "" } },
    },
  );
  const id = "AAAAAAAAAAAAAAAAAAAAAA";
  assert.equal(unsupported(["respond", id], `/respond/${id}`), false);
  assert.equal(
    unsupported(["respond", id], `/respond/${id}?extra=value`),
    true,
  );
  assert.equal(
    unsupported(["respond", id, "extra"], `/respond/${id}/extra`),
    true,
  );
  // Not canonical 16-byte base64url: too short, wrong alphabet, stray bits.
  for (const bad of ["review", "AAAAAAAAAAAAAAAAAAAAAB", "../x", `${id}A`])
    assert.equal(unsupported(["respond", bad], `/respond/${bad}`), true, bad);
  const guard = routerSource.slice(
    routerSource.indexOf("export async function load()"),
    routerSource.indexOf("rememberNextRoute(route);"),
  );
  assert.match(
    guard,
    /hasUnsupportedResponseRoute\(route, respondHash\)[\s\S]*?renderUnsupportedResponse\(\)/,
  );
  assert.match(routerSource, /Unsupported response link/);
  assert.doesNotMatch(guard, /getSession|returnRoute\s*=/);
});

test("auth continuation preserves full invitation fragment through refresh and auth switches", () => {
  assert.match(
    routerSource,
    /state\.returnRoute =\s*route\[0\] === "respond"\s*\? routeHash\(\)/,
  );
  assert.match(
    routerSource,
    /hashParams\.has\("next"\)\s*\)\s*state\.returnRoute = hashParams\.get\("next"\)/,
  );
  assert.match(
    navigationSource,
    /function authHref\(mode\)[\s\S]*?encodeURIComponent\(state\.returnRoute\)/,
  );
  assert.match(sourceOf("views/auth.js"), /go\(destination\);\s*load\(\);/);
});

test("same-hash auth continuation reloads route without waiting for hashchange", async () => {
  let loads = 0;
  let hash = "#/respond/review?next=value";
  const location = {
    get hash() {
      return hash;
    },
    set hash(value) {
      hash = value.startsWith("#") ? value : `#${value}`;
    },
  };
  const navigation = await loadModule("navigation.js", {
    real: ["components/recovery-phrase.js"],
    globals: { state: {}, location },
  });
  navigation.registerLoader(() => loads++);
  navigation.go("/respond/review?next=value");
  assert.equal(loads, 1);
  assert.equal(location.hash, "#/respond/review?next=value");
  navigation.go("/overview");
  assert.equal(location.hash, "#/overview");
  assert.equal(loads, 1);
});

test("stale route loads cannot render, and recovery scope routes back to account", async () => {
  const navigation = await loadModule("navigation.js", {
    real: ["components/recovery-phrase.js"],
    globals: { state: {}, location: { hash: "" } },
  });
  const permissions = await loadModule("permissions.js");
  assert.equal(
    navigation.isCurrentLoad({
      requestId: 1,
      requestedHash: "/",
      currentRequestId: 2,
      currentHash: "/orgs",
    }),
    false,
  );
  assert.equal(
    navigation.isCurrentLoad({
      requestId: 2,
      requestedHash: "/orgs",
      currentRequestId: 2,
      currentHash: "/orgs",
    }),
    true,
  );
  assert.equal(
    navigation.isCurrentLoad({
      requestId: 2,
      requestedHash: "/",
      currentRequestId: 2,
      currentHash: "/",
      requestedOrgId: "team-a",
      currentOrgId: "team-b",
    }),
    false,
  );
  for (const [route, allowed] of [
    ["orgs", false],
    ["review", false],
    ["respond", false],
    ["account", true],
  ])
    assert.equal(
      permissions.isRouteAllowedForScope({ scope: "recovery" }, route),
      allowed,
    );
  assert.equal(permissions.isPermissionError({ status: 403 }), true);
  assert.equal(permissions.isPermissionError({ code: "NETWORK_ERROR" }), false);
  assert.match(
    routerSource,
    /linkButton\(\s*"account",\s*"Account & recovery",\s*"account"/,
  );
  assert.match(sourceOf("views/overview.js"), /Organization access pending/);
});

test("stale loads are checked against the current generation and hash", async () => {
  let hash = "#/orgs";
  const state = { loadGeneration: 3 };
  const navigation = await loadModule("navigation.js", {
    real: ["components/recovery-phrase.js"],
    globals: {
      state,
      location: {
        get hash() {
          return hash;
        },
      },
    },
  });
  assert.equal(navigation.isCurrentLoadState(3, "/orgs"), true);
  assert.equal(navigation.isCurrentLoadState(2, "/orgs"), false);
  hash = "#/account";
  assert.equal(navigation.isCurrentLoadState(3, "/orgs"), false);
});

test("organization permissions require approved selected membership and full scope", () => {
  assert.match(
    permissionsSource,
    /const isApprovedOrganization = \(organization\) =>[\s\S]*?=== "approved"/,
  );
  assert.match(
    permissionsSource,
    /const canCreateReviews = \(organization\) =>[\s\S]*?isApprovedOrganization/,
  );
  assert.match(
    sourceOf("views/review-editor.js"),
    /state\.session\?\.scope !== "full" \|\| !canCreateReviews\(state\.currentOrg\)/,
  );
  assert.match(
    routerSource,
    /findApprovedOrganization\(state\.orgs, state\.currentOrg\?\.id\)/,
  );
  assert.match(
    sourceOf("views/organizations.js"),
    /const selected = state\.orgs\.find\(\(o\) => o\.id === b\.dataset\.org\);[\s\S]*?if \(!isApprovedOrganization\(selected\)\) return;[\s\S]*?resetOrganizationView\(\)/,
  );
  assert.match(
    permissionsSource,
    /const canManageMemberships = \(organization\) =>[\s\S]*?\["owner", "admin"\]/,
  );
  assert.match(
    sourceOf("views/review-detail.js"),
    /state\.orgs\.find\(\(organization\) => organization\.id === reviewOrgId\)/,
  );
  assert.doesNotMatch(allSource, /Math\.max\([^)]*role|roleRank|highestRole/i);
});

test("selected membership controls role affordances and excludes pending or revoked organizations", async () => {
  const state = {
    reviews: ["old review"],
    pendingResponses: ["old response"],
    reviewNext: "cursor",
  };
  const run = await loadModule("permissions.js");
  const stateModule = await loadModule("state.js", {
    globals: { location: { hash: "" } },
  });
  const memberships = [
    { id: "team-a", role: "owner", status: "approved" },
    { id: "team-b", role: "respondent", status: "approved" },
    { id: "team-c", role: "admin", status: "pending" },
    { id: "team-d", role: "owner", status: "revoked" },
    { id: "team-e", role: "admin", status: "approved" },
  ];
  const respondentOrg = run.findApprovedOrganization(memberships, "team-b");
  assert.equal(respondentOrg.role, "respondent");
  assert.equal(run.canCreateReviews(respondentOrg), false);
  assert.equal(
    run.canCreateReviews(run.findApprovedOrganization(memberships, "team-a")),
    true,
  );
  assert.equal(run.findApprovedOrganization(memberships, "team-c"), null);
  assert.equal(run.findApprovedOrganization(memberships, "team-d"), null);
  let rosterRequests = 0;
  for (const organization of memberships) {
    run.loadMembersIfAllowed(organization, () => rosterRequests++);
  }
  assert.equal(rosterRequests, 2);
  Object.assign(stateModule.state, state);
  stateModule.resetOrganizationView();
  assert.deepEqual(plain(stateModule.state.reviews), []);
  assert.deepEqual(plain(stateModule.state.pendingResponses), []);
  assert.equal(stateModule.state.reviewNext, null);
});

test("review response controls remain creator-only for reviewer memberships", async () => {
  const detail = sourceOf("views/review-detail.js");
  assert.match(detail, /const canReviewResponses = canManage/);
  assert.doesNotMatch(
    allSource,
    /canManage \|\| currentOrg\?\.role === "reviewer"/,
  );
  assert.doesNotMatch(allSource, /Not authorized/);
  const { canManageMemberships: canManage } =
    await loadModule("permissions.js");
  assert.equal(canManage({ role: "reviewer", status: "approved" }), false);
  assert.equal(canManage({ role: "owner", status: "pending" }), false);
});
