// SPDX-License-Identifier: AGPL-3.0-only
import test from "node:test";
import assert from "node:assert/strict";
import {
  allSource,
  fakeButton,
  loadModule,
  markup,
  sourceOf,
} from "./helpers.mjs";

// A small stand-in for <dialog>: showModal opens it, close() fires "close"
// with the returnValue, and a submit button's value becomes that returnValue.
function createDocument() {
  const events = [];
  const body = {
    children: [],
    appendChild(node) {
      this.children.push(node);
      node.isConnected = true;
    },
  };
  const opener = {
    isConnected: true,
    focused: 0,
    focus() {
      this.focused++;
    },
  };
  class Dialog {
    constructor() {
      this.attributes = {};
      this.listeners = {};
      this.open = false;
      this.returnValue = "";
      this.isConnected = false;
    }
    setAttribute(name, value) {
      this.attributes[name] = value;
    }
    addEventListener(name, callback) {
      this.listeners[name] = callback;
    }
    showModal() {
      this.open = true;
      events.push("showModal");
    }
    close(value) {
      if (!this.open) return;
      this.open = false;
      if (value !== undefined) this.returnValue = value;
      this.listeners.close?.();
    }
    remove() {
      this.isConnected = false;
      body.children = body.children.filter((node) => node !== this);
    }
    // What the browser does when a form button with a value is activated.
    press(value) {
      this.close(value);
    }
    // Escape: the browser closes the dialog without a return value.
    escape() {
      this.returnValue = "";
      this.close();
    }
    click(target = this) {
      this.listeners.click?.({ target });
    }
  }
  const document = {
    activeElement: opener,
    body,
    createElement(tag) {
      assert.equal(tag, "dialog");
      return new Dialog();
    },
  };
  return { document, body, opener, events };
}

const load = (document) =>
  loadModule("components/dialog.js", {
    real: ["format.js"],
    globals: { ...markup, document },
  });
const options = {
  title: "Close this review?",
  message: "It will stop accepting new responses, and it cannot be reopened.",
  confirmLabel: "Close review",
  confirmIcon: "close",
  tone: "danger",
};

test("the dialog names the decision, the consequence and the specific action", async () => {
  const env = createDocument();
  const { confirmDialog } = await load(env.document);
  const answer = confirmDialog(options);
  const dialog = env.body.children[0];
  assert.equal(env.events[0], "showModal", "it opens as a modal dialog");
  assert.match(dialog.className, /dialog-danger/);
  assert.match(
    dialog.innerHTML,
    /<h2 id="dialog-\d+-title">Close this review\?<\/h2>/,
  );
  assert.match(
    dialog.innerHTML,
    /id="dialog-\d+-message">It will stop accepting new responses, and it cannot be reopened\.</,
  );
  assert.match(
    dialog.innerHTML,
    /class="button danger" type="submit" value="confirm"><svg[^>]*><use href="[^"]*#lock"[\s\S]*?Close review<\/span>/,
  );
  assert.match(
    dialog.innerHTML,
    /class="button secondary" type="submit" value="cancel" formnovalidate autofocus>[\s\S]*?#x[\s\S]*?Cancel<\/span>/,
  );
  assert.match(dialog.attributes["aria-labelledby"], /^dialog-\d+-title$/);
  assert.match(dialog.attributes["aria-describedby"], /^dialog-\d+-message$/);
  dialog.press("cancel");
  assert.equal(await answer, false);
});

test("only the confirm button resolves true", async () => {
  const env = createDocument();
  const { confirmDialog } = await load(env.document);
  const confirmed = confirmDialog(options);
  env.body.children[0].press("confirm");
  assert.equal(await confirmed, true);
  assert.equal(env.body.children.length, 0, "the dialog is removed");
});

test("Escape and a click on the backdrop cancel, and focus returns to the opener", async () => {
  const env = createDocument();
  const { confirmDialog } = await load(env.document);
  const escaped = confirmDialog(options);
  env.body.children[0].escape();
  assert.equal(await escaped, false);
  assert.equal(env.opener.focused, 1, "focus returns after Escape");
  const outside = confirmDialog(options);
  const dialog = env.body.children[0];
  dialog.click({ name: "inside the box" });
  assert.equal(dialog.open, true, "a click inside does not close it");
  dialog.click(dialog);
  assert.equal(await outside, false);
  assert.equal(env.opener.focused, 2, "focus returns after a backdrop click");
});

