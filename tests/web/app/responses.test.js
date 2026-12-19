// SPDX-License-Identifier: AGPL-3.0-only
import test from "node:test";
import assert from "node:assert/strict";
import vm from "node:vm";
import * as app from "../../../web/js/app/index.js";
import {
  b64,
  deferred,
  pendingFixture,
  service,
  switchAccount,
} from "../helpers/app-service.js";

test("prepareResponse cannot persist A authorization under B after delayed encryption", async () => {
  const entered = deferred(),
    resume = deferred();
  let writes = 0;
  const context = await service({
    request: async () => ({}),
    saveSealed: async () => writes++,
    C: {
      openDescriptorContent: async () => ({
        title: "A private title",
        questions: [],
      }),
      encryptResponse: async () => {
        entered.resolve();
        return resume.promise;
      },
      prepareAuthorization: async () => ({}),
    },
  });
  vm.runInContext(
    `publicDescriptor=async()=>({descriptor:{},descriptorBytes:new Uint8Array()});
    memberContentKey=async()=>new Uint8Array(32);`,
    context,
  );
  const work = context.service.prepareResponse({
    reviewId: b64(16),
    answers: [],
  });
  await entered.promise;
  await switchAccount(context);
  resume.resolve({});
  await assert.rejects(work, { code: "SESSION_CHANGED" });
  assert.equal(writes, 0);
});

test("an oversized response is rejected before any authorization or pending record exists", async () => {
  let writes = 0,
    authorizations = 0;
  const posts = [];
  const context = await service({
    request: async (path, options) => {
      if (options?.method === "POST") posts.push(path);
      return {};
    },
    saveSealed: async () => writes++,
    C: {
      openDescriptorContent: async () => ({ title: "T", questions: [] }),
      encryptResponse: async () => {
        throw Object.assign(new Error("RESPONSE_TOO_LARGE"), {
          code: "RESPONSE_TOO_LARGE",
          size: 524300,
          limit: 524288,
        });
      },
      prepareAuthorization: async () => {
        authorizations++;
        return {};
      },
    },
  });
  vm.runInContext(
    `publicDescriptor=async()=>({descriptor:{},descriptorBytes:new Uint8Array()});
    memberContentKey=async()=>new Uint8Array(32);`,
    context,
  );
  await assert.rejects(
    context.service.prepareResponse({ reviewId: b64(16), answers: [] }),
    { code: "RESPONSE_TOO_LARGE", size: 524300, limit: 524288 },
  );
  assert.equal(authorizations, 0);
  assert.equal(writes, 0);
  assert.deepEqual(posts, []);
});

for (const phase of ["descriptor", "issuance"]) {
  test(`finishPending canceled during ${phase} cannot spend B quota or persist A authorization`, async () => {
    const entered = deferred(),
      resume = deferred();
    let writes = 0,
      issues = 0,
      finalizations = 0;
    const context = await service({
      request: async () => ({}),
      saveSealed: async () => writes++,
      C: {
        verifyDescriptor: async () => {
          if (phase === "descriptor") {
            entered.resolve();
            await resume.promise;
          }
          return {};
        },
        finalizeAuthorization: async () => {
          finalizations++;
          return {};
        },
      },
    });
    context.setSigned(async () => {
      issues++;
      entered.resolve();
      return resume.promise;
    });
    const pending = pendingFixture();
    pending.issuancePayload = {};
    const work = context.service.finishPending(pending);
    await entered.promise;
    await switchAccount(context);
    resume.resolve({});
    await assert.rejects(work, { code: "SESSION_CHANGED" });
    assert.equal(issues, phase === "issuance" ? 1 : 0);
    assert.equal(finalizations, 0);
    assert.equal(writes, 0);
  });
}

test("results and exports reject A plaintext after delayed response decryption", async () => {
  for (const exportResult of [false, true]) {
    const entered = deferred(),
      resume = deferred();
    const context = await service({
      request: async () => ({
        items: [
          {
            id: "receipt",
            receipt: {},
            enc: "YQ",
            ciphertext: "YQ",
            prepared_message: b64(64),
            signature: b64(384),
          },
        ],
      }),
      C: {
        verifyAuthorization: async () => {},
        responseHash: async () => new Uint8Array(32),
        openDescriptorContent: async () => ({ questions: [] }),
        decryptResponse: async () => {
          entered.resolve();
          return resume.promise;
        },
      },
    });
    vm.runInContext(
      `publicDescriptor=async()=>({descriptor:{deployment_id:'YQ',review_id:'YQ',issuer_key_id:'YQ'},descriptorBytes:new Uint8Array()});
      reviewKeys=async()=>({contentKey:new Uint8Array(32),privateKey:new Uint8Array(32)});
      verifyEnvelopeReceipt=async()=>({receipt_id:'receipt',accepted_at:'1735689600'});`,
      context,
    );
    const work = exportResult
      ? context.service.exportResponses({ reviewId: b64(16), format: "json" })
      : context.service.listResponses({ reviewId: b64(16) });
    await entered.promise;
    await switchAccount(context);
    resume.resolve({ answers: { secret: "A plaintext" } });
    await assert.rejects(work, { code: "SESSION_CHANGED" });
  }
});

