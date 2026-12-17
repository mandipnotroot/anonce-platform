// SPDX-License-Identifier: AGPL-3.0-only
import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import {
  deferred,
  fakeButton,
  loadModule,
  markup,
  sourceOf,
} from "./helpers.mjs";

const resultsGlobals = (extra = {}) => ({
  ...markup,
  root: {},
  esc: String,
  say: String,
  ...extra,
});

async function pagination(outcome, active, panelOverrides = {}) {
  let content = "",
    notice = "";
  const events = [];
  const button = fakeButton("Load more responses");
  const panel = {
    set innerHTML(value) {
      content = value;
    },
    querySelector() {
      return null;
    },
    querySelectorAll: () => [],
    addEventListener() {},
    focus() {
      events.push("panel");
    },
    ...panelOverrides,
  };
  const results = await loadModule("views/review-results.js", {
    real: ["components/icons.js", "format.js"],
    globals: resultsGlobals({
      api: { listResponses: () => outcome.promise },
      document: { querySelector: () => panel },
      emptyCard: () => "private response results",
      toast: (message) => {
        notice = message;
      },
    }),
  });
  const loadMore = results.createLoadMoreResponses({
    id: "review",
    review: { status: "published" },
    result: { items: [], next: "cursor" },
    isCurrent: () => active.value,
  });
  const request = loadMore({ currentTarget: button });
  return {
    request,
    panel,
    button,
    events,
    get content() {
      return content;
    },
    get notice() {
      return notice;
    },
  };
}

test("response pagination ignores stale success and failure", async () => {
  assert.doesNotMatch(sourceOf("router.js"), /renderRespond\(id\)/);
  for (const rejected of [false, true]) {
    const wait = deferred(),
      active = { value: true };
    const result = await pagination(wait, active);
    active.value = false;
    rejected
      ? wait.reject(new Error("stale page"))
      : wait.resolve({ items: [{ secret: true }], next: null });
    await result.request;
    assert.equal(result.content, "");
    assert.equal(result.notice, "");
    assert.equal(
      result.button.disabled,
      true,
      "a replaced page leaves its control alone",
    );
  }
  const failedPage = deferred();
  const failure = await pagination(failedPage, { value: true });
  assert.equal(failure.button.disabled, true);
  assert.equal(failure.button.textContent, "Loading…");
  failedPage.reject(new Error("page failed"));
  await failure.request;
  assert.equal(failure.notice, "page failed");
  assert.equal(
    failure.button.disabled,
    false,
    "a failure restores the control",
  );
  assert.equal(failure.button.textContent, "Load more responses");
  const freshPage = await pagination(
    { promise: Promise.resolve({ items: [], next: null }) },
    { value: true },
  );
  await freshPage.request;
  assert.equal(freshPage.content, "private response results");
  assert.equal(freshPage.notice, "", "a successful page shows no error");
});

test("loading more responses refocuses the new button, else the section title, else the panel", async () => {
  const moreButton = {
    name: "more",
    focus() {
      this.owner.events.push("button");
    },
    addEventListener() {},
  };
  const heading = {
    focus() {
      this.owner.events.push("heading");
    },
  };
  const attempt = async (elements) => {
    const harness = { events: [] };
    moreButton.owner = harness;
    heading.owner = harness;
    const result = await pagination(
      { promise: Promise.resolve({ items: [], next: null }) },
      { value: true },
      {
        querySelector: (selector) =>
          selector === "#load-more-responses"
            ? elements.more
            : selector === "#responses-heading"
              ? elements.heading
              : null,
        focus() {
          harness.events.push("panel");
        },
      },
    );
    await result.request;
    return harness.events;
  };
  assert.deepEqual(await attempt({ more: moreButton, heading }), ["button"]);
  assert.deepEqual(await attempt({ heading }), ["heading"]);
  assert.deepEqual(await attempt({}), ["panel"]);
  const source = sourceOf("views/review-results.js");
  assert.match(
    source,
    /id="responses-heading" tabindex="-1">Responses<\/h2>/,
    "the title can take scripted focus",
  );
});

