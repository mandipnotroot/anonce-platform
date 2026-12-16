// SPDX-License-Identifier: AGPL-3.0-only
import test from "node:test";
import assert from "node:assert/strict";
import * as app from "../../../web/js/app/index.js";
import { service } from "../helpers/app-service.js";

test("required service entry points are exported", () => {
  for (const name of [
    "register",
    "login",
    "recover",
    "getSession",
    "logout",
    "changePassword",
    "rotateRecovery",
    "publishReview",
    "prepareResponse",
    "submitResponse",
    "lookupReceipt",
    "listResponses",
    "exportResponses",
  ])
    assert.equal(typeof app[name], "function", name);
});
