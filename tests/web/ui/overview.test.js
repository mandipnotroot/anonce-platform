// SPDX-License-Identifier: AGPL-3.0-only
import test from "node:test";
import assert from "node:assert/strict";
import {
  allSource,
  deferred,
  fakeButton,
  loadModule,
  markup,
  plain,
  sourceOf,
} from "./helpers.mjs";

const overviewSource = sourceOf("views/overview.js");

test("review dashboard hides locked member metadata and aggregates creator-owned reviews only", async () => {
  const creator = {
    id: "creator",
    is_creator: true,
    status: "published",
    contentState: "unlocked",
    accepted_count: "4",
    issued_count: "7",
    title: "Creator review",
  };
  const member = {
    id: "member",
    is_creator: false,
    status: "published",
    contentState: "locked",
    title: "Secret title",
  };
  let rendered;
  const overview = await loadModule("views/overview.js", {
    real: ["permissions.js", "format.js"],
    globals: {
      ...markup,
      state: {
        reviews: [creator, member],
        currentOrg: { role: "reviewer", status: "approved" },
        reviewNext: null,
        pendingResponses: [],
      },
      frame(markup) {
        rendered = markup;
      },
      head: () => "",
      statCard: (label, value) => `${label} ${value}`,
      statusBadge: () => "Open",
      emptyCard: () => "",
      root: {
        querySelectorAll() {
          return [];
        },
      },
      document: {
        querySelector() {
          return null;
        },
      },
    },
  });
  overview.renderHome();
  assert.match(rendered, /Reviews you created/);
  assert.match(rendered, /4 responses accepted/);
  assert.match(rendered, /7 permissions issued/);
  assert.match(rendered, /Response permissions issued 7/);
  assert.doesNotMatch(rendered, /Secret title|Unavailable accepted|0 accepted/);
  assert.match(
    sourceOf("permissions.js"),
    /isReviewOwner = \(r\) => r\.is_creator === true/,
  );
});

