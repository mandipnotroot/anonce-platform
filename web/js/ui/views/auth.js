// SPDX-License-Identifier: AGPL-3.0-only
import * as api from "../../app/index.js";
import { frame } from "../components/frame.js";
import { callout } from "../components/cards.js";
import { bind, formError, passwordField } from "../components/forms.js";
import { actionButton, submitButton } from "../components/icons.js";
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
function emailField(placeholder = "") {
  return `<div class="field"><label for="email">Email address</label><input id="email" name="email" type="email" maxlength="254" required autocomplete="email"${placeholder ? ` placeholder="${placeholder}"` : ""}></div>`;
}
// Opt-in, off by default: keeps decryption keys on this device until sign-out.
const REMEMBER_FIELD =
  '<div class="field remember-field"><label class="check remember-check" for="remember"><input id="remember" name="remember" type="checkbox" aria-describedby="remember-help"><span>Keep this browser unlocked (not for shared devices)</span></label><p class="help" id="remember-help">Stores your keys encrypted in this browser for up to 12 hours or until you sign out.</p></div>';
function authForm(mode) {
  if (mode === "recover")
    return `<form id="auth" class="form">${emailField()}<div class="field"><label for="words">12-word recovery phrase</label><textarea id="words" name="words" required autocomplete="off" placeholder="Enter all 12 words in order"></textarea></div>${passwordField({ id: "password", name: "newPassword", label: "New password", autocomplete: "new-password", minlength: 12, help: "At least 12 characters." })}${formError()}${submitButton("recovery", "Recover account", "Recovering…", "button-block")}</form>`;
  const registering = mode === "register";
  return `<form id="auth" class="form">${emailField("you@organization.org")}${passwordField({ id: "password", name: "password", label: "Password", autocomplete: registering ? "new-password" : "current-password", minlength: 12, help: registering ? "At least 12 characters." : "" })}${registering ? "" : REMEMBER_FIELD}${formError()}${
    registering
      ? submitButton(
          "addPerson",
          "Create account",
          "Creating account…",
          "button-block",
        )
      : submitButton("signIn", "Sign in", "Signing in…", "button-block")
  }</form>`;
}
function authGuidance(mode, intent) {
  return intent === "respond"
    ? '<p class="subtitle">Sign in to continue to this response form.</p>'
    : intent === "invite"
      ? '<p class="subtitle">Sign in to accept your invitation.</p>'
      : mode === "register"
        ? '<p class="subtitle">Next, you will save a 12-word recovery phrase. You need it if you forget your password.</p>'
        : mode === "recover"
          ? '<p class="subtitle">Use your 12-word phrase to set a new password. You will then get a new phrase to save.</p>'
          : '<p class="subtitle">Sign in to your account.</p>';
}
function authAlternatives(mode) {
  return mode === "register"
    ? `<p class="help">Already have an account? <a href="${authHref("login")}">Sign in</a></p>`
    : mode === "recover"
      ? `<p class="help">Remember your password? <a href="${authHref("login")}">Sign in</a></p>`
      : `<p class="help">New to Anonce? <a href="${authHref("register")}">Create an account</a></p><p class="help">Forgot your password? <a href="${authHref("recover")}">Recover your account</a></p>`;
}
function phraseCard(words) {
  return `<div><p class="eyebrow">Save this once</p><h1>Your recovery phrase</h1></div><p>Write these 12 words down somewhere private. You cannot view them again, and you need them if you forget your password.</p>${callout("warning", "<strong>Keep it secret.</strong> Anyone with this phrase may recover your account. Downloaded copies are sensitive credentials.")}${recoveryPhrasePanel(words)}<label class="check"><input id="saved" type="checkbox"> I saved my 12-word phrase somewhere safe.</label>${actionButton("continue", "Continue to Anonce", 'id="continue" disabled', "button-block")}`;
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
        remember: fd.get("remember") === "on",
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
    `<section class="card card-stack">${words ? phraseCard(words) : `<div><h1>${title}</h1>${authGuidance(mode, intent)}</div>${authForm(mode)}<div class="divider"></div><div class="auth-links">${authAlternatives(mode)}</div>`}</section>`,
    words ? "Save your recovery phrase" : mode === "login" ? "Sign in" : title,
    "narrow",
  );
  if (words) {
    bindPhraseCard(words);
    return;
  }
  bindAuthForm(mode);
}