test("a custom cancel label and a primary tone are supported", async () => {
  const env = createDocument();
  const { confirmDialog } = await load(env.document);
  const answer = confirmDialog({
    title: "Leave without saving your recovery phrase?",
    message: "Discarding it may prevent account recovery.",
    confirmLabel: "Discard phrase",
    confirmIcon: "remove",
    cancelLabel: "Keep phrase visible",
  });
  const dialog = env.body.children[0];
  assert.doesNotMatch(dialog.className, /danger/);
  assert.match(
    dialog.innerHTML,
    /class="button" type="submit" value="confirm"/,
  );
  assert.match(dialog.innerHTML, /Keep phrase visible/);
  dialog.press("cancel");
  assert.equal(await answer, false);
});

test("a second question replaces the first, which counts as cancelled", async () => {
  const env = createDocument();
  const { confirmDialog } = await load(env.document);
  const first = confirmDialog(options);
  const second = confirmDialog({ ...options, title: "Another question?" });
  assert.equal(await first, false);
  assert.equal(env.body.children.length, 1);
  env.body.children[0].press("confirm");
  assert.equal(await second, true);
});

test("text in a dialog is escaped", async () => {
  const env = createDocument();
  const { confirmDialog } = await load(env.document);
  const answer = confirmDialog({
    ...options,
    title: 'Revoke <img src=x onerror="alert(1)">?',
    message: "<b>bold</b>",
  });
  const dialog = env.body.children[0];
  assert.doesNotMatch(dialog.innerHTML, /<img|<b>/);
  assert.match(
    dialog.innerHTML,
    /&lt;img src=x onerror=&quot;alert\(1\)&quot;&gt;/,
  );
  dialog.press("cancel");
  await answer;
});

test("no screen uses the browser's confirm, alert or prompt", () => {
  assert.doesNotMatch(allSource, /\b(window\.)?(confirm|alert|prompt)\(/);
  for (const [file, pattern] of [
    ["views/review-detail.js", /confirmDialog\(\{[\s\S]*?"Close review"/],
    ["views/members.js", /confirmDialog\(\{[\s\S]*?"Revoke access"/],
    [
      "components/recovery-phrase.js",
      /confirmDialog\(\{[\s\S]*?"Discard phrase"/,
    ],
  ])
    assert.match(sourceOf(file), pattern, file);
});

test("closing a review asks first and does nothing when the visitor cancels", async () => {
  for (const answer of [false, true]) {
    const calls = [];
    const notices = [];
    const dialogs = [];
    let handler;
    const button = fakeButton("Close review");
    const detail = await loadModule("views/review-detail.js", {
      real: ["permissions.js", "format.js"],
      globals: {
        ...markup,
        api: { closeReview: async (args) => calls.push(args) },
        state: { review: { revision: 3 } },
        document: {
          querySelector: (selector) =>
            selector === "#close"
              ? { addEventListener: (_name, callback) => (handler = callback) }
              : selector === "#review-status"
                ? { replaceChildren() {} }
                : null,
        },
        confirmDialog: async (options) => {
          dialogs.push(options);
          return answer;
        },
        toast: (message, type) => notices.push({ message, type }),
        load() {},
        reportError() {},
        say: String,
      },
    });
    detail.bindClose("review-1");
    await handler({ currentTarget: button });
    assert.equal(dialogs.length, 1);
    assert.equal(dialogs[0].confirmLabel, "Close review");
    assert.equal(dialogs[0].tone, "danger");
    assert.match(dialogs[0].message, /cannot be reopened/);
    assert.equal(calls.length, answer ? 1 : 0);
    if (answer) {
      assert.deepEqual(JSON.parse(JSON.stringify(calls[0])), {
        reviewId: "review-1",
        expectedRevision: 3,
      });
      assert.deepEqual(notices, [
        { message: "Review closed.", type: "success" },
      ]);
    } else {
      assert.equal(
        button.disabled,
        false,
        "a cancelled close leaves the button alone",
      );
      assert.deepEqual(notices, []);
    }
  }
});
