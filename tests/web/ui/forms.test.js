// SPDX-License-Identifier: AGPL-3.0-only
import test from "node:test";
import assert from "node:assert/strict";
import { allSource, loadModule, sourceOf } from "./helpers.mjs";

const REAL = ["components/icons.js", "format.js"];
const load = (globals) =>
  loadModule("components/forms.js", { real: REAL, globals });

test("password fields come from one helper with a show/hide control", async () => {
  const forms = await load({ root: {} });
  const field = forms.passwordField({
    id: "pw",
    name: "password",
    label: "Password",
    autocomplete: "current-password",
    minlength: 12,
    help: "At least 12 characters.",
  });
  assert.match(
    field,
    /<label for="pw">Password<\/label><div class="password-field"><input id="pw" name="password" type="password" minlength="12" required autocomplete="current-password">/,
  );
  assert.match(
    field,
    /<button class="icon-button" type="button" aria-label="Show password" title="Show password" data-password-toggle><svg[^>]*><use href="[^"]*#eye">/,
  );
  assert.match(field, /<p class="help">At least 12 characters\.<\/p>/);
  // No screen writes its own password input.
  assert.doesNotMatch(
    allSource.replace(sourceOf("components/forms.js"), ""),
    /type="password"/,
  );
  for (const view of ["auth", "account"])
    assert.match(sourceOf(`views/${view}.js`), /passwordField\(/);
});

