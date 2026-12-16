// SPDX-License-Identifier: AGPL-3.0-only
import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { saveSealed as persistSealed } from "../../../web/js/lib/storage.js";
import {
  b64,
  deferred,
  pendingFixture,
  service,
  switchAccount,
} from "../helpers/app-service.js";

test("logout during local sealing prevents the pending record write", async () => {
  const entered = deferred(),
    resume = deferred();
  let writes = 0;
  const context = await service({
    request: async () => ({}),
    C: {
      sealVaultObject: async () => {
        entered.resolve();
        return resume.promise;
      },
    },
    saveSealed: async ({ sealVaultObject, beforePersist, ...options }) => {
      await sealVaultObject(options);
      beforePersist();
      writes++;
    },
  });
  const work = context.service.seal(b64(16), {});
  await entered.promise;
  await switchAccount(context);
  resume.resolve({});
  await assert.rejects(work, { code: "SESSION_CHANGED" });
  assert.equal(writes, 0);
});

test("storage saveSealed validity guard rejects delayed encryption before opening IndexedDB", async () => {
  const resume = deferred();
  let valid = true;
  const work = persistSealed({
    accountId: new Uint8Array(16),
    masterKey: new Uint8Array(32),
    objectId: new Uint8Array(16),
    revision: "1",
    value: {},
    sealVaultObject: () => resume.promise,
    beforePersist: () => {
      if (!valid)
        throw Object.assign(Error("stale"), { code: "SESSION_CHANGED" });
    },
  });
  valid = false;
  resume.resolve({ ciphertext: "opaque", nonce: "nonce" });
  await assert.rejects(work, { code: "SESSION_CHANGED" });
});

test("issuance padding has fixed byte length, whitespace roundtrip, and fits request limits", async () => {
  const sealed = [];
  const context = await service({
    C: {
      sealVaultObject: async (options) => {
        sealed.push(options);
        return {
          ciphertext: Buffer.alloc(options.plaintext.length + 16).toString(
            "base64url",
          ),
        };
      },
    },
  });
  for (const length of [16, 1024, 262144, 524288]) {
    const pending = {
      ...pendingFixture(),
      descriptor: b64(786432),
      encrypted: { enc: b64(32), ciphertext: b64(Math.max(16, length)) },
    };
    const object = await context.service.sealIssuancePending(pending);
    const options = sealed.at(-1);
    assert.equal(options.plaintext.length, 1048576);
    assert.equal(options.revision, "1");
    assert.deepEqual(JSON.parse(new TextDecoder().decode(options.plaintext)), {
      v: 1,
      kind: "issuance-pending",
      pendingId: pending.pendingId,
      reviewId: pending.reviewId,
      requestId: pending.requestId,
      descriptorHash: createHash("sha256")
        .update(Buffer.from(pending.descriptor, "base64url"))
        .digest("base64url"),
      title: pending.title,
      authorization: pending.authorization,
      encrypted: pending.encrypted,
      revision: 1,
    });
    assert.equal(options.plaintext.at(-1), 32);
    assert.ok(Buffer.byteLength(object.ciphertext) < 1536 * 1024);
    const payload = JSON.stringify({
      pending_state: { expected_revision: "0", object },
    });
    assert.ok(Buffer.byteLength(payload) <= 1536 * 1024);
    assert.ok(
      Buffer.byteLength(
        JSON.stringify({
          payload: Buffer.from(payload).toString("base64url"),
          proof: {},
        }),
      ) <=
        2304 * 1024,
    );
  }
  await assert.rejects(
    context.service.sealIssuancePending({
      ...pendingFixture(),
      encrypted: { enc: b64(32), ciphertext: b64(524289) },
    }),
    (e) => e.code === "INVALID_RESPONSE" && !e.message.includes("xxxxx"),
  );
  assert.equal(sealed.length, 4);
});

