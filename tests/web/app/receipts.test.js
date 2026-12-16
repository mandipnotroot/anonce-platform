// SPDX-License-Identifier: AGPL-3.0-only
import test from "node:test";
import assert from "node:assert/strict";
import {
  b64,
  deferred,
  pendingFixture,
  service,
  switchAccount,
} from "../helpers/app-service.js";

for (const method of ["submitResponse", "lookupReceipt"]) {
  for (const fails of [false, true]) {
    test(`${method} rejects stale anonymous ${fails ? "error" : "receipt"} without saving to B`, async () => {
      const entered = deferred(),
        resume = deferred();
      let writes = 0;
      const context = await service({
        loadSealed: async () => ({ ...pendingFixture(), submission: {} }),
        saveSealed: async () => writes++,
        request: async (path, options) => {
          if (!path.startsWith("/api/anon/")) return {};
          assert.equal(options.anonymous, true);
          entered.resolve();
          return resume.promise;
        },
        C: { verifyDescriptor: async () => ({}) },
      });
      const work = context.service[method]({ pendingId: b64(16) });
      await entered.promise;
      await switchAccount(context);
      if (fails)
        resume.reject(
          Object.assign(Error("offline"), { code: "NETWORK_ERROR" }),
        );
      else resume.resolve({});
      await assert.rejects(work, { code: "SESSION_CHANGED" });
      assert.equal(writes, 0);
    });
  }
}

const portableReceipt = {
  v: 2,
  deployment_id: "YQ",
  receipt_id: "Yg",
  review_id: "Yw",
  descriptor_hash: "ZA",
  issuer_key_id: "ZQ",
  response_hash: "Zg",
  accepted_at: "1735689600",
  receipt_key_id: "Zw",
  signature: "aA",
};
const portableTrust = {
  v: 1,
  deployment_id: "YQ",
  receipt_key_id: "Zw",
  receipt_keys: [{ receipt_key_id: "Zw", receipt_public_key: "aQ" }],
};
test("cached and lookup receipts reverify descriptor, envelope and every expected context", async () => {
  for (const method of ["submitResponse", "lookupReceipt"])
    for (const cached of [false, true]) {
      let checks = 0,
        descriptors = 0;
      const pending = {
        pendingId: "Yg",
        reviewId: "Yw",
        descriptor: "e30",
        descriptorSignature: "YQ",
        revision: 1,
        encrypted: { enc: "YQ", ciphertext: "Yg" },
        submission: {
          review_id: "Yw",
          issuer_key_id: "ZQ",
          enc: "YQ",
          ciphertext: "Yg",
        },
        authorization: { serial: "secret" },
        ...(cached ? { receipt: portableReceipt } : {}),
      };
      const context = await service({
        loadSealed: async () => pending,
        request: async () => portableReceipt,
        C: {
          verifyDescriptor: async ({ expectedReviewId }) => {
            descriptors++;
            assert.equal(
              Buffer.from(expectedReviewId).toString("base64url"),
              "Yw",
            );
            return {
              deployment_id: "YQ",
              review_id: "Yw",
              issuer_key_id: "ZQ",
            };
          },
          hashBytes: async (value) => {
            assert.equal(Buffer.from(value).toString(), "{}");
            return new Uint8Array(32).fill(1);
          },
          responseHash: async (options) => {
            assert.equal(
              Buffer.from(options.ciphertext).toString("base64url"),
              "Yg",
            );
            return new Uint8Array(32).fill(2);
          },
          getReceiptTrust: () => portableTrust,
          verifyReceipt: async (options) => {
            checks++;
            for (const field of [
              "expectedDeploymentId",
              "expectedReviewId",
              "expectedDescriptorHash",
              "expectedIssuerKeyId",
              "expectedResponseHash",
            ])
              assert.ok(options[field] instanceof Uint8Array);
            throw Error("receipt mismatch");
          },
        },
      });
      await assert.rejects(
        context.service[method]({ pendingId: "Yg" }),
        /receipt mismatch/,
      );
      assert.equal(checks, 1);
      assert.ok(descriptors >= 1);
      pending.submission.ciphertext = "tampered";
      await assert.rejects(
        context.service[method]({ pendingId: "Yg" }),
        (e) => e.code === "INVALID_RECEIPT",
      );
    }
});
test("reviewer rejects receipt and identifier mismatches before decrypting", async () => {
  for (const badSignature of [false, true]) {
    let decrypts = 0;
    const context = await service({
      C: {
        openDescriptorContent: async () => ({ questions: [] }),
        verifyDescriptor: async () => ({
          deployment_id: "YQ",
          review_id: "Yw",
          issuer_key_id: "ZQ",
        }),
        hashBytes: async () => new Uint8Array(32),
        responseHash: async () => new Uint8Array(32),
        getReceiptTrust: () => portableTrust,
        verifyReceipt: async () => {
          if (badSignature) throw Error("signature");
          return { ...portableReceipt, receipt_id: "different" };
        },
        openVaultObject: async () =>
          new TextEncoder().encode(
            JSON.stringify({
              kind: "recipient",
              reviewId: "Yw",
              privateKey: "YQ",
            }),
          ),
        decryptResponse: async () => {
          decrypts++;
        },
      },
      request: async (path) =>
        path.startsWith("/api/public/")
          ? { descriptor: "e30", descriptor_signature: "YQ" }
          : path === "/api/member/vault"
            ? { objects: [{}] }
            : {
                items: [
                  {
                    id: "Yg",
                    accepted_at: "1735689600",
                    enc: "YQ",
                    ciphertext: "Yg",
                    receipt: portableReceipt,
                  },
                ],
              },
    });
    context.setReviewKeys(async () => ({
      privateKey: new Uint8Array(32),
      contentKey: new Uint8Array(32),
    }));
    const result = await context.service.listResponses({ reviewId: "Yw" });
    assert.equal(decrypts, 0);
    assert.equal(result.items[0].acceptedAt, null);
    assert.equal(result.items[0].status, "invalid");
    assert.equal(result.items[0].answers.length, 0);
  }
});