test("dashboard exposes local completion and response action for creators and members", () => {
  assert.match(overviewSource, /You responded on this browser/);
  assert.match(overviewSource, /No response from this browser yet/);
  assert.match(overviewSource, /completedOnThisBrowser === true/);
  assert.match(overviewSource, /const respond =\s*r\.status === "published"/);
  assert.match(overviewSource, /const actions = manage \+ respond;/);
  assert.match(
    overviewSource,
    /class="review-meta">\$\{statusBadge\(r\.status\)\}\$\{metrics\}\$\{detail \?/,
  );
  assert.match(overviewSource, /Review content could not be verified/);
  const detail = sourceOf("views/review-detail.js");
  assert.match(
    detail,
    /currently approved organization members access to the questions/,
  );
  assert.match(detail, /Members approved later need a future review/);
  assert.doesNotMatch(allSource, /pending globally|not submitted/i);
});

test("the overview uses plain words for counts, empty lists and row actions", () => {
  for (const jargon of [
    /Issued authorizations/,
    /Your reviews shown/,
    /No completion recorded here/,
    /"Unavailable"/,
    /Nothing here yet/,
    /Revision "/,
  ])
    assert.doesNotMatch(allSource, jargon);
  assert.match(overviewSource, /Response permissions issued/);
  assert.match(overviewSource, /Reviews you created/);
  assert.match(overviewSource, /No reviews yet/);
  assert.match(overviewSource, /"Edit draft"/);
  assert.match(overviewSource, /"View responses"/);
  assert.match(
    sourceOf("views/review-detail.js"),
    /"Version " \+ review\.revision/,
  );
});

test("membership guidance remains available", () => {
  assert.match(
    sourceOf("views/organizations.js"),
    /This adds an existing account immediately\. New members can register first or join with an invite link\./,
  );
  assert.match(
    sourceOf("views/review-detail.js"),
    /Members approved later need a future review/,
  );
});

function pendingHarness(
  pendingResponses = [{ pendingId: "p1" }, { pendingId: "p2" }],
) {
  const rendered = [];
  const notices = [];
  let focused = "";
  const status = { textContent: "" };
  const row = { querySelector: () => status };
  const button = fakeButton("Check status");
  button.closest = () => row;
  const state = {
    loadGeneration: 5,
    pendingResponses,
    reviews: [],
    reviewNext: null,
    currentOrg: { role: "reviewer", status: "approved" },
  };
  let hash = "/";
  let outcome = deferred();
  return loadModule("views/overview.js", {
    real: [
      "permissions.js",
      "format.js",
      "components/icons.js",
      "navigation.js",
    ],
    globals: {
      ...markup,
      state,
      location: {
        get hash() {
          return `#${hash}`;
        },
      },
      api: {
        lookupReceipt: () => outcome.promise,
        submitResponse: async () => ({ status: "pending" }),
      },
      frame: (markup) => rendered.push(markup),
      head: () => "",
      statCard: () => "",
      statusBadge: () => "",
      emptyCard: () => "",
      root: { querySelectorAll: () => [] },
      document: {
        querySelector: (selector) =>
          selector === "[data-pending]" && state.pendingResponses.length
            ? {
                focus() {
                  focused = "pending";
                },
              }
            : selector === "#reviews-heading"
              ? {
                  focus() {
                    focused = "reviews";
                  },
                }
              : null,
      },
      toast: (message, type = "error") => notices.push({ message, type }),
      esc: String,
      protectRecoveryPhrase: () => true,
    },
  }).then((overview) => ({
    overview,
    button,
    status,
    rendered,
    notices,
    state,
    get focused() {
      return focused;
    },
    navigate: (value) => (hash = value),
    next: () => (outcome = deferred()),
    get outcome() {
      return outcome;
    },
  }));
}

test("a pending response that finishes on the overview renders it once", async () => {
  const h = await pendingHarness();
  const request = h.overview.resumePending("p1", h.button);
  assert.equal(h.button.disabled, true);
  h.outcome.resolve({ status: "accepted" });
  await request;
  assert.equal(h.rendered.length, 1);
  assert.deepEqual(plain(h.state.pendingResponses), [{ pendingId: "p2" }]);
  assert.deepEqual(h.notices, [
    { message: "Response accepted.", type: "success" },
  ]);
});

test("a finalized response limit removes the last pending row and restores focus", async () => {
  const h = await pendingHarness([{ pendingId: "p1" }]);
  const request = h.overview.resumePending("p1", h.button);
  h.outcome.resolve({ status: "limit_reached", pendingId: "p1" });
  await request;
  assert.deepEqual(plain(h.state.pendingResponses), []);
  assert.equal(h.rendered.length, 1);
  assert.doesNotMatch(h.rendered[0], /Responses to finish/);
  assert.equal(h.focused, "reviews");
  assert.deepEqual(h.notices, [
    {
      message: "You’ve reached the response limit for this review.",
      type: "error",
    },
  ]);
});

test("a late pending response result does not render the overview over another page", async () => {
  for (const change of ["route", "reload"]) {
    const h = await pendingHarness();
    const request = h.overview.resumePending("p1", h.button);
    if (change === "route") h.navigate("/account");
    else h.state.loadGeneration++;
    h.outcome.resolve({ status: "accepted" });
    await request;
    assert.deepEqual(h.rendered, [], `${change} change blocks the render`);
    assert.deepEqual(h.notices, []);
    assert.deepEqual(
      plain(h.state.pendingResponses),
      [{ pendingId: "p2" }],
      "the finished response is still removed from the list",
    );
  }
  const failing = await pendingHarness();
  const failed = failing.overview.resumePending("p1", failing.button);
  failing.navigate("/orgs");
  failing.outcome.reject(new Error("late failure"));
  await failed;
  assert.deepEqual(failing.rendered, []);
  assert.deepEqual(failing.notices, [], "no error toast on another page");
  const processing = await pendingHarness();
  const waiting = processing.overview.resumePending("p1", processing.button);
  processing.navigate("/orgs");
  processing.outcome.resolve({ status: "pending" });
  await waiting;
  assert.equal(processing.status.textContent, "");
  assert.equal(processing.button.disabled, false);
});
