// SPDX-License-Identifier: AGPL-3.0-only
import * as api from "../../app/index.js";
import { frame, head } from "../components/frame.js";
import { bind, formError } from "../components/forms.js";
import { lockControl, renderButtonIcons } from "../components/icons.js";
import {
  bindRecoveryPhraseTools,
  protectRecoveryPhrase,
  recoveryPhrasePanel,
} from "../components/recovery-phrase.js";
import { toast } from "../components/toast.js";
import { say } from "../format.js";
import { go, isCurrentLoadState, load, routeHash } from "../navigation.js";
import { state } from "../state.js";
import { renderAuth } from "./auth.js";

function accountMarkup() {
  return `${head("Account & recovery", state.session.email ? `Signed in as ${state.session.email}` : "")}<section class="card form-card"><h2 class="section-title">Change password</h2><form id="password" class="form-spaced"><div class="field"><label>Current password</label><input type="password" name="currentPassword" required autocomplete="current-password"></div><div class="field"><label>New password</label><input type="password" name="newPassword" minlength="12" required autocomplete="new-password"><p class="help">At least 12 characters.</p></div>${formError()}<button class="button" type="submit" data-busy="Updating…">Update password</button></form></section><section class="card form-card"><h2 class="section-title">Recovery phrase</h2><p class="subtitle">Replacing it disables your old phrase.</p><form id="rotate" class="form-spaced"><div class="field"><label>Confirm with current password</label><input type="password" name="currentPassword" required autocomplete="current-password"></div>${formError()}<button class="button secondary" type="submit" data-busy="Replacing…">Replace recovery phrase</button></form><div id="new-phrase"></div></section><section class="card form-card account-row"><div><h2 class="section-title">Sign out</h2><p class="subtitle">You will need your password to sign in again.</p></div><button id="logout" class="button secondary">Sign out</button></section>`;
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
  area.innerHTML = `<div class="alert"><strong>Save your new phrase now.</strong> The old phrase is replaced. Copies and downloaded files are sensitive recovery credentials.</div>${recoveryPhrasePanel(words, "rotated-recovery")}<label class="check"><input id="rotated-saved" type="checkbox"> I saved my new 12-word phrase somewhere safe.</label>`;
  renderButtonIcons(area);
  bindRecoveryPhraseTools(words, "rotated-recovery");
  document.querySelector("#rotated-saved").onchange = (e) => {
    if (e.target.checked && e.target.isConnected && state.phrase) {
      state.phrase = null;
      document.querySelector("#new-phrase").innerHTML =
        '<div class="notice">Recovery phrase hidden. Keep your saved copy private.</div>';
      if (!signedIn) {
        toast("Sign in with your current password to continue.", "success");
        go("/login");
      }
    }
  };
}
export async function rotatePhrase(fd) {
  if (state.phrase && !protectRecoveryPhrase()) return;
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
  if (!protectRecoveryPhrase()) return;
  const unlock = lockControl(event.currentTarget, "Signing out…");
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
  frame(accountMarkup(), "Account");
  bind("#password", changePassword);
  bind("#rotate", rotatePhrase);
  document.querySelector("#logout").onclick = signOut;
}