async function exportHarness(outcome, active) {
  let click,
    downloads = 0,
    notices = 0;
  const button = fakeButton("Export CSV", "download");
  const revoked = [];
  const scheduled = [];
  let appendedAnchors = 0;
  let removedAnchors = 0;
  const document = {
    body: {
      appendChild(node) {
        node.isConnected = true;
        appendedAnchors++;
      },
    },
    querySelector: () => ({
      addEventListener(_name, callback) {
        click = callback;
      },
    }),
    createElement: () => ({
      remove() {
        this.isConnected = false;
        removedAnchors++;
      },
      click() {
        downloads++;
      },
    }),
  };
  const results = await loadModule("views/review-results.js", {
    real: ["components/icons.js", "dom.js", "format.js"],
    globals: resultsGlobals({
      api: { exportResponses: () => outcome.promise },
      document,
      URL: {
        createObjectURL: () => "blob:test",
        revokeObjectURL(url) {
          revoked.push(url);
        },
      },
      setTimeout(callback, delay) {
        scheduled.push({ callback, delay });
        return scheduled.length;
      },
      clearTimeout() {},
      toast: () => {
        notices++;
      },
    }),
  });
  results.bindResponseExports("review", () => active.value);
  const request = click({ currentTarget: button });
  return {
    request,
    button,
    revoked,
    scheduled,
    get appendedAnchors() {
      return appendedAnchors;
    },
    get removedAnchors() {
      return removedAnchors;
    },
    get downloads() {
      return downloads;
    },
    get notices() {
      return notices;
    },
  };
}

test("response exports ignore stale success and failure", async () => {
  for (const rejected of [false, true]) {
    const wait = deferred(),
      active = { value: true };
    const result = await exportHarness(wait, active);
    assert.equal(result.button.disabled, true, "export is busy while pending");
    assert.equal(result.button.textContent, "Preparing…");
    active.value = false;
    rejected
      ? wait.reject(new Error("stale export"))
      : wait.resolve({ blob: {}, filename: "responses.csv" });
    await result.request;
    assert.equal(result.downloads, 0);
    assert.equal(result.notices, 0);
    assert.equal(result.button.disabled, false, "export is restored");
    assert.equal(result.button.textContent, "Export CSV");
  }
  const freshExport = await exportHarness(
    { promise: Promise.resolve({ blob: {}, filename: "responses.csv" }) },
    { value: true },
  );
  await freshExport.request;
  assert.equal(freshExport.button.disabled, false);
  assert.equal(freshExport.downloads, 1);
  assert.equal(freshExport.notices, 1);
  assert.equal(freshExport.appendedAnchors, 1);
  assert.equal(freshExport.removedAnchors, 1);
  assert.deepEqual(freshExport.revoked, []);
  assert.equal(freshExport.scheduled[0].delay, 60_000);
  freshExport.scheduled[0].callback();
  assert.deepEqual(freshExport.revoked, ["blob:test"]);
});

