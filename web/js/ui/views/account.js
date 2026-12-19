// SPDX-License-Identifier: AGPL-3.0-only
import * as api from "../../app/index.js";
import { frame, head } from "../components/frame.js";
import { callout } from "../components/cards.js";
import { bind, formError, passwordField } from "../components/forms.js";
import {
  actionButton,
  lockControl,
  submitButton,
} from "../components/icons.js";
import {
  bindRecoveryPhraseTools,
  protectRecoveryPhrase,
  recoveryPhrasePanel,
} from "../components/recovery-phrase.js";
import { toast } from "../components/toast.js";
import {
  groupFingerprint,
  trustFingerprint,
  trustPinState,
} from "../../app/session.js";
import { esc, say } from "../format.js";
import { go, isCurrentLoadState, load, routeHash } from "../navigation.js";
import { state } from "../state.js";
import { renderAuth } from "./auth.js";

function sectionTitle(text) {
  return `<h2 class="section-title">${text}</h2>`;
}
// The pinned server identity, for comparing with one published elsewhere.
function identityMarkup() {
  const fingerprint = trustFingerprint();
  if (!fingerprint) return "";
  const note =
    trustPinState() === "unavailable"
      ? "This browser cannot save the server’s identity, so it cannot warn you if the identity changes. Compare the fingerprint with one your organization published."
      : "This browser remembers this fingerprint of the server’s identity and warns you if it changes. It cannot protect the first visit.";
  return `<section class="card card-stack"><div>${sectionTitle("Server identity")}<p class="subtitle" id="identity-note">${note}</p></div><p class="label" id="identity-label">Fingerprint</p><code class="fingerprint">${esc(groupFingerprint(fingerprint))}</code></section>`;
}
function accountMarkup() {
  return `${head("Account & recovery", state.session.email ? `Signed in as ${state.session.email}` : "")}<section class="card card-stack">${sectionTitle("Change password")}<form id="password" class="form">${passwordField({ id: "current-password", name: "currentPassword", label: "Current password", autocomplete: "current-password" })}${passwordField({ id: "new-password", name: "newPassword", label: "New password", autocomplete: "new-password", minlength: 12, help: "At least 12 characters." })}${formError()}<div class="form-actions">${submitButton("password", "Update password", "Updating…")}</div></form></section><section class="card card-stack"><div>${sectionTitle("Recovery phrase")}<p class="subtitle">Replacing it disables your old phrase.</p></div><form id="rotate" class="form">${passwordField({ id: "rotate-password", name: "currentPassword", label: "Confirm with current password", autocomplete: "current-password" })}${formError()}<div class="form-actions">${submitButton("recovery", "Replace recovery phrase", "Replacing…", "secondary")}</div></form><div id="new-phrase" hidden></div></section>${identityMarkup()}<section class="card account-row"><div>${sectionTitle("Sign out")}<p class="subtitle">You will need your password to sign in again.</p></div>${actionButton("signOut", "Sign out", 'id="logout"', "secondary")}</section>`;
}
export async function changePassword(fd, form) {
  // The request outlives the page: remember which render it belongs to.
  const requestId = state.loadGeneration,
    requestedHash = routeHash();
  const result = await api.changePassword({
    currentPassword: fd.get("currentPassword"),
    newPassword: fd.get("newPassword"),
  });
  const onPage =
    form.isConnected && isCurrentLoadState(requestId, requestedHash);
  if (result?.reauthenticationRequired) {
    toast("Password changed. Sign in again with your new password.", "success");
    state.session = null;
    // From the account page go to sign-in; from elsewhere re-check the
    // session so the visible page stops acting signed in.
    if (onPage) go("/login");
    else load();
    return;
  }
  if (onPage) {
    form.reset();
    document.querySelector("#password .form-error").textContent = "";
  }
  toast("Password updated.", "success");
}
function showRotatedPhrase(words, signedIn) {
  const area = document.querySelector("#new-phrase");
  area.className = "card-stack";
  area.hidden = false;
  area.innerHTML = `${callout("warning", "<strong>Save your new phrase now.</strong> The old phrase is replaced. Copies and downloaded files are sensitive recovery credentials.")}${recoveryPhrasePanel(words, "rotated-recovery")}<label class="check"><input id="rotated-saved" type="checkbox"> I saved my new 12-word phrase somewhere safe.</label>`;
  bindRecoveryPhraseTools(words, "rotated-recovery");
  document.querySelector("#rotated-saved").onchange = (e) => {
    if (e.target.checked && e.target.isConnected && state.phrase) {
      state.phrase = null;
      document.querySelector("#new-phrase").innerHTML = callout(
        "info",
        "Recovery phrase hidden. Keep your saved copy private.",
      );
      if (!signedIn) {
        toast("Sign in with your current password to continue.", "success");
        go("/login");
      }
    }
  };
}
export async function rotatePhrase(fd) {
  if (state.phrase && !(await protectRecoveryPhrase())) return;
  const r = await api.rotateRecovery({
    currentPassword: fd.get("currentPassword"),
  });
  state.session = r.session;
  state.phrase = r.recoveryWords;
  toast(
    r.reauthenticationRequired
      ? "Recovery phrase replaced. Save it now, then sign in again with your current password."
      : "Recovery phrase replaced. Save your new phrase.",
    "success",
  );
  if (document.querySelector("#new-phrase")) {
    showRotatedPhrase(state.phrase, Boolean(r.session));
    return;
  }
  // The visitor left the account page while the request ran. The old phrase
  // is already replaced, so show the new one on its own page and drop any
  // load still in flight that would paint over it.
  state.loadGeneration++;
  renderAuth("recover");
}
export async function signOut(event) {
  // The event's target is gone once the dialog has been answered.
  const control = event.currentTarget;
  if (!(await protectRecoveryPhrase())) return;
  const unlock = lockControl(control, "Signing out…");
  try {
    await api.logout();
    state.session = null;
    toast("Signed out.", "success");
    go("/login");
  } catch (error) {
    toast(say(error));
    unlock();
  }
}
export function renderAccount() {
  frame(accountMarkup(), "Account", "form");
  bind("#password", changePassword);
  bind("#rotate", rotatePhrase);
  document.querySelector("#logout").onclick = signOut;
}
