// SPDX-License-Identifier: AGPL-3.0-only
import * as api from "../../app/index.js";
import { frame } from "../components/frame.js";
import { bind, formError } from "../components/forms.js";
import {
  bindRecoveryPhraseTools,
  recoveryPhrasePanel,
} from "../components/recovery-phrase.js";
import { toast } from "../components/toast.js";
import { authHref, go, load } from "../navigation.js";
import { state } from "../state.js";

function authTitle(mode) {
  return mode === "register"
    ? "Create your account"
    : mode === "recover"
      ? "Recover your account"
      : "Welcome back";
}
function authForm(mode) {
  return mode === "recover"
    ? `<form id="auth" class="form-card auth-inner-form"><div class="field"><label for="email">Email address</label><input id="email" name="email" type="email" maxlength="254" required autocomplete="email"></div><div class="field"><label for="words">12-word recovery phrase</label><textarea id="words" name="words" required autocomplete="off" placeholder="Enter all 12 words in order"></textarea></div><div class="field"><label for="password">New password</label><input id="password" name="newPassword" type="password" minlength="12" required autocomplete="new-password"><p class="help">At least 12 characters.</p></div>${formError()}<button class="button" type="submit" data-busy="Recovering…">Recover account</button></form>`
    : `<form id="auth" class="form-card auth-inner-form"><div class="field"><label for="email">Email address</label><input id="email" name="email" type="email" maxlength="254" required autocomplete="email" placeholder="you@organization.org"></div><div class="field"><label for="password">Password</label><input id="password" name="password" type="password" minlength="12" required autocomplete="${mode === "register" ? "new-password" : "current-password"}">${mode === "register" ? '<p class="help">At least 12 characters.</p>' : ""}</div>${formError()}<button class="button" type="submit" data-busy="${mode === "register" ? "Creating account…" : "Signing in…"}">${mode === "register" ? "Create account" : "Sign in"}</button></form>`;
}
function authGuidance(mode, intent) {
  return intent === "respond"
    ? "<p>Sign in to continue to this response form.</p>"
    : intent === "invite"
      ? "<p>Sign in to accept your invitation.</p>"
      : mode === "register"
        ? "<p>Next, you will save a 12-word recovery phrase. You need it if you forget your password.</p>"
        : mode === "recover"
          ? "<p>Use your 12-word phrase to set a new password. You will then get a new phrase to save.</p>"
          : "<p>Sign in to your account.</p>";
}
function authAlternatives(mode) {
  return mode === "register"
    ? `<p class="help">Already have an account? <a href="${authHref("login")}">Sign in</a></p>`
    : mode === "recover"
      ? `<p class="help">Remember your password? <a href="${authHref("login")}">Sign in</a></p>`
      : `<p class="help">New to Anonce? <a href="${authHref("register")}">Create an account</a></p><p class="help">Forgot your password? <a href="${authHref("recover")}">Recover your account</a></p>`;
}
function phraseCard(words) {
  return `<p class="eyebrow">Save this once</p><h1>Your recovery phrase</h1><p>Write these 12 words down somewhere private. You cannot view them again, and you need them if you forget your password.</p><div class="alert"><strong>Keep it secret.</strong> Anyone with this phrase may recover your account. Downloaded copies are sensitive credentials.</div>${recoveryPhrasePanel(words)}<label class="check"><input id="saved" type="checkbox"> I saved my 12-word phrase somewhere safe.</label><button id="continue" class="button" disabled>Continue to Anonce</button>`;
}
function bindPhraseCard(words) {
  bindRecoveryPhraseTools(words);
  document.querySelector("#saved").onchange = (e) =>
    (document.querySelector("#continue").disabled = !e.target.checked);
  document.querySelector("#continue").onclick = () => {
    state.phrase = null;
    const destination = state.session ? state.returnRoute || "/" : "/login";
    state.returnRoute = null;
    go(destination);
    load();
  };
}
function bindAuthForm(mode) {
  bind("#auth", async (fd) => {
    if (mode === "register") {
      let result = await api.register({
        email: fd.get("email").trim(),
        password: fd.get("password"),
      });
      state.phrase = result.recoveryWords;
      state.session = result.session;
      renderAuth("register");
    } else if (mode === "recover") {
      const result = await api.recover({
        email: fd.get("email").trim(),
        words: fd.get("words"),
        newPassword: fd.get("newPassword"),
      });
      state.phrase = result.recoveryWords;
      state.session = result.session;
      if (result.reauthenticationRequired)
        toast(
          "Account recovery is complete. Save your new phrase, then sign in with your new password.",
          "success",
        );
      renderAuth("recover");
    } else {
      state.session = await api.login({
        email: fd.get("email").trim(),
        password: fd.get("password"),
      });
      const destination = state.returnRoute || "/";
      state.returnRoute = null;
      go(destination);
    }
  });
}
// With a recovery phrase pending, every mode shows the phrase instead of the
// form, so this also serves a signed-in visitor who just replaced their phrase.
export function renderAuth(mode, intent = "") {
  const words = state.phrase;
  const title = authTitle(mode);
  frame(
    `<div class="auth-wrap"><section class="card auth-card">${words ? phraseCard(words) : `<h1>${title}</h1>${authGuidance(mode, intent)}${authForm(mode)}<div class="divider"></div><div class="auth-links">${authAlternatives(mode)}</div>`}</section></div>`,
    words ? "Save your recovery phrase" : mode === "login" ? "Sign in" : title,
  );
  if (words) {
    bindPhraseCard(words);
    return;
  }
  bindAuthForm(mode);
}