test("a maximum-size padded response with a maximum-length title fits the issuance pending object", async () => {
  const fixtures = await import("../helpers/crypto-fixtures.js");
  const { c, descriptor, descriptorBytes } = fixtures;
  const max = c.DEFAULT_LIMITS.max_response_bytes;
  // Fill the response to the limit: 16-byte tag plus JSON overhead is measured
  // from a one-character answer.
  const probe = await c.encryptResponse({
    descriptorBytes,
    descriptor,
    answers: { q1: "a" },
  });
  assert.equal(probe.ciphertext.length, 4096);
  const encrypted = await c.encryptResponse({
    descriptorBytes,
    descriptor,
    answers: { q1: "a".repeat(max - 16 - 134 - 1) },
  });
  assert.equal(encrypted.ciphertext.length, max);
  let plaintext;
  const context = await service({
    C: {
      sealVaultObject: async (options) => {
        plaintext = options.plaintext;
        return { ciphertext: "opaque" };
      },
    },
  });
  const title = "é".repeat(150);
  assert.equal(Buffer.byteLength(title), 300);
  await context.service.sealIssuancePending({
    ...pendingFixture(),
    descriptor: b64(786432),
    title,
    encrypted: {
      enc: Buffer.from(encrypted.enc).toString("base64url"),
      ciphertext: Buffer.from(encrypted.ciphertext).toString("base64url"),
    },
  });
  // The JSON is shorter than the fixed padded size, so padding is never cut.
  assert.equal(plaintext.length, 1048576);
  const json = new TextDecoder().decode(plaintext).trimEnd();
  assert.ok(Buffer.byteLength(json) < 1048576);
  assert.equal(JSON.parse(json).title, title);
});

test("compact recovery accepts historical ciphertext above reduced admission limits", async () => {
  const pending = pendingFixture();
  pending.encrypted.ciphertext = b64(524288);
  let compact;
  const object = {
    v: 1,
    id: pending.pendingId,
    revision: "1",
    nonce: b64(12),
    ciphertext: "YQ",
  };
  const context = await service({
    C: {
      getLimits: () => ({
        max_response_bytes: 1024,
        pending_padding_bytes: 1048576,
      }),
      sealVaultObject: async ({ plaintext }) => {
        compact = JSON.parse(new TextDecoder().decode(plaintext));
        return object;
      },
      openVaultObject: async () =>
        new TextEncoder().encode(JSON.stringify(compact)),
      verifyDescriptor: async () => ({ issuer_key_id: "issuer" }),
    },
    loadSealed: async () => undefined,
    request: async (path) =>
      path === "/api/member/vault"
        ? { objects: [object] }
        : { descriptor: pending.descriptor, descriptor_signature: "" },
  });
  await context.service.sealIssuancePending(pending);
  const restored = await context.service.local(pending.pendingId);
  assert.equal(restored.encrypted.ciphertext, pending.encrypted.ciphertext);
  context.setSigned(async () => {
    throw Error("current admission rejected");
  });
  await assert.rejects(
    context.service.finishPending(restored),
    /current admission rejected/,
  );
});

test("compact pending titles enforce UTF-8 bytes and reject unpaired surrogates", async () => {
  const context = await service({
    C: { sealVaultObject: async () => ({}) },
  });
  for (const title of ["é".repeat(151), "\ud800"]) {
    await assert.rejects(
      context.service.sealIssuancePending({ ...pendingFixture(), title }),
      { code: "INVALID_RESPONSE" },
    );
  }
  await context.service.sealIssuancePending({
    ...pendingFixture(),
    title: "é".repeat(150),
  });
});

