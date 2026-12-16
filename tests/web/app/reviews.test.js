// SPDX-License-Identifier: AGPL-3.0-only
import test from "node:test";
import assert from "node:assert/strict";
import vm from "node:vm";
import * as app from "../../../web/js/app/index.js";
import {
  b64,
  deferred,
  service,
  switchAccount,
} from "../helpers/app-service.js";

for (const [operation, replaceOnly] of [
  "createReview",
  "updateReview",
  "publishReview",
].flatMap((operation) => [
  [operation, false],
  [operation, true],
])) {
  test(`${operation} rejects stale content encryption/signing before mutation or cache write (${replaceOnly ? "owner replacement" : "logout"})`, async () => {
    const entered = deferred(),
      resume = deferred();
    let mutations = 0,
      caches = 0;
    const pause = async () => {
      entered.resolve();
      return resume.promise;
    };
    const context = await service({
      request: async () => ({ org_id: "YQ", encrypted_content: {} }),
      C: {
        generateRecipientKey: async () => ({ privateKey: new Uint8Array(32) }),
        sealVaultObject: async () => ({}),
        validateReviewContent: (content) => content,
        openDraftContent: async () => ({
          title: "A private title",
          questions: [],
        }),
        sealReviewContent: pause,
        recipientPublicKey: async () => new Uint8Array(32),
        signDescriptor: pause,
      },
    });
    context.configureLifecycle();
    context.setReviewKeys(async () => ({
      contentKey: new Uint8Array(32),
      privateKey: new Uint8Array(32),
    }));
    context.setSigned(async () => {
      mutations++;
      return {};
    });
    context.countCache = () => caches++;
    vm.runInContext(`cacheState=async()=>countCache();`, context);
    const work = context.lifecycle[operation]({
      orgId: "YQ",
      reviewId: b64(16),
      title: "A private title",
      expectedRevision: 1,
      questions: [],
    });
    await entered.promise;
    if (replaceOnly)
      context.setState({ accountId: "Yg", masterKey: new Uint8Array(32) });
    else await switchAccount(context);
    resume.resolve(new Uint8Array(64));
    await assert.rejects(work, { code: "SESSION_CHANGED" });
    assert.equal(mutations, 0);
    assert.equal(caches, 0);
  });
}

test("getReview rejects decrypted A content after delayed completion lookup and account switch", async () => {
  const entered = deferred(),
    resume = deferred();
  const context = await service({
    request: async () => ({ review_id: b64(16), state: "published" }),
    allEncrypted: async () => {
      entered.resolve();
      return resume.promise;
    },
    C: {
      openDescriptorContent: async () => ({
        title: "Private A",
        questions: [],
      }),
    },
  });
  context.configureLifecycle();
  vm.runInContext(
    `publicDescriptor=async()=>({descriptor:{}});
    memberContentKey=async()=>new Uint8Array(32);`,
    context,
  );
  const work = context.service.getReview({ reviewId: b64(16) });
  await entered.promise;
  await switchAccount(context);
  resume.resolve([]);
  await assert.rejects(work, { code: "SESSION_CHANGED" });
});

test("review pagination transmits an encoded cursor", async () => {
  let requested;
  globalThis.fetch = async (path) => {
    requested = path;
    return {
      ok: true,
      status: 200,
      json: async () => ({ items: [], next: null }),
    };
  };
  assert.deepEqual(
    await app.listReviews({ orgId: "organization", after: "cursor/+?" }),
    { items: [], next: null },
  );
  assert.equal(
    requested,
    "/api/member/orgs/organization/reviews?after=cursor%2F%2B%3F",
  );
});

