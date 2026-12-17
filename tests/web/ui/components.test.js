// SPDX-License-Identifier: AGPL-3.0-only
import test from "node:test";
import assert from "node:assert/strict";
import { fakeButton, loadModule, sourceOf } from "./helpers.mjs";

const iconsSource = sourceOf("components/icons.js");
const formsSource = sourceOf("components/forms.js");

test("labelled buttons carry a sprite icon and label changes leave it alone", async () => {
  const icons = await loadModule("components/icons.js", {
    real: ["format.js"],
  });
  const action = icons.actionButton(
    "copy",
    "Copy <phrase>",
    'id="copy-it"',
    "secondary small",
  );
  assert.match(
    action,
    /^<button class="button secondary small" type="button" id="copy-it"><svg class="icon" aria-hidden="true" focusable="false"><use href="\.\/assets\/icons\.svg#copy"><\/use><\/svg><span class="button-label">Copy &lt;phrase&gt;<\/span><\/button>$/,
  );
  assert.match(
    icons.submitButton("save", "Save draft", "Saving…"),
    /type="submit" data-busy="Saving…"><svg[^>]*><use href="[^"]*#save">/,
  );
  assert.match(
    icons.linkButton("back", "Back", "orgs", "secondary"),
    /^<a class="button secondary" href="#\/orgs">.*#arrow-left.*Back<\/span><\/a>$/,
  );
  assert.match(
    icons.iconButton("dismiss", 'Say "no"'),
    /aria-label="Say &quot;no&quot;" title="Say &quot;no&quot;"/,
  );
  assert.equal(icons.icon("not-a-meaning"), "", "unknown names draw nothing");
  // Only the label span changes; the icon beside it stays in place.
  const control = fakeButton("Copy");
  icons.setButtonText(control, "Copying…");
  assert.equal(control.label.textContent, "Copying…");
});

test("busy controls stay disabled until restored and ignore a replaced page", async () => {
  const { lockControl } = await loadModule("components/icons.js", {
    globals: { root: {}, esc: String },
  });
  const button = fakeButton("Close review", "ban");
  const unlock = lockControl(button, "Closing…");
  assert.equal(button.disabled, true);
  assert.equal(button.textContent, "Closing…");
  unlock();
  assert.equal(button.disabled, false);
  assert.equal(button.textContent, "Close review");
  const iconOnly = fakeButton("");
  const restoreIcon = lockControl(iconOnly);
  assert.equal(iconOnly.disabled, true);
  restoreIcon();
  assert.equal(iconOnly.disabled, false);
  const replaced = fakeButton("Publish review");
  const restoreReplaced = lockControl(replaced, "Publishing…");
  replaced.isConnected = false;
  restoreReplaced();
  assert.equal(replaced.disabled, true, "a detached control is left alone");
});