test("JSON and CSV exports confirm that browser download started", async () => {
  const handlers = new Map();
  const notices = [];
  const clicks = [];
  const revoked = [];
  const timers = [];
  let urlNumber = 0;
  const results = await loadModule("views/review-results.js", {
    real: ["components/icons.js", "dom.js", "format.js"],
    globals: resultsGlobals({
      api: {
        async exportResponses({ format }) {
          return { blob: { format }, filename: `responses.${format}` };
        },
      },
      document: {
        body: {
          appendChild(node) {
            node.isConnected = true;
          },
        },
        querySelector(selector) {
          return {
            addEventListener(_type, handler) {
              handlers.set(selector, handler);
            },
          };
        },
        createElement() {
          return {
            remove() {
              this.isConnected = false;
            },
            click() {
              clicks.push(this.download);
            },
          };
        },
      },
      URL: {
        createObjectURL() {
          return `blob:${++urlNumber}`;
        },
        revokeObjectURL(url) {
          revoked.push(url);
        },
      },
      setTimeout(callback, delay) {
        timers.push({ callback, delay });
        return timers.length;
      },
      clearTimeout() {},
      toast: (message, type = "error") => notices.push({ message, type }),
    }),
  });
  results.bindResponseExports("review-1", () => true);
  const jsonButton = fakeButton("Export JSON", "download");
  const csvButton = fakeButton("Export CSV", "download");
  await handlers.get("#export-json")({ currentTarget: jsonButton });
  await handlers.get("#export-csv")({ currentTarget: csvButton });
  assert.equal(jsonButton.disabled, false, "buttons are restored after export");
  assert.equal(csvButton.disabled, false);
  assert.equal(jsonButton.textContent, "Export JSON");
  assert.equal(csvButton.textContent, "Export CSV");
  assert.deepEqual(clicks, ["responses.json", "responses.csv"]);
  assert.deepEqual(revoked, []);
  assert.deepEqual(
    timers.map(({ delay }) => delay),
    [60_000, 60_000],
  );
  timers.forEach(({ callback }) => callback());
  assert.deepEqual(revoked, ["blob:1", "blob:2"]);
  assert.deepEqual(notices, [
    { message: "JSON export download started.", type: "success" },
    { message: "CSV export download started.", type: "success" },
  ]);
});

test("response-results retry preserves the originating load guard", async () => {
  assert.match(
    sourceOf("views/review-detail.js"),
    /retry: \(\) => renderReview\(id, "results", isCurrent\)/,
  );
  const handlers = {};
  const results = await loadModule("views/review-results.js", {
    real: ["components/icons.js", "format.js"],
    globals: resultsGlobals({
      document: {
        querySelector: (selector) => ({
          addEventListener(_event, callback) {
            handlers[selector] = callback;
          },
        }),
      },
      toast() {},
    }),
  });
  let active = true,
    resolveFetch,
    rendered = 0;
  const pending = new Promise((resolve) => {
    resolveFetch = resolve;
  });
  const isCurrent = () => active;
  // The retry callback closes over the originating guard, as renderReview does.
  const renderReview = async (_id, _tab, guard) => {
    await pending;
    if (guard()) rendered++;
  };
  results.bindResponseResults({
    id: "review",
    review: {},
    result: { items: [], next: null },
    error: "",
    isCurrent,
    retry: () => renderReview("review", "results", isCurrent),
  });
  const retry = handlers["#retry-responses"]();
  active = false;
  resolveFetch();
  await retry;
  assert.equal(rendered, 0);
});

for (const [label, item, expected] of [
  ["UTC day start", { acceptedAt: "1735689600" }, "2025-01-01"],
  ["last second of a UTC day", { acceptedAt: "1735689599" }, "2024-12-31"],
  ["epoch", { acceptedAt: "0" }, "1970-01-01"],
  [
    "out-of-display-range uint64",
    { acceptedAt: "18446744073709551615" },
    "Unix time 18446744073709551615 (outside display range)",
  ],
  [
    "malformed timestamp",
    { acceptedAt: "not-a-time" },
    "Acceptance date unavailable",
  ],
  ["absent timestamp", {}, ""],
]) {
  test(`response results render ${label}`, async () => {
    const { renderResponseResults } = await loadModule(
      "views/review-results.js",
      {
        real: ["format.js"],
        globals: { ...markup },
      },
    );
    const html = renderResponseResults({ items: [item] }, "", {
      questions: [],
    });
    assert.equal(
      html.match(/<span class="help">([^<]*)<\/span>/)?.[1],
      expected,
    );
  });
}

for (const zone of [
  "Pacific/Kiritimati",
  "Pacific/Pago_Pago",
  "America/Los_Angeles",
  "UTC",
]) {
  test(`receipt date does not shift in ${zone}`, () => {
    const script = `
      import { formatReceiptDate } from ${JSON.stringify(new URL("../../../web/js/ui/format.js", import.meta.url).href)};
      console.log(JSON.stringify(["1735689599", "1735689600", "1735775999"].map(formatReceiptDate)));`;
    const out = execFileSync(
      process.execPath,
      ["--input-type=module", "-e", script],
      { env: { ...process.env, TZ: zone }, encoding: "utf8" },
    );
    assert.deepEqual(JSON.parse(out), [
      "2024-12-31",
      "2025-01-01",
      "2025-01-01",
    ]);
  });
}