async function responseService({
  networkFailure = false,
  keyFailure = false,
  descriptorFailure = false,
  acceptedAt = "1735732800",
  verified = [],
  sent = [],
  items: servedItems,
  authorizationFailure = false,
} = {}) {
  const context = await service({
    C: {
      verifyDescriptor: async () => {
        if (descriptorFailure) throw Error("descriptor");
        return { deployment_id: "YQ", review_id: "Yw", issuer_key_id: "Yg" };
      },
      openDescriptorContent: async ({ descriptor, contentKey }) => {
        assert.equal(descriptor.questions, undefined);
        assert.equal(contentKey.length, 32);
        return { questions: [{ id: "q", type: "text", choices: [] }] };
      },
      hashBytes: async () => new Uint8Array(32),
      responseHash: async ({ ciphertext }) =>
        new Uint8Array(32).fill(ciphertext[0]),
      verifyAuthorization: async () => {
        if (authorizationFailure) throw Error("authorization");
      },
      getReceiptTrust: () => ({}),
      verifyReceipt: async ({ receipt }) => {
        verified.push(structuredClone(receipt));
        if (acceptedAt === "forged") throw Error("signature");
        return receipt;
      },
      openVaultObject: async () => {
        if (keyFailure) throw Error("key");
        return new TextEncoder().encode(
          JSON.stringify({
            kind: "recipient",
            reviewId: "Yw",
            privateKey: "YQ",
          }),
        );
      },
      decryptResponse: async ({
        ciphertext,
        recipientPrivateKey,
        descriptor,
      }) => {
        assert.equal(recipientPrivateKey.length, 32);
        assert.equal(descriptor.questions, undefined);
        if (ciphertext[0] === 2) throw Error("raw secret provider error");
        if (ciphertext[0] === 3) return { answers: null };
        return { answers: { q: "good answer" } };
      },
    },
    request: async (path) => {
      if (path.startsWith("/api/public/"))
        return { descriptor: "e30", descriptor_signature: "" };
      if (path === "/api/member/vault") return { objects: [{}] };
      if (networkFailure) throw Error("network");
      const items =
        servedItems ??
        [1, 2, 3].map((n) => ({
          id: String(n),
          accepted_at: "untrusted",
          receipt: { receipt_id: String(n), accepted_at: acceptedAt },
          enc: "YQ",
          ciphertext: Buffer.from([n]).toString("base64url"),
          prepared_message: Buffer.alloc(64, n).toString("base64url"),
          signature: b64(384),
        }));
      sent.push(...items);
      return { items, next: null };
    },
  });
  context.setReviewKeys(async () => {
    if (keyFailure) throw Error("key");
    return { privateKey: new Uint8Array(32), contentKey: new Uint8Array(32) };
  });
  return context;
}

test("mixed responses retain readable answers and report unreadable records in JSON and CSV", async () => {
  const context = await responseService();
  const result = JSON.parse(
    JSON.stringify(await context.service.listResponses({ reviewId: "Yw" })),
  );
  assert.equal(result.items[0].status, "valid");
  assert.equal(result.items[0].answers[0].value, "good answer");
  for (const item of result.items.slice(1))
    assert.deepEqual(item, {
      id: item.id,
      acceptedAt: "1735689600",
      status: "invalid",
      error: "RESPONSE_UNREADABLE",
      answers: [],
    });
  for (const format of ["json", "csv"]) {
    const exported = await context.service.exportResponses({
      reviewId: "Yw",
      format,
    });
    const content = await exported.blob.text();
    assert.ok(content.includes("good answer"));
    assert.equal((content.match(/RESPONSE_UNREADABLE/g) || []).length, 2);
    assert.ok(!content.includes("raw secret"));
    if (format === "json") assert.equal(JSON.parse(content).length, 3);
    else {
      assert.ok(
        content.startsWith(
          "response_id,accepted_at,status,error,question_id,value",
        ),
      );
      assert.equal(content.split("\r\n").length, 4);
    }
  }
});

test("response listing does not hide network, key, or descriptor failures", async () => {
  for (const [option, message] of [
    ["networkFailure", "network"],
    ["keyFailure", "key"],
    ["descriptorFailure", "descriptor"],
  ]) {
    const context = await responseService({ [option]: true });
    await assert.rejects(
      context.service.listResponses({ reviewId: "Yw" }),
      new RegExp(message),
    );
  }
});
test("invalid export format fails before accessing secrets", async () => {
  await assert.rejects(
    app.exportResponses({ reviewId: "x", format: "html" }),
    (e) => e.code === "INVALID_FORMAT",
  );
});

