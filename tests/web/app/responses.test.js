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
        items: [{ id: "receipt", receipt: {}, enc: "YQ", ciphertext: "YQ" }],
      }),
      C: {
        openDescriptorContent: async () => ({ questions: [] }),
        decryptResponse: async () => {
          entered.resolve();
          return resume.promise;
        },
      },
    });
    vm.runInContext(
      `publicDescriptor=async()=>({});
      reviewKeys=async()=>({contentKey:new Uint8Array(32),privateKey:new Uint8Array(32)});
      verifyEnvelopeReceipt=async()=>({receipt_id:'receipt'});`,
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
      responseHash: async () => new Uint8Array(32),
      getReceiptTrust: () => ({}),
      verifyReceipt: async ({ receipt }) => receipt,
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
      return {
        items: [1, 2, 3].map((n) => ({
          id: String(n),
          accepted_at: "untrusted",
          receipt: { receipt_id: String(n), accepted_at: "today" },
          enc: "YQ",
          ciphertext: Buffer.from([n]).toString("base64url"),
        })),
        next: null,
      };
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
      acceptedAt: "today",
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
