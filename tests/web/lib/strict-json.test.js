// SPDX-License-Identifier: AGPL-3.0-only
import test from "node:test";
import assert from "node:assert/strict";
import { strictJSON } from "../../../web/js/lib/strict-json.js";

test("strict vault JSON preserves values and rejects duplicate decoded keys", () => {
  assert.deepEqual(strictJSON('{"a":[1,true,null,{"b":"value"}]}'), {
    a: [1, true, null, { b: "value" }],
  });
  assert.deepEqual(strictJSON('[{"a":1},{"a":2}]'), [{ a: 1 }, { a: 2 }]);
  for (const text of [
    '{"a":1,"a":2}',
    '{"a":1,"\\u0061":2}',
    '{"nested":{"a":1,"a":2}}',
    '{"a":1,}',
    "[1,]",
    "true false",
    '"unterminated',
    undefined,
    " ".repeat(65537),
    JSON.stringify("é".repeat(32768)),
    "[".repeat(34) + "0" + "]".repeat(34),
  ]) {
    assert.throws(() => strictJSON(text), { code: "INVALID_JSON" });
  }
  assert.equal(strictJSON(" ".repeat(65532) + "null"), null);
});
