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

const accountSource = sourceOf("views/account.js");

function recoveryHarness({ clipboard } = {}) {
  const phraseWords = ["alpha", "bravo", "charlie"];
  const nodes = new Map();
  const clicks = [];
  const removed = [];
  const revoked = [];
  const notices = [];
  const timers = new Map();
  let nextTimer = 0;
  let blob;
  let nextURL = "blob:recovery-test";
  class FakeBlob {
    constructor(parts, options) {
      this.parts = parts;
      this.type = options.type;
      blob = this;
    }
  }
  const body = {
    appendChild(node) {
      node.isConnected = true;
    },
  };
  const document = {
    body,
    querySelector(selector) {
      return nodes.get(selector);
    },
    createElement(tag) {
      assert.equal(tag, "a");
      return {
        isConnected: false,
        click() {
          clicks.push({ href: this.href, download: this.download });
        },
        remove() {
          this.isConnected = false;
          removed.push(true);
        },
      };
    },
  };
  for (const id of ["#test-copy", "#test-download", "#test-feedback"]) {
    nodes.set(id, { isConnected: true, textContent: "" });
  }
  const globals = {
    state: { phrase: phraseWords },
    toast(message, type) {
      notices.push({ message, type });
    },
    esc: String,
    document,
    navigator: clipboard === undefined ? {} : { clipboard },
    Blob: FakeBlob,
    URL: {
      createObjectURL(value) {
        assert.equal(value, blob);
        return nextURL;
      },
      revokeObjectURL(url) {
        revoked.push(url);
      },
    },
    setTimeout(callback, delay) {
      const id = ++nextTimer;
      timers.set(id, { callback, delay });
      return id;
    },
    clearTimeout(id) {
      timers.delete(id);
    },
    Date,
  };
  return loadModule("components/recovery-phrase.js", {
    real: ["dom.js"],
    globals,
  }).then((recovery) => {
    recovery.bindRecoveryPhraseTools(globals.state.phrase, "test");
    return {
      nodes,
      clicks,
      removed,
      revoked,
      notices,
      get blob() {
        return blob;
      },
      timers,
    };
  });
}

test("copy writes exact recovery phrase and confirms success", async () => {
  let copied;
  const h = await recoveryHarness({
    clipboard: {
      async writeText(value) {
        copied = value;
      },
    },
  });
  await h.nodes.get("#test-copy").onclick();
  assert.equal(copied, "alpha bravo charlie");
  assert.deepEqual(h.notices, [
    { message: "Recovery phrase copied.", type: "success" },
  ]);
});

test("clipboard rejection and missing clipboard show safe failure feedback", async () => {
  const rejected = await recoveryHarness({
    clipboard: {
      async writeText() {
        throw new Error("denied");
      },
    },
  });
  await rejected.nodes.get("#test-copy").onclick();
  assert.match(rejected.notices[0].message, /Could not copy recovery phrase/);
  const missing = await recoveryHarness();
  await missing.nodes.get("#test-copy").onclick();
  assert.match(missing.notices[0].message, /Could not copy recovery phrase/);
});

test("recovery download cleans its anchor and delays URL revocation", async () => {
  const h = await recoveryHarness();
  h.nodes.get("#test-download").onclick();
  assert.equal(h.blob.parts[0], "alpha bravo charlie\n");
  assert.equal(h.blob.type, "text/plain;charset=utf-8");
  assert.deepEqual(h.clicks, [
    { href: "blob:recovery-test", download: "anonce-recovery-phrase.txt" },
  ]);
  assert.equal(h.removed.length, 1);
  assert.deepEqual(h.revoked, []);
  assert.equal([...h.timers.values()][0].delay, 60_000);
  [...h.timers.values()][0].callback();
  assert.deepEqual(h.revoked, ["blob:recovery-test"]);
});