test("review setup renderers share fields and preserve create/edit values safely", async () => {
  const editor = await loadModule("views/review-editor.js", {
    real: ["format.js", "components/question-editor.js", "components/forms.js"],
    globals: { ...markup, api: { MAX_TITLE_BYTES: 300 }, root: {} },
  });
  const forms = await loadModule("components/forms.js", {
    real: ["format.js"],
    globals: { ...markup, root: {} },
  });
  const create = editor.reviewFields({
    descriptionLimit: 1200,
    maxQuestionLabelBytes: 80,
  });
  assert.match(create, /placeholder="What would you like to learn\?"/);
  assert.match(create, /name="maxResponses"[^>]*value="1"/);
  // The title and description limits are bytes; maxlength alone counts
  // UTF-16 units, so each field also declares its byte limit for validation.
  assert.match(
    create,
    /name="title" required maxlength="300" data-max-bytes="300"/,
  );
  assert.match(
    create,
    /name="description" data-max-bytes="1200"[^>]*maxlength="1200"/,
  );
  assert.match(create, /name="maxResponses" type="number" min="1" max="100"/);
  assert.match(create, /Leave blank to open when published/);
  assert.match(create, /Leave blank to stay open until you close it/);
  assert.match(create, /id="questions" class="stack"><\/div>/);
  // The form is split into sections, each with one job.
  for (const section of ["Basics", "Responses and schedule", "Questions"])
    assert.match(
      create,
      new RegExp(
        `<section class="card form-section">[\\s\\S]*?>${section}</h2>`,
      ),
    );
  const edit = editor.reviewFields({
    descriptionLimit: 1200,
    maxQuestionLabelBytes: 80,
    review: {
      title: '<script "x">',
      description: "</textarea>",
      maxResponses: 3,
      opensAt: "open",
      closesAt: null,
      questions: [{ text: "Existing" }],
    },
  });
  assert.match(edit, /value="&lt;script &quot;x&quot;&gt;"/);
  assert.match(edit, /maxlength="1200">&lt;\/textarea&gt;<\/textarea>/);
  assert.match(edit, /value="3"/);
  assert.match(
    edit,
    /id="questions" class="stack"><div class="question">[\s\S]*?data-max-bytes="80"[^>]*value="Existing"/,
  );
  // Every form reports a failed submit in one announced place.
  assert.equal(
    forms.formError(),
    '<p class="form-error" data-form-error role="alert"></p>',
  );
  assert.equal(
    forms.formError("review-status"),
    '<p class="form-error" data-form-error role="alert" id="review-status"></p>',
  );
});

function respondHarness(api, extra = {}) {
  const frames = [];
  const notices = [];
  const nodes = new Map();
  let submit;
  const globals = {
    ...markup,
    api,
    frame: (...args) => frames.push(args),
    toast: (message) => notices.push(message),
    say: String,
    esc: (value) => String(value ?? ""),
    head: (...args) => args.join(" "),
    emptyCard: (...args) => args.join(" "),
    errorCard: (...args) => args.join(" "),
    formError: () => '<p class="form-error"></p>',
    showFormError: () => {},
    receiptHTML: () => "receipt",
    bind(_selector, callback) {
      submit = async (fd) => callback(fd);
    },
    document: {
      querySelectorAll: () => [],
      querySelector: (selector) =>
        nodes.get(selector) || { addEventListener() {}, focus() {} },
    },
    ...extra,
  };
  return { globals, frames, notices, nodes, submit: (fd) => submit(fd) };
}

