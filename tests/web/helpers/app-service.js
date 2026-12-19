// SPDX-License-Identifier: AGPL-3.0-only
import vm from "node:vm";
import { createHash } from "node:crypto";
import { fileURLToPath } from "node:url";
import { readFile } from "node:fs/promises";
import { build } from "esbuild";

export const b64 = (n) => Buffer.alloc(n).toString("base64url");
export const pendingFixture = () => ({
  pendingId: b64(16),
  reviewId: b64(16),
  requestId: b64(16),
  descriptor: "e30",
  descriptorSignature: "",
  title: "Review",
  authorization: {
    serial: b64(32),
    preparedMessage: b64(128),
    blindedMessage: b64(384),
    inverse: b64(384),
  },
  encrypted: { enc: b64(32), ciphertext: b64(16) },
  revision: 1,
});
export function deferred() {
  let resolve, reject;
  const promise = new Promise((yes, no) => {
    resolve = yes;
    reject = no;
  });
  return { promise, resolve, reject };
}

const entry = fileURLToPath(
  new URL("../../../web/js/app/index.js", import.meta.url),
);
// Providers that tests replace with mocks supplied as context globals.
const stubbedImport =
  /^import\s[^;]*?from\s*"(?:[^"]*\/dist\/[^"]*|[^"]*\/api\.js|\.\/api\.js)";[ \t]*$/gms;

// Bundle the real app modules (everything under web/js/app and strict-json) into
// one scope so tests can replace internal functions the way the modules call
// each other. The crypto, storage and API imports are stripped; the mocks
// become free identifiers that resolve against the test context.
let bundled;
function appSource() {
  bundled ??= build({
    entryPoints: [entry],
    bundle: true,
    write: false,
    format: "esm",
    platform: "neutral",
    target: "esnext",
    treeShaking: false,
    logLevel: "silent",
    plugins: [
      {
        name: "stub-providers",
        setup(b) {
          b.onLoad({ filter: /[\\/]web[\\/]js[\\/].*\.js$/ }, async (args) => ({
            contents: (await readFile(args.path, "utf8")).replace(
              stubbedImport,
              "",
            ),
            loader: "js",
          }));
        },
      },
    ],
  }).then(({ outputFiles }) =>
    outputFiles[0].text.replace(/^export \{[^}]*\};?\s*$/gm, ""),
  );
  return bundled;
}

// Run the service with inert providers, without loading cryptographic dependencies.
export async function service(overrides = {}) {
  const source = await appSource();
  const wire = (value) =>
    JSON.parse(
      JSON.stringify(value, (_, v) =>
        v instanceof Uint8Array ? Buffer.from(v).toString("base64url") : v,
      ),
    );
  class MockAPIError extends Error {
    constructor(code, message) {
      super(message);
      this.code = code;
    }
  }
  let randomCounter = 0;
  const context = vm.createContext({
    Uint8Array,
    TextDecoder,
    TextEncoder,
    Blob,
    URL,
    URLSearchParams,
    location: { origin: "https://example.test" },
    crypto: { getRandomValues: (value) => value.fill(++randomCounter) },
    APIError: MockAPIError,
    setTimeout: overrides.setTimeout || (() => 0),
    clearTimeout: overrides.clearTimeout || (() => {}),
    localStorage: overrides.localStorage,
    jsonBytes: (value) => new TextEncoder().encode(JSON.stringify(value)),
    toWire: wire,
    C: {
      DEFAULT_LIMITS: { max_response_bytes: 524288 },
      MAX_TITLE_BYTES: 300,
      getLimits: () => ({
        max_descriptor_bytes: 786432,
        max_response_bytes: 524288,
        pending_padding_bytes: 1048576,
      }),
      hashBytes: async (value) =>
        new Uint8Array(createHash("sha256").update(value).digest()),
      fromBase64url: (value) => new Uint8Array(Buffer.from(value, "base64url")),
      toBase64url: (value) => Buffer.from(value).toString("base64url"),
      validateIssuerKey: async () => {},
      encodeContext: (label, fields) =>
        new Uint8Array(Buffer.concat([Buffer.from(label), ...fields])),
      ...overrides.C,
    },
    request:
      overrides.request ||
      (() => {
        throw Error("Unexpected request");
      }),
    allEncrypted: overrides.allEncrypted || (async () => []),
    loadSealed: overrides.loadSealed,
    saveSealed: overrides.saveSealed || (async () => {}),
    setCSRF: overrides.setCSRF || (() => {}),
    deleteByPrefix: overrides.deleteByPrefix || (async () => {}),
    clearDeviceRecords: overrides.clearDeviceRecords || (async () => {}),
    getDeviceRecord: overrides.getDeviceRecord || (async () => undefined),
    putDeviceRecord: overrides.putDeviceRecord || (async () => {}),
    deleteDeviceRecord: overrides.deleteDeviceRecord || (async () => {}),
  });
  vm.runInContext(
    source +
      `;store.state={accountId:'YQ',masterKey:new Uint8Array(32)};
    globalThis.service={initialize,getLimits,sealIssuancePending,finishPending,local,listResponses,exportResponses,submitResponse,processDueSubmissions,stopQueue,lookupReceipt,checkDeviceCache,deviceCachePlaintext,cacheState:(...a)=>cacheState(...a),listPendingResponses,reviewKeys,listReviews,contentRecipients,memberContentKey,completedHere,validateMemberKeys,register,sendPublication,logout,prepareResponse,getReview,seal};
    globalThis.setState=value=>{store.state=value;};
    globalThis.setLogin=value=>{login=value;};
    globalThis.setCredentials=value=>{credentials=value;};
    globalThis.setReviewKeys=value=>{reviewKeys=value;};
    globalThis.lifecycle={createReview,updateReview,publishReview,deleteReview};
    globalThis.mutations={mutation,createOrganization,addMember,createInvite,listMembers,closeReview};
    globalThis.configureLifecycle=()=>{store.config={deployment_id:'YQ'};cacheState=async()=>{};ensureCertificate=async()=>({membership_id:'AAAAAAAAAAAAAAAAAAAAAA',certificate:'certificate'});};
    globalThis.setSigned=value=>{signed=value;};
    globalThis.internals={store,pendingCreates};`,
    context,
  );
  return context;
}

export async function switchAccount(context) {
  await context.service.logout();
  context.setState({
    accountId: "Yg",
    masterKey: new Uint8Array(32).fill(2),
    membershipSeed: new Uint8Array(32).fill(2),
  });
}
