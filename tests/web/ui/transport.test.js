// SPDX-License-Identifier: AGPL-3.0-only
import test from "node:test";
import assert from "node:assert/strict";
import { allSource, sourceOf } from "./helpers.mjs";

test("sign-in offers an unchecked, opt-in keep-unlocked checkbox and passes it on", () => {
  const auth = sourceOf("views/auth.js");
  assert.match(auth, /id="remember" name="remember" type="checkbox"/);
  assert.doesNotMatch(auth, /id="remember"[^>]*checked/);
  assert.match(auth, /<label class="check remember-check" for="remember">/);
  assert.match(auth, /\(not for shared devices\)/);
  assert.match(auth, /remember: fd\.get\("remember"\) === "on"/);
  // Registration and recovery do not show it.
  assert.match(auth, /registering \? "" : REMEMBER_FIELD/);
});

test("route identifiers must be canonical 16-byte base64url before use", async () => {
  const { isRouteId } = await import("../../../web/js/ui/navigation.js").catch(
    () => ({}),
  );
  const source = sourceOf("navigation.js");
  assert.match(source, /\[A-Za-z0-9_-\]\{21\}\[AQgw\]/);
  assert.match(sourceOf("router.js"), /isRouteId\(route\[1\]\)/);
  void isRouteId;
});

test("invite links are never copied implicitly", () => {
  const organizations = sourceOf("views/organizations.js");
  assert.doesNotMatch(organizations, /navigator\.clipboard/);
  assert.match(organizations, /copyText\(link, "Invite link", field\)/);
});

test("the trust-change screen blocks and requires an explicit action", () => {
  const trust = sourceOf("views/trust.js");
  assert.match(trust, /Trust this new server identity/);
  assert.match(trust, /acceptTrustAnchor\(change\?\.served\)/);
  assert.match(sourceOf("router.js"), /renderTrustChanged\(\);\s*return false/);
});

test("response submission prepares answers before sending", () => {
  const respond = sourceOf("views/respond.js");
  assert.match(
    respond,
    /api\.prepareResponse\(\{[\s\S]*?reviewId: id,[\s\S]*?answers,/,
  );
  assert.match(respond, /api\.submitResponse\(\{ pendingId: p\.pendingId \}\)/);
  assert.match(respond, /result\.status === "closed"/);
  assert.match(respond, /result\.status === "pending"/);
  assert.match(respond, /showReceipt\(box, result\.receipt\)/);
  assert.doesNotMatch(allSource, /\.style\./);
});

test("pending response checks retry through the standard submission flow", () => {
  const overview = sourceOf("views/overview.js");
  assert.match(overview, /item\.status === "closed"/);
  assert.match(overview, /api\.lookupReceipt\(\{ pendingId \}\)/);
  assert.match(overview, /api\.submitResponse\(\{ pendingId \}\)/);
  assert.match(overview, /Still processing\. Check again shortly\./);
  assert.match(
    sourceOf("views/respond.js"),
    /api\.lookupReceipt\(\{ pendingId \}\)/,
  );
  assert.match(
    sourceOf("views/respond.js"),
    /api\.submitResponse\(\{ pendingId \}\)/,
  );
  assert.doesNotMatch(sourceOf("router.js"), /processDueSubmissions/);
});

test("a reached response limit is final and clearly reported", () => {
  const respond = sourceOf("views/respond.js");
  assert.match(respond, /You’ve reached the response limit for this review\./);
  assert.match(respond, /result\.status === "limit_reached"/);
  assert.match(respond, /x\.status === "limit_reached"/);
});

test("fingerprints use visible labels, not named or focusable code elements", () => {
  for (const file of ["views/trust.js", "views/account.js"]) {
    const source = sourceOf(file);
    assert.doesNotMatch(source, /<code[^>]*(tabindex|aria-label)/);
  }
});

test("the checkbox label matches the documented wording", () => {
  const auth = sourceOf("views/auth.js");
  assert.match(auth, /Keep this browser unlocked \(not for shared devices\)/);
});

test("a changed-again error re-renders the trust screen with the new fingerprint", () => {
  const trust = sourceOf("views/trust.js");
  assert.match(trust, /TRUST_ANCHOR_CHANGED"[\s\S]*renderTrustChanged\(\)/);
});