test("late respond review success and failure do not render after navigation, active load renders", async () => {
  const router = sourceOf("router.js");
  assert.match(router, /renderRespond\(route\[1\], isCurrent\)/);
  async function attempt(outcome, current) {
    const h = respondHarness({ getReview: () => outcome.promise });
    const { renderRespond } = await loadModule("views/respond.js", {
      globals: h.globals,
    });
    return { rendering: renderRespond("review", current), ...h };
  }
  let active = true;
  const lateSuccess = deferred(),
    staleSuccess = await attempt(lateSuccess, () => active);
  // Change the route after the sensitive fetch begins, before it completes.
  active = false;
  lateSuccess.resolve({ title: "Private review", questions: [] });
  await staleSuccess.rendering;
  assert.deepEqual(staleSuccess.frames, []);

  active = true;
  const lateError = deferred(),
    staleError = await attempt(lateError, () => active);
  active = false;
  lateError.reject(new Error("late failure"));
  await staleError.rendering;
  assert.deepEqual(staleError.frames, []);
  assert.deepEqual(staleError.notices, []);

  const fresh = await attempt(
    { promise: Promise.resolve({ title: "Current", questions: [] }) },
    () => true,
  );
  await fresh.rendering;
  assert.equal(fresh.frames.length, 1);
  assert.match(fresh.frames[0][0], /Current/);
});

test("responses render review content and prepare answers by review ID", () => {
  const respond = sourceOf("views/respond.js");
  assert.match(respond, /export async function renderRespond\(id, isCurrent\)/);
  assert.match(respond, /contentState === "locked"/);
  assert.match(
    respond,
    /api\.prepareResponse\(\{\s*reviewId: id,\s*answers,?\s*\}\)/,
  );
});

test("respond submit and retry completions respect route invalidation", async () => {
  async function setup(api) {
    let active = true;
    const h = respondHarness({
      getReview: async () => ({ title: "Review", questions: [] }),
      ...api,
    });
    h.nodes.set("#respond", {
      addEventListener() {},
      classList: { add() {} },
    });
    h.nodes.set("#receipt", { innerHTML: "" });
    h.nodes.set("#retry", { disabled: false });
    h.nodes.set("#pending-state", { textContent: "" });
    const { renderRespond } = await loadModule("views/respond.js", {
      globals: h.globals,
    });
    await renderRespond("review", () => active);
    return {
      nodes: h.nodes,
      notices: h.notices,
      submit: (fd = { getAll: () => [], get: () => null }) => h.submit(fd),
      invalidate() {
        active = false;
      },
    };
  }

  const preparing = deferred();
  let submitCalls = 0;
  const duringPrepare = await setup({
    prepareResponse: () => preparing.promise,
    submitResponse: async () => {
      submitCalls++;
      return { status: "accepted" };
    },
  });
  const preparingRequest = duringPrepare.submit();
  duringPrepare.invalidate();
  preparing.resolve({ pendingId: "pending" });
  await preparingRequest;
  assert.equal(submitCalls, 0);
  assert.equal(duringPrepare.nodes.get("#receipt").innerHTML, "");

  for (const rejected of [false, true]) {
    const submission = deferred();
    let started;
    const submitStarted = new Promise((resolve) => {
      started = resolve;
    });
    const duringSubmit = await setup({
      prepareResponse: async () => ({ pendingId: "pending" }),
      submitResponse: () => {
        started();
        return submission.promise;
      },
    });
    const request = duringSubmit.submit();
    await submitStarted;
    duringSubmit.invalidate();
    rejected
      ? submission.reject(new Error("stale submit"))
      : submission.resolve({ status: "accepted", receipt: "secret" });
    await request;
    assert.equal(duringSubmit.nodes.get("#receipt").innerHTML, "");
    assert.deepEqual(duringSubmit.notices, []);
  }

  for (const rejected of [false, true]) {
    const lookup = deferred();
    const retry = await setup({
      prepareResponse: async () => ({ pendingId: "pending" }),
      submitResponse: async () => ({ status: "pending", pendingId: "pending" }),
      lookupReceipt: () => lookup.promise,
    });
    await retry.submit();
    const retryClick = retry.nodes.get("#retry").onclick;
    assert.equal(typeof retryClick, "function");
    const retryRequest = retryClick();
    retry.invalidate();
    rejected
      ? lookup.reject(new Error("stale lookup"))
      : lookup.resolve({ status: "accepted", receipt: "secret" });
    await retryRequest;
    assert.equal(
      retry.nodes.get("#receipt").innerHTML.includes("receipt"),
      false,
    );
    assert.equal(retry.nodes.get("#retry").disabled, true);
    assert.deepEqual(retry.notices, []);
  }

  const current = await setup({
    prepareResponse: async () => ({ pendingId: "pending" }),
    submitResponse: async () => ({ status: "accepted", receipt: "valid" }),
  });
  await current.submit();
  assert.equal(current.nodes.get("#receipt").innerHTML, "receipt");
});