test("the show/hide control reveals and hides the typed text and says which", async () => {
  const forms = await load({ root: {} });
  const input = { type: "password" };
  const use = {
    href: "",
    setAttribute(name, value) {
      this[name] = value;
    },
  };
  const attributes = {};
  const toggle = {
    parentElement: { querySelector: () => input },
    setAttribute: (name, value) => (attributes[name] = value),
    querySelector: () => use,
  };
  let listener;
  forms.bindPasswordToggles({
    addEventListener: (_name, callback) => (listener = callback),
  });
  const click = (target) => listener({ target });
  click({ closest: () => toggle });
  assert.equal(input.type, "text");
  assert.equal(attributes["aria-pressed"], "true");
  assert.match(use.href, /#eye-off$/);
  click({ closest: () => toggle });
  assert.equal(input.type, "password");
  assert.equal(attributes["aria-pressed"], "false");
  assert.match(use.href, /#eye$/);
  // Clicks elsewhere are ignored.
  click({ closest: () => null });
  assert.equal(input.type, "password");
});

function formHarness({ submitFails, connected = true, hasError = true } = {}) {
  const errorLine = {
    textContent: "old",
    replaceChildren() {
      this.textContent = "";
    },
  };
  const label = { textContent: "Save draft" };
  const submit = {
    disabled: false,
    dataset: { busy: "Saving…" },
    querySelector: (selector) => (selector === ".button-label" ? label : null),
  };
  const form = {
    get isConnected() {
      return connected;
    },
    querySelector: (selector) =>
      selector === "[type=submit]"
        ? submit
        : selector === "[data-form-error]" && hasError
          ? errorLine
          : null,
  };
  const notices = [];
  const state = { busy: false };
  let submitHandler;
  const globals = {
    root: {},
    state,
    say: (error) => error.message,
    toast: (message) => notices.push(message),
    document: {
      querySelector: () => ({
        addEventListener: (_name, callback) => (submitHandler = callback),
      }),
    },
  };
  return {
    errorLine,
    label,
    submit,
    notices,
    state,
    globals,
    form,
    run: () => submitHandler({ preventDefault() {}, currentTarget: form }),
    submitFails,
  };
}

test("a failed form reports inline, next to the form, and not as a toast", async () => {
  const h = formHarness();
  const forms = await load({ ...h.globals, FormData: class {} });
  const gate = [];
  forms.bind("#form", async () => {
    gate.push(h.label.textContent);
    throw new Error("Email or password is incorrect.");
  });
  await h.run();
  assert.deepEqual(gate, ["Saving…"], "the button shows its busy label");
  assert.equal(h.errorLine.textContent, "Email or password is incorrect.");
  assert.deepEqual(h.notices, [], "no toast for a form failure");
  assert.equal(h.submit.disabled, false, "the button is usable again");
  assert.equal(h.label.textContent, "Save draft");
  assert.equal(h.state.busy, false);
});

test("an earlier error is cleared when the form is sent again", async () => {
  const h = formHarness();
  const forms = await load({ ...h.globals, FormData: class {} });
  let seen;
  forms.bind("#form", async () => {
    seen = h.errorLine.textContent;
  });
  await h.run();
  assert.equal(seen, "");
});

test("a failure with nowhere to show it, or after leaving the page, is a toast", async () => {
  for (const options of [{ hasError: false }, { connected: false }]) {
    const h = formHarness(options);
    const forms = await load({ ...h.globals, FormData: class {} });
    forms.bind("#form", async () => {
      throw new Error("Could not save.");
    });
    await h.run();
    assert.deepEqual(h.notices, ["Could not save."]);
  }
});

test("a form that is already sending ignores another submit", async () => {
  const h = formHarness();
  h.state.busy = true;
  const forms = await load({ ...h.globals, FormData: class {} });
  let calls = 0;
  forms.bind("#form", async () => calls++);
  await h.run();
  assert.equal(calls, 0);
});

test("opening one of a group of panels closes the others", async () => {
  const mk = (id) => {
    const listeners = {};
    const attributes = {};
    return {
      id,
      hidden: true,
      attributes,
      listeners,
      setAttribute: (name, value) => (attributes[name] = value),
      addEventListener: (name, callback) => (listeners[name] = callback),
      focused: 0,
      querySelector() {
        return { focus: () => this.focused++ };
      },
    };
  };
  const nodes = {
    "#a-toggle": mk("a-toggle"),
    "#a-area": mk("a-area"),
    "#b-toggle": mk("b-toggle"),
    "#b-area": mk("b-area"),
  };
  const forms = await load({
    root: {},
    document: { querySelector: (selector) => nodes[selector] || null },
  });
  forms.bindDisclosureGroup([
    ["#a-toggle", "#a-area"],
    ["#b-toggle", "#b-area"],
  ]);
  assert.equal(nodes["#a-toggle"].attributes["aria-expanded"], "false");
  assert.equal(nodes["#a-toggle"].attributes["aria-controls"], "a-area");
  nodes["#a-toggle"].listeners.click();
  assert.equal(nodes["#a-area"].hidden, false);
  assert.equal(nodes["#a-area"].focused, 1, "the first field takes focus");
  assert.equal(nodes["#a-toggle"].attributes["aria-expanded"], "true");
  nodes["#b-toggle"].listeners.click();
  assert.equal(nodes["#b-area"].hidden, false);
  assert.equal(nodes["#a-area"].hidden, true, "opening B closes A");
  assert.equal(nodes["#a-toggle"].attributes["aria-expanded"], "false");
  nodes["#b-toggle"].listeners.click();
  assert.equal(nodes["#b-area"].hidden, true, "the same toggle closes it");
  assert.equal(nodes["#a-area"].hidden, true);
  // The Organizations page puts add and invite in one group.
  assert.match(
    sourceOf("views/organizations.js"),
    /bindDisclosureGroup\(\[\s*\["#add-toggle", "#add-area"\],\s*\["#invite-toggle", "#invite-area"\],?\s*\]\)/,
  );
});

test("selects carry their own caret icon", async () => {
  const forms = await load({ root: {} });
  assert.match(
    forms.selectControl('name="role"', "<option>One</option>"),
    /^<span class="select"><select name="role"><option>One<\/option><\/select><svg class="icon"[^>]*><use href="[^"]*#chevron-down">/,
  );
  // Every select goes through the helper.
  assert.doesNotMatch(
    allSource.replace(sourceOf("components/forms.js"), ""),
    /<select/,
  );
});