test("toast notifications stack safely, cap at three, and dismiss independently", async () => {
  const nodes = new Map();
  const timers = new Map();
  let timerID = 0;
  let now = 0;
  class Element {
    constructor(tag) {
      this.tag = tag;
      this.children = [];
      this.attributes = {};
      this.removed = false;
      this.listeners = {};
    }
    setAttribute(key, value) {
      this.attributes[key] = value;
    }
    appendChild(child) {
      this.children.push(child);
      child.parentElement = this;
      return child;
    }
    append(...children) {
      children.forEach((child) => this.appendChild(child));
    }
    get firstElementChild() {
      return this.children[0] || null;
    }
    remove() {
      this.removed = true;
      if (this.parentElement)
        this.parentElement.children = this.parentElement.children.filter(
          (child) => child !== this,
        );
    }
    addEventListener(name, callback) {
      this.listeners[name] = callback;
    }
    matches(selector) {
      return selector === ":hover" && this.hovered === true;
    }
    contains(node) {
      return (
        this === node || this.children.some((child) => child.contains?.(node))
      );
    }
    set textContent(value) {
      this.text = value;
    }
    get textContent() {
      return (
        (this.text || "") +
        this.children.map((child) => child.textContent).join("")
      );
    }
  }
  const document = {
    activeElement: null,
    body: {
      appendChild(node) {
        nodes.set(`#${node.id}`, node);
      },
    },
    createElement(tag) {
      return new Element(tag);
    },
    querySelector(selector) {
      return nodes.get(selector);
    },
  };
  const { toast } = await loadModule("components/toast.js", {
    globals: {
      icon: () => "",
      document,
      Date: { now: () => now },
      queueMicrotask: (callback) => callback(),
      setTimeout(callback, delay) {
        timers.set(++timerID, { callback, delay });
        return timerID;
      },
      clearTimeout(id) {
        timers.delete(id);
      },
    },
  });
  toast("Copied.", "success");
  toast("Request failed.");
  toast("Third.");
  document.activeElement =
    document.querySelector("#toast-region").children[0].children[2];
  toast("Fourth.");
  const region = nodes.get("#toast-region");
  assert.equal(region.attributes.role, "region");
  assert.equal(region.children.length, 3);
  assert.equal(region.children[1].attributes.role, "alert");
  assert.equal(region.children[0].textContent.includes("Copied."), true);
  assert.equal(region.children[1].textContent.includes("Third."), true);
  assert.equal(region.children[2].textContent.includes("Fourth."), true);
  const focusedToast = region.children[0];
  const latestToast = region.children[2];
  const timerCount = timers.size;
  assert.equal(timerCount, 3, "eviction clears the oldest unfocused timeout");
  assert.ok([...timers.values()].every(({ delay }) => delay === 8000));
  now += 1000;
  focusedToast.listeners.pointerenter();
  assert.equal(timers.size, timerCount - 1, "hover pauses timeout");
  now += 5000;
  document.activeElement = null;
  focusedToast.listeners.pointerleave();
  assert.equal(timers.size, timerCount, "leaving resumes timeout");
  assert.equal(timers.get(focusedToast.dismissTimer).delay, 7000);
  now += 500;
  document.activeElement = focusedToast.children.at(-1);
  focusedToast.listeners.focusin();
  assert.equal(timers.size, timerCount - 1, "keyboard focus pauses timeout");
  now += 5000;
  document.activeElement = null;
  focusedToast.listeners.focusout();
  assert.equal(
    timers.size,
    timerCount,
    "leaving keyboard focus resumes timeout",
  );
  latestToast.children.at(-1).onclick();
  assert.equal(latestToast.removed, true);
  assert.equal(focusedToast.removed, false);
  assert.equal(region.children.length, 2);
  assert.equal(timers.size, 2, "manual dismissal clears its timeout");
  assert.equal(timers.get(focusedToast.dismissTimer).delay, 6500);
  assert.equal(timers.get(region.children[1].dismissTimer).delay, 8000);
  timers.get(focusedToast.dismissTimer).callback();
  assert.equal(
    focusedToast.removed,
    true,
    "timeout dismisses its notification",
  );
  assert.equal(region.children.length, 1);
  assert.equal(timers.size, 1);
});

test("loading, error, and figure cards share one structure", async () => {
  const icons = await loadModule("components/icons.js", {
    real: ["format.js"],
  });
  const cards = await loadModule("components/cards.js", {
    real: ["format.js"],
    globals: { icon: icons.icon, retryButton: icons.retryButton },
  });
  const failed = cards.errorCard("Reviews unavailable", "Try again shortly.");
  assert.match(failed, /#triangle-alert/);
  assert.match(
    failed,
    /<button class="button secondary" type="button" data-retry><svg[^>]*><use href="[^"]*#rotate-cw">[\s\S]*Try again<\/span>/,
  );
  assert.match(
    icons.retryButton('id="retry-responses"'),
    /id="retry-responses"[\s\S]*#rotate-cw[\s\S]*Try again/,
  );
  assert.match(
    cards.loadingCard("Loading members…"),
    /role="status"[^>]*aria-busy="true"[\s\S]*Loading members…/,
  );
  assert.match(
    cards.statCard("Accepted", "42", "success"),
    /class="stat-value">42</,
  );
  assert.match(
    cards.statCard("Accepted", "Not counted yet", "success"),
    /class="stat-value stat-text">Not counted yet</,
  );
  assert.match(
    cards.callout("warning", "<strong>Careful.</strong>", 'role="status"'),
    /^<div class="callout callout-warning" role="status"><svg[^>]*><use href="[^"]*#triangle-alert"><\/use><\/svg><div class="callout-body"><strong>Careful\.<\/strong><\/div><\/div>$/,
  );
});