test("registration and account rotation share recovery controls", () => {
  assert.match(sourceOf("views/auth.js"), /recoveryPhrasePanel\(words\)/);
  assert.match(
    accountSource,
    /recoveryPhrasePanel\(words, "rotated-recovery"\)/,
  );
  assert.match(
    accountSource,
    /bindRecoveryPhraseTools\(words, "rotated-recovery"\)/,
  );
  assert.match(
    sourceOf("views/auth.js"),
    /const result = await api\.recover\([\s\S]*?state\.phrase = result\.recoveryWords;[\s\S]*?state\.session = result\.session;[\s\S]*?renderAuth\("recover"\)/,
  );
  assert.match(
    sourceOf("views/review-results.js"),
    /This response could not be decrypted or validated\./,
  );
});

test("rotation checks unsaved phrase before issuing credential mutation", () => {
  const rotation = accountSource.slice(
    accountSource.indexOf("export async function rotatePhrase"),
    accountSource.indexOf("export async function signOut"),
  );
  assert.match(
    rotation,
    /if \(state\.phrase && !\(await protectRecoveryPhrase\(\)\)\) return;[\s\S]*?api\.rotateRecovery/,
  );
  assert.match(
    rotation,
    /state\.session = r\.session;[\s\S]*?state\.phrase = r\.recoveryWords/,
  );
  assert.match(rotation, /current password/);
});

async function rotateHarness({ phrasePanel, signedIn = true }) {
  const words = ["one", "two", "three"];
  const shown = [];
  const notices = [];
  const authRenders = [];
  const state = { session: { id: "old" }, phrase: null, loadGeneration: 4 };
  const area = phrasePanel ? { innerHTML: "" } : null;
  const checkbox = {};
  const account = await loadModule("views/account.js", {
    globals: {
      ...markup,
      state,
      api: {
        rotateRecovery: async () => ({
          session: signedIn ? { id: "new" } : null,
          recoveryWords: words,
          reauthenticationRequired: !signedIn,
        }),
      },
      protectRecoveryPhrase: () => true,
      recoveryPhrasePanel: (value, prefix) => `panel:${prefix}`,
      bindRecoveryPhraseTools: (value, prefix) => shown.push([value, prefix]),
      renderAuth: (mode) => authRenders.push(mode),
      toast: (message, type) => notices.push({ message, type }),
      go() {},
      document: {
        querySelector: (selector) =>
          selector === "#new-phrase"
            ? area
            : selector === "#rotated-saved"
              ? checkbox
              : null,
      },
    },
  });
  return { account, state, area, words, shown, notices, authRenders };
}

test("the replaced recovery phrase is shown on the account page when it is still open", async () => {
  const h = await rotateHarness({ phrasePanel: true });
  await h.account.rotatePhrase({ get: () => "pw" });
  assert.match(h.area.innerHTML, /Save your new phrase now/);
  assert.match(h.area.innerHTML, /panel:rotated-recovery/);
  assert.deepEqual(h.shown, [[h.words, "rotated-recovery"]]);
  assert.deepEqual(h.authRenders, []);
  assert.equal(h.state.phrase, h.words);
});

test("a replaced recovery phrase is still shown after leaving the account page", async () => {
  // Navigating away makes #new-phrase disappear while the request runs. The
  // old phrase is already replaced, so the new one must still be displayed.
  const h = await rotateHarness({ phrasePanel: false });
  await h.account.rotatePhrase({ get: () => "pw" });
  assert.deepEqual(h.authRenders, ["recover"]);
  assert.equal(h.state.phrase, h.words, "the phrase waits to be saved");
  assert.equal(h.state.loadGeneration, 5, "in-flight loads no longer render");
  assert.equal(h.notices[0].type, "success");
  assert.match(h.notices[0].message, /Recovery phrase replaced/);
  const reauth = await rotateHarness({ phrasePanel: false, signedIn: false });
  await reauth.account.rotatePhrase({ get: () => "pw" });
  assert.deepEqual(reauth.authRenders, ["recover"]);
  assert.equal(reauth.state.session, null, "the ended session is not kept");
});

async function passwordHarness({ reauth, connected, current }) {
  const notices = [];
  const navigations = [];
  const state = { session: { id: "acct" }, loadGeneration: 7 };
  const errorLine = { textContent: "stale error" };
  let resets = 0;
  const form = {
    get isConnected() {
      return connected;
    },
    reset: () => resets++,
  };
  const account = await loadModule("views/account.js", {
    globals: {
      state,
      api: {
        changePassword: async () => ({ reauthenticationRequired: reauth }),
      },
      routeHash: () => "/account",
      isCurrentLoadState: () => current,
      go: (route) => navigations.push(["go", route]),
      load: () => navigations.push(["load"]),
      toast: (message, type) => notices.push({ message, type }),
      document: {
        querySelector: (selector) =>
          selector === "#password .form-error" ? errorLine : null,
      },
    },
  });
  const fd = { get: () => "value" };
  return {
    run: () => account.changePassword(fd, form),
    state,
    notices,
    navigations,
    errorLine,
    get resets() {
      return resets;
    },
  };
}

test("password change reports success on the page and signs out to the login page when required", async () => {
  const plain = await passwordHarness({
    reauth: false,
    connected: true,
    current: true,
  });
  await plain.run();
  assert.equal(plain.resets, 1);
  assert.equal(plain.errorLine.textContent, "");
  assert.deepEqual(plain.notices, [
    { message: "Password updated.", type: "success" },
  ]);
  const ended = await passwordHarness({
    reauth: true,
    connected: true,
    current: true,
  });
  await ended.run();
  assert.equal(ended.state.session, null);
  assert.deepEqual(ended.navigations, [["go", "/login"]]);
  assert.match(ended.notices[0].message, /Sign in again/);
});

test("a password change that completes after navigation still succeeds without acting on the new page", async () => {
  const away = await passwordHarness({
    reauth: false,
    connected: false,
    current: false,
  });
  await away.run();
  assert.deepEqual(away.notices, [
    { message: "Password updated.", type: "success" },
  ]);
  assert.equal(away.resets, 0);
  assert.deepEqual(away.navigations, []);
  // The session truly ended: the app must not keep acting signed in, but it
  // also must not jump to the login page from an unrelated page.
  const ended = await passwordHarness({
    reauth: true,
    connected: false,
    current: false,
  });
  await ended.run();
  assert.equal(ended.state.session, null);
  assert.deepEqual(ended.navigations, [["load"]]);
});

test("logout reports success or failure and restores button after failure", async () => {
  const button = fakeButton("Sign out");
  const notices = [];
  const navigations = [];
  let logoutFails = false;
  let phraseGuardAllows = true;
  let logoutCalls = 0;
  const state = { session: { account_id: "acct" } };
  const account = await loadModule("views/account.js", {
    real: ["components/icons.js"],
    globals: {
      root: {},
      esc: String,
      state,
      api: {
        async logout() {
          logoutCalls++;
          if (logoutFails) throw new Error("Logout failed.");
        },
      },
      protectRecoveryPhrase: () => phraseGuardAllows,
      go: (route) => navigations.push(route),
      toast: (message, type = "error") => notices.push({ message, type }),
      say: (error) => error.message,
    },
  });
  const logout = () => account.signOut({ currentTarget: button });
  phraseGuardAllows = false;
  await logout();
  assert.equal(logoutCalls, 0);
  assert.equal(button.disabled, false);
  phraseGuardAllows = true;
  logoutFails = true;
  const pending = logout();
  // The control locks as soon as the phrase guard has answered.
  await Promise.resolve();
  assert.equal(button.disabled, true);
  assert.equal(button.textContent, "Signing out…");
  await pending;
  assert.equal(button.disabled, false);
  assert.equal(button.textContent, "Sign out");
  assert.deepEqual(notices[0], { message: "Logout failed.", type: "error" });
  assert.equal(state.session.account_id, "acct");
  assert.deepEqual(navigations, []);
  assert.equal(logoutCalls, 1);
  logoutFails = false;
  await logout();
  assert.equal(button.disabled, true);
  assert.equal(state.session, null);
  assert.deepEqual(navigations, ["/login"]);
  assert.deepEqual(notices[1], { message: "Signed out.", type: "success" });
});

test("successful mutations report success without duplicating password inline feedback", () => {
  const messages = {
    "Organization created.": "views/organizations.js",
    "Member approved.": "views/members.js",
    "Membership revoked.": "views/members.js",
    "Password updated.": "views/account.js",
    "Review created.": "views/review-editor.js",
    "Review published.": "views/review-detail.js",
    "Review closed.": "views/review-detail.js",
    "Review draft saved.": "views/review-editor.js",
    "Recovery phrase download started.": "components/recovery-phrase.js",
  };
  for (const [message, file] of Object.entries(messages)) {
    assert.ok(
      sourceOf(file).includes(`toast("${message}", "success")`),
      `missing success feedback: ${message}`,
    );
  }
  assert.match(
    accountSource,
    /toast\(\s*r\.reauthenticationRequired\s*\?\s*"Recovery phrase replaced\.[^"]*"\s*:\s*"Recovery phrase replaced\. Save your new phrase\.",\s*"success",?\s*\)/,
  );
  assert.match(
    sourceOf("views/review-detail.js"),
    /catch \(e\) \{\s*reportError\(statusArea\(\), say\(e\)\);\s*unlock\(\);/,
  );
  assert.match(
    sourceOf("views/account.js"),
    /catch \(error\) \{\s*toast\(say\(error\)\);\s*unlock\(\);/,
  );
  assert.match(
    accountSource,
    /document\.querySelector\("#password \.form-error"\)\.textContent = ""/,
  );
  assert.doesNotMatch(
    allSource,
    /#password \.form-error"\)\.textContent\s*=\s*"Password updated/,
  );
});

test("security copy stays concise and keeps network-correlation limit", () => {
  const respond = sourceOf("views/respond.js");
  assert.match(
    respond,
    /<details class="disclosure"><summary>[^`]*?<span>Who can see what\?<\/span>/,
  );
  assert.match(
    respond,
    /Your response is sent without account credentials after your account is given permission to respond/,
  );
  assert.match(
    respond,
    /Review creator:<\/strong> sees your answers and the day they were accepted, not your name or email\. While the review is open they can read answers and see new ones arrive/,
  );
  assert.match(
    respond,
    /Server operator:<\/strong> can see that your account requested permission to respond, but not your answers, as long as the app they serve has not been altered\. They may also see network addresses and timing, which can help link your activity to a response/,
  );
  assert.match(
    respond,
    /Keep in mind:<\/strong> your writing style, personal details or being in a very small group can still identify you/,
  );
  assert.match(respond, /cannot prevent network or timing correlation/);
  // Open-review, limit and the tip stay visible outside the closed details.
  assert.match(
    respond,
    /callout\("info", "<p>You can respond only while the review is open and within its response limit\.<\/p><p>Do not include details that could identify you\.<\/p>"\)\}\$\{VISIBILITY_HELP\}/,
  );
  assert.doesNotMatch(
    respond,
    /completely anonymous|fully anonymous|totally anonymous|guaranteed anonym|100% anonymous|cannot be identified/i,
  );
  assert.match(
    sourceOf("views/auth.js"),
    /Anyone with this phrase may recover your account/,
  );
  assert.match(accountSource, /Replacing it disables your old phrase/);
});

test("user descriptions, intent context, and recovery replacement warning remain available", () => {
  assert.match(
    sourceOf("views/respond.js"),
    /r\.description \? `<p class="subtitle">\$\{esc\(r\.description\)\}<\/p>`/,
  );
  assert.match(
    sourceOf("views/auth.js"),
    /Sign in to continue to this response form/,
  );
  assert.match(sourceOf("views/auth.js"), /Sign in to accept your invitation/);
  assert.match(
    sourceOf("views/overview.js"),
    /Create an organization, then invite people who can review responses/,
  );
  assert.match(accountSource, /Replacing it disables your old phrase/);
  assert.match(allSource, /At least 12 characters\./);
});