test("text answers are never cut by the browser: no maxlength on the answer field", () => {
  assert.doesNotMatch(sourceOf("views/respond.js"), /maxlength/);
});

async function tooLargeHarness({ prepare }) {
  const typed = "界".repeat(6000);
  const listeners = [];
  const answers = [];
  const textarea = {
    value: typed,
    focused: false,
    focus() {
      this.focused = true;
    },
  };
  const shorter = { value: "short", focus() {} };
  const message = {
    textContent: "",
    focused: false,
    focus() {
      this.focused = true;
    },
  };
  const form = {
    hidden: false,
    addEventListener(name, fn) {
      if (name === "input") listeners.push(fn);
    },
    removeEventListener() {},
    querySelector: () => message,
    querySelectorAll: (selector) =>
      selector === "textarea" ? [shorter, textarea] : [],
  };
  const h = respondHarness(
    {
      getReview: async () => ({
        title: "R",
        questions: [{ id: "q", type: "text", required: false }],
      }),
      prepareResponse: async (input) => {
        answers.push(input.answers[0].value);
        return prepare();
      },
      submitResponse: async () => ({ status: "accepted", receipt: {} }),
    },
    {
      toast: () => h.notices.push("toast"),
    },
  );
  h.nodes.set("#respond", form);
  h.nodes.set("#receipt", { innerHTML: "" });
  const { renderRespond } = await loadModule("views/respond.js", {
    globals: h.globals,
  });
  await renderRespond("review", () => true);
  return { h, typed, answers, textarea, message, listeners };
}

test("an over-long response shows a plain message, keeps the text, and clears on edit", async () => {
  const error = Object.assign(new Error("RESPONSE_TOO_LARGE"), {
    code: "RESPONSE_TOO_LARGE",
    size: 524300,
    limit: 524288,
  });
  const t = await tooLargeHarness({
    prepare: async () => {
      throw error;
    },
  });
  await t.h.submit({ get: () => t.typed, getAll: () => [] });
  assert.equal(t.answers[0], t.typed, "the full text is submitted, not cut");
  assert.match(t.message.textContent, /too long to send/);
  assert.match(
    t.message.textContent,
    /12 bytes over the limit of 524,288 bytes/,
  );
  assert.equal(t.textarea.value, t.typed, "typed text stays intact");
  assert.equal(t.textarea.focused, true, "the longest answer takes focus");
  assert.deepEqual(t.h.notices, [], "the message is inline, not a toast");
  assert.equal(t.h.nodes.get("#receipt").innerHTML, "");
  t.listeners[0]();
  assert.equal(t.message.textContent, "", "editing clears the message");
  // The form is re-enabled: a later send goes through again.
  const ok = await tooLargeHarness({
    prepare: async () => ({ pendingId: "p" }),
  });
  await ok.h.submit({ get: () => ok.typed, getAll: () => [] });
  assert.equal(ok.answers[0].length, 6000);
  assert.equal(ok.message.textContent, "");
  assert.equal(ok.h.nodes.get("#receipt").innerHTML, "receipt");
});

test("receipt notice shows the UTC acceptance date only and has no time promise", async () => {
  const { receiptHTML } = await loadModule("components/receipt.js", {
    real: ["format.js"],
    globals: { ...markup },
  });
  const html = receiptHTML({ accepted_at: "1735689600" });
  assert.match(html, /Accepted on <time>2025-01-01<\/time>/);
  assert.doesNotMatch(receiptHTML({ accepted_at: "x" }), /<time>/);
  assert.match(receiptHTML(null), /Acceptance date unavailable/);
});