test("every status has its own icon and tone, and unknown ones stay neutral", async () => {
  const icons = await loadModule("components/icons.js", {
    real: ["format.js"],
  });
  const cards = await loadModule("components/cards.js", {
    real: ["format.js"],
    globals: { icon: icons.icon, retryButton: icons.retryButton },
  });
  const badge = (status) => cards.statusBadge(status);
  assert.match(badge("closed"), /status-closed[\s\S]*#lock[\s\S]*Closed/);
  assert.match(badge("draft"), /status-muted[\s\S]*#pencil[\s\S]*Draft/);
  assert.match(badge("pending"), /status-warning[\s\S]*#clock[\s\S]*Pending/);
  assert.match(badge("revoked"), /status-danger[\s\S]*#ban[\s\S]*Revoked/);
  assert.match(badge("approved"), /status-positive[\s\S]*#circle-check/);
  assert.match(badge("current"), /status-positive[\s\S]*Current/);
  assert.match(badge("<odd>"), /#circle[\s\S]*&lt;odd&gt;/);
});

test("optional empty-state descriptions remain available", () => {
  assert.match(
    sourceOf("components/cards.js"),
    /function emptyCard\(t, d, act = "", iconName = "info"\)[\s\S]*?d \? `<p>\$\{esc\(d\)\}<\/p>` : ""/,
  );
});

test("required fields share a visible and screen-reader label marker", () => {
  assert.match(
    formsSource,
    /scope\.querySelectorAll\("\.field label"\)\.forEach\(\(label\) => \{[\s\S]*?label\.control\?\.required[\s\S]*?required-indicator[\s\S]*?accessibleMarker\.textContent = " required"/,
  );
});

test("field limits count UTF-8 bytes and review schedules must move forward", async () => {
  const forms = await loadModule("components/forms.js", {
    real: ["format.js"],
    globals: { root: {} },
  });
  const questions = await loadModule("components/question-editor.js", {
    real: ["format.js"],
    globals: {},
  });
  const field = (value, max) => ({
    value,
    dataset: { maxBytes: String(max), limitLabel: "Title" },
    message: "",
    setCustomValidity(message) {
      this.message = message;
    },
  });
  // 101 Nepali letters are 303 bytes but only 101 UTF-16 units, so maxlength
  // alone would let them through.
  const nepali = field("अ".repeat(101), 300);
  forms.checkByteLimit(nepali);
  assert.match(nepali.message, /Title is 303 bytes; the limit is 300/);
  const fits = field("अ".repeat(100), 300);
  forms.checkByteLimit(fits);
  assert.equal(fits.message, "");
  const schedule = (opens, closes) => {
    const closesAt = field(closes, 0);
    forms.checkSchedule({
      elements: { opensAt: { value: opens }, closesAt },
    });
    return closesAt.message;
  };
  assert.equal(schedule("", "2026-01-01T10:00"), "");
  assert.equal(schedule("2026-01-01T09:00", "2026-01-01T10:00"), "");
  assert.match(schedule("2026-01-01T10:00", "2026-01-01T10:00"), /after/);
  assert.match(schedule("2026-01-02T10:00", "2026-01-01T10:00"), /after/);
  const limits = { max_choices: 3, max_choice_label_bytes: 6 };
  const question = (type, options) => {
    const choices = field(options.join("\n"), 0);
    const container = { hidden: false };
    return {
      choices,
      container,
      querySelector: (selector) =>
        selector === "[name=qtype]"
          ? { value: type }
          : selector === "[name=qoptions]"
            ? choices
            : container,
    };
  };
  const tooMany = question("single", ["a", "b", "c", "d"]);
  questions.syncQuestionChoices(tooMany, limits);
  assert.match(tooMany.choices.message, /at most 3 choices/);
  const tooLong = question("multiple", ["a", "अ".repeat(3)]);
  questions.syncQuestionChoices(tooLong, limits);
  assert.match(tooLong.choices.message, /within 6 bytes/);
  const hiddenText = question("text", ["only one"]);
  questions.syncQuestionChoices(hiddenText, limits);
  assert.equal(hiddenText.choices.message, "");
  assert.equal(hiddenText.container.hidden, true);
});

test("question removal is a labelled danger button that keeps an accessible name", () => {
  assert.match(
    sourceOf("components/question-editor.js"),
    /actionButton\(\s*"remove",\s*"Remove",\s*'data-remove aria-label="Remove question"',\s*"danger-outline small",?\s*\)/,
  );
});

// A fake page root that records focus: activeElement lives on the document,
// the root only answers contains() for nodes it currently holds.
function frameHarness({ hash, lastFocused, focusInside }) {
  const inside = { name: "control" };
  const heading = {
    name: "h1",
    focused: false,
    focus() {
      this.focused = true;
    },
  };
  const main = {
    name: "main",
    focused: false,
    focus() {
      this.focused = true;
    },
    querySelector: (selector) => (selector === "h1" ? heading : null),
  };
  const root = {
    attributes: {},
    markup: "",
    setAttribute(key, value) {
      this.attributes[key] = value;
    },
    set innerHTML(value) {
      this.markup = value;
    },
    contains: (node) => node === inside,
    querySelector(selector) {
      if (selector === "#main-content") return main;
      if (selector === ".skip-link") return { addEventListener() {} };
      return null;
    },
  };
  const document = {
    title: "",
    activeElement: focusInside ? inside : null,
    body: { classList: { toggle() {} } },
  };
  const state = {
    session: null,
    currentOrg: null,
    lastFocusedRouteHash: lastFocused,
  };
  const scrolls = [];
  const globals = {
    document,
    window: { scrollTo: (...args) => scrolls.push(args) },
    root,
    state,
    esc: String,
    icon: () => "",
    linkButton: () => "",
    path: () => [],
    routeHash: () => hash,
    load() {},
    enhanceFields() {},
    api: { getSourceURL: () => "https://example.invalid/source" },
  };
  return { globals, heading, main, state, scrolls };
}

test("a same-route re-render keeps focus on the page heading when focus was inside", async () => {
  const inside = frameHarness({
    hash: "/orgs",
    lastFocused: "/orgs",
    focusInside: true,
  });
  const { frame } = await loadModule("components/frame.js", {
    globals: inside.globals,
  });
  frame("<h1>Page</h1>", "Page");
  assert.equal(inside.heading.focused, true, "focus returns to the new h1");
  assert.equal(inside.scrolls.length, 0, "a re-render does not scroll");

  const outside = frameHarness({
    hash: "/orgs",
    lastFocused: "/orgs",
    focusInside: false,
  });
  const second = await loadModule("components/frame.js", {
    globals: outside.globals,
  });
  second.frame("<h1>Page</h1>", "Page");
  assert.equal(outside.heading.focused, false, "focus is not stolen");

  const navigated = frameHarness({
    hash: "/account",
    lastFocused: "/orgs",
    focusInside: false,
  });
  const third = await loadModule("components/frame.js", {
    globals: navigated.globals,
  });
  third.frame("<h1>Page</h1>", "Page");
  assert.equal(navigated.heading.focused, true);
  assert.equal(navigated.state.lastFocusedRouteHash, "/account");
  assert.equal(navigated.scrolls.length, 1, "a new route scrolls to the top");
});

test("workspace navigation keeps complete accessible names and links the organization", () => {
  const frameSource = sourceOf("components/frame.js");
  assert.match(
    frameSource,
    /label: 'Account<span class="nav-detail"> &amp; recovery<\/span>'[\s\S]*?name: "Account and recovery"/,
  );
  assert.match(frameSource, /aria-current="page"/);
  assert.match(
    frameSource,
    /<a class="org-switch" href="#\/orgs" title="Switch organization" aria-label="Current organization: \$\{name\}\. Switch organization"/,
  );
  assert.match(frameSource, /<nav class="nav" aria-label="Main">/);
});