test("compact remote recovery fails closed and remains retryable", async () => {
  for (const failure of ["hash", "shape", "id", "fetch"]) {
    const pending = pendingFixture();
    let compact,
      broken = true,
      saves = 0;
    const object = {
      v: 1,
      id: pending.pendingId,
      revision: "1",
      nonce: b64(12),
      ciphertext: "YQ",
    };
    const context = await service({
      C: {
        sealVaultObject: async ({ plaintext }) => {
          compact = JSON.parse(new TextDecoder().decode(plaintext));
          return object;
        },
        openVaultObject: async () => {
          const value = structuredClone(compact);
          if (broken && failure === "hash") value.descriptorHash = b64(32);
          if (broken && failure === "shape") value.submission = {};
          if (broken && failure === "id")
            value.pendingId = Buffer.alloc(16, 1).toString("base64url");
          return new TextEncoder().encode(JSON.stringify(value));
        },
        verifyDescriptor: async () => ({ issuer_key_id: "issuer" }),
      },
      loadSealed: async () => undefined,
      saveSealed: async () => {
        saves++;
      },
      request: async (path, options) => {
        if (path === "/api/member/vault") return { objects: [object] };
        assert.equal(options.anonymous, true);
        if (broken && failure === "fetch") throw Error("unavailable");
        return { descriptor: pending.descriptor, descriptor_signature: "" };
      },
    });
    await context.service.sealIssuancePending(pending);
    await assert.rejects(context.service.local(pending.pendingId));
    assert.equal(saves, 0);
    broken = false;
    const restored = await context.service.local(pending.pendingId);
    assert.equal(restored.descriptor, pending.descriptor);
    assert.equal(saves, 1);
  }
});

test("issuance retries and reload preserve the exact sealed payload", async () => {
  let seals = 0,
    saved;
  const payloads = [];
  const context = await service({
    C: {
      verifyDescriptor: async () => ({
        org_id: "org",
        issuer_key_id: "issuer",
      }),
      sealVaultObject: async () => ({
        id: "Yg",
        ciphertext: "sealed-" + ++seals,
      }),
    },
    request: async () => ({}),
    saveSealed: async ({ value }) => {
      saved = JSON.parse(JSON.stringify(value));
    },
  });
  context.setSigned(async (_path, _action, payload) => {
    payloads.push(JSON.stringify(payload));
    throw Error("retry");
  });
  const pending = pendingFixture();
  await assert.rejects(context.service.finishPending(pending), /retry/);
  await assert.rejects(context.service.finishPending(pending), /retry/);
  await assert.rejects(context.service.finishPending(saved), /retry/);
  assert.equal(seals, 1);
  assert.equal(new Set(payloads).size, 1);
});

test("remote recovery restores exact issuance bytes after JSONB key reordering", async () => {
  const descriptor = { org_id: "org", issuer_key_id: "issuer" };
  const pending = pendingFixture();
  const object = {
    v: 1,
    id: pending.pendingId,
    revision: "1",
    nonce: "bm9uY2U",
    ciphertext: "Y2lwaGVydGV4dA",
  };
  // PostgreSQL JSONB may return a different key order from the sealing provider.
  const remoteObject = {
    id: object.id,
    v: object.v,
    nonce: object.nonce,
    ciphertext: object.ciphertext,
    revision: object.revision,
  };
  const payloads = [];
  let seals = 0,
    compact;
  const context = await service({
    C: {
      verifyDescriptor: async () => descriptor,
      sealVaultObject: async ({ plaintext }) => {
        compact = JSON.parse(new TextDecoder().decode(plaintext));
        seals++;
        return object;
      },
      openVaultObject: async ({ object: received }) => {
        assert.equal(received, remoteObject);
        return new TextEncoder().encode(JSON.stringify(compact));
      },
    },
    loadSealed: async () => undefined,
    request: async (path) =>
      path === "/api/member/vault"
        ? { objects: [remoteObject] }
        : { descriptor: pending.descriptor, descriptor_signature: "" },
  });
  context.setSigned(async (_path, _action, payload) => {
    payloads.push(JSON.stringify(payload));
    throw Error("retry");
  });
  // The remote object contains the issuance-time pending plaintext, before issuancePayload exists.
  const original = JSON.parse(JSON.stringify(pending));
  await assert.rejects(context.service.finishPending(original), /retry/);
  const recovered = await context.service.local(pending.pendingId);
  await assert.rejects(context.service.finishPending(recovered), /retry/);
  assert.equal(seals, 1, "remote recovery must not re-encrypt");
  assert.equal(payloads.length, 2);
  assert.equal(payloads[1], payloads[0]);
  assert.deepEqual(
    JSON.parse(JSON.stringify(recovered.issuancePayload.pending_state.object)),
    object,
  );
});