test("exact-second receipts verify unchanged and only the UTC day is listed and exported", async () => {
  const verified = [],
    sent = [];
  const context = await responseService({ verified, sent });
  const result = await context.service.listResponses({ reviewId: "Yw" });
  // Verification and the stored receipt keep the exact seconds.
  assert.equal(verified.length, 3);
  for (const receipt of verified)
    assert.equal(receipt.accepted_at, "1735732800");
  for (const item of sent) assert.equal(item.receipt.accepted_at, "1735732800");
  for (const item of result.items) assert.equal(item.acceptedAt, "1735689600");
  const exported = async (format) =>
    (
      await context.service.exportResponses({ reviewId: "Yw", format })
    ).blob.text();
  const json = JSON.parse(await exported("json"));
  assert.deepEqual(
    json.map((item) => item.acceptedAt),
    ["1735689600", "1735689600", "1735689600"],
  );
  const csv = await exported("csv");
  assert.ok(csv.includes('"1","1735689600","valid"'));
  assert.ok(!csv.includes("1735732800"));
  assert.ok(!JSON.stringify(json).includes("1735732800"));
});

test("day rounding is exact across the full uint64 range and day-aligned values are unchanged", async () => {
  const cases = [
    ["0", "0"],
    ["86399", "0"],
    ["86400", "86400"],
    ["1735689600", "1735689600"],
    ["1735775999", "1735689600"],
    // Beyond 2^53: every digit must survive.
    ["9007199254740993", "9007199254713600"],
    ["18446744073709551615", "18446744073709526400"],
  ];
  for (const [seconds, day] of cases) {
    const context = await responseService({ acceptedAt: seconds });
    const { items } = await context.service.listResponses({ reviewId: "Yw" });
    assert.equal(items[0].acceptedAt, day, seconds);
    assert.equal(BigInt(day) % 86400n, 0n);
  }
});

const served = (n, extra = {}) => ({
  id: String(n),
  receipt: {
    receipt_id: String(n),
    accepted_at: "1735689600",
    descriptor_hash: b64(32),
  },
  enc: "YQ",
  ciphertext: Buffer.from([n]).toString("base64url"),
  prepared_message: Buffer.alloc(64, n).toString("base64url"),
  signature: b64(384),
  ...extra,
});

test("duplicate serials and duplicate response hashes are flagged and counted once", async () => {
  const items = [
    served(1),
    // Same authorization serial, different ciphertext.
    served(2, { prepared_message: Buffer.alloc(64, 1).toString("base64url") }),
    // Same ciphertext (response hash), different authorization.
    served(1, { id: "3", receipt: { ...served(1).receipt, receipt_id: "3" } }),
    served(4),
  ];
  const context = await responseService({ items });
  const result = await context.service.listResponses({ reviewId: "Yw" });
  assert.equal(
    Array.from(result.items, (i) => i.status).join(),
    "valid,duplicate,duplicate,valid",
  );
  assert.equal(result.items[1].error, "RESPONSE_DUPLICATE");
  assert.equal(result.items[1].answers.length, 0);
});

test("duplicates are detected across pages and exports use their own counter", async () => {
  const context = await responseService({ items: [served(1)] });
  const first = await context.service.listResponses({ reviewId: "Yw" });
  const second = await context.service.listResponses({
    reviewId: "Yw",
    after: "next",
  });
  assert.equal(first.items[0].status, "valid");
  assert.equal(second.items[0].status, "duplicate");
  const again = await context.service.listResponses({ reviewId: "Yw" });
  assert.equal(again.items[0].status, "valid");
  const exported = JSON.parse(
    await (
      await context.service.exportResponses({ reviewId: "Yw", format: "json" })
    ).blob.text(),
  );
  assert.equal(exported[0].status, "valid");
});

test("responses without a valid issuer authorization are unreadable", async () => {
  for (const options of [
    { authorizationFailure: true, items: [served(1)] },
    {
      items: [served(1, { prepared_message: undefined, signature: undefined })],
    },
  ]) {
    const context = await responseService(options);
    const { items } = await context.service.listResponses({ reviewId: "Yw" });
    assert.equal(items[0].status, "invalid");
    assert.equal(items[0].error, "RESPONSE_UNREADABLE");
  }
});

test("receipts for another descriptor are labelled as superseded", async () => {
  const other = Buffer.alloc(32, 7).toString("base64url");
  const context = await responseService({
    items: [
      served(1, { receipt: { ...served(1).receipt, descriptor_hash: other } }),
    ],
  });
  const { items } = await context.service.listResponses({ reviewId: "Yw" });
  assert.equal(items[0].status, "superseded");
  assert.equal(items[0].error, "RESPONSE_SUPERSEDED");
});