test("creator lists share only one invocation-local authoritative vault read", async () => {
  for (const states of [
    ["draft", "draft"],
    ["published", "published"],
    ["draft", "published"],
  ]) {
    const items = states.map((state, i) => ({
      id: Buffer.alloc(16, i + 1).toString("base64url"),
      org_id: Buffer.alloc(16, 9).toString("base64url"),
      state,
      is_creator: true,
    }));
    let reads = 0;
    let mode = "valid";
    const pending = [];
    const context = await service({
      request: async (path) => {
        if (path === "/api/member/vault") {
          reads++;
          if (mode === "rejected") throw Error("vault unavailable");
          if (mode === "concurrent") {
            const wait = deferred();
            pending.push(wait);
            await wait.promise;
          }
          return {
            objects:
              mode === "missing"
                ? []
                : items.map(({ id }) => ({ id, revision: "1" })),
          };
        }
        if (path.startsWith("/api/public/"))
          return { descriptor: "e30", descriptor_signature: "YQ" };
        return { items, next: "next-page" };
      },
      C: {
        verifyDescriptor: async () => ({}),
        openVaultObject: async ({ object }) =>
          new TextEncoder().encode(
            JSON.stringify({
              v: 1,
              kind: "review-keys",
              review_id: object.id,
              content_key:
                mode === "invalid"
                  ? "YQ"
                  : Buffer.alloc(32, 2).toString("base64url"),
              recipient_private_key: Buffer.alloc(32, 3).toString("base64url"),
            }),
          ),
        openDraftContent: async () => ({ title: "Opened", questions: [] }),
        openDescriptorContent: async () => ({ title: "Opened", questions: [] }),
      },
    });
    for (const nextMode of [
      "valid",
      "missing",
      "invalid",
      "rejected",
      "valid",
    ]) {
      mode = nextMode;
      const before = reads;
      const result = await context.service.listReviews({ orgId: "org" });
      assert.equal(reads - before, 1);
      assert.equal(result.next, "next-page");
      for (const item of result.items) {
        if (mode === "valid") assert.equal(item.title, "Opened");
        else assert.equal(item.contentState, "locked");
      }
    }
    mode = "concurrent";
    const before = reads;
    const first = context.service.listReviews({ orgId: "org" });
    const second = context.service.listReviews({ orgId: "org" });
    // Let both independent list requests reach their pending vault request.
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(reads - before, 2);
    for (const wait of pending) wait.resolve();
    await Promise.all([first, second]);
    mode = "valid";
    const standaloneBefore = reads;
    await context.service.reviewKeys(items[0].id);
    await context.service.reviewKeys(items[0].id);
    assert.equal(reads - standaloneBefore, 2);
  }
});

test("empty review lists never read the vault", async () => {
  const context = await service({
    request: async (path) => {
      assert.equal(path, "/api/member/orgs/org/reviews");
      return { items: [] };
    },
  });
  const result = await context.service.listReviews({ orgId: "org" });
  assert.equal(result.items.length, 0);
});

test("noncreator review list stays locked without vault reads or private metadata", async () => {
  const review = {
    id: "review",
    org_id: "org",
    is_creator: false,
    encrypted_content: { v: 1, nonce: "nonce", ciphertext: "opaque" },
    state: "published",
    issuer_public_key: "public",
    issuer_key_id: "issuer",
  };
  let requests = 0;
  const context = await service({
    request: async (path) => {
      requests++;
      assert.equal(path, "/api/member/orgs/org/reviews");
      return { items: [review] };
    },
  });
  const result = await context.service.listReviews({ orgId: "org" }),
    item = result.items[0];
  assert.equal(requests, 2);
  assert.equal(item.contentState, "locked");
  assert.equal(item.content, undefined);
  assert.equal(item.questions.length, 0);
  for (const key of [
    "title",
    "description",
    "creator_account_id",
    "reviewer_account_id",
    "reviewer_membership_id",
    "descriptor",
    "descriptor_signature",
    "revision",
    "max_responses",
    "opens_at",
    "closes_at",
    "issued_count",
    "accepted_count",
    "maxResponses",
    "opensAt",
    "closesAt",
  ])
    assert.equal(Object.hasOwn(item, key), false, key);
});

test("completion ignores issuance and invalid local receipts", async () => {
  const records = [
    { reviewId: "review", pendingId: "pending", authorization: {} },
    { reviewId: "review", receipt: {}, submission: {}, encrypted: {} },
  ];
  const context = await service({
    allEncrypted: async () => records,
    C: {
      openVaultObject: async ({ object }) =>
        new TextEncoder().encode(JSON.stringify(object)),
      verifyDescriptor: async () => {
        throw Error("invalid signature");
      },
    },
  });
  assert.equal(await context.service.completedHere("review"), false);
});
