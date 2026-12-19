// SPDX-License-Identifier: AGPL-3.0-only
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { mkdir, readFile } from "node:fs/promises";
import { extname, join, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { tmpdir } from "node:os";
import { chromium } from "playwright";

const root = resolve(fileURLToPath(new URL("../web/", import.meta.url)));
const artifactDir =
  process.env.ANONCE_UI_ARTIFACT_DIR || join(tmpdir(), "anonce-ui");
await mkdir(artifactDir, { recursive: true });
const mime = {
  ".html": "text/html",
  ".css": "text/css",
  ".js": "text/javascript",
  ".woff2": "font/woff2",
  ".svg": "image/svg+xml",
};
// The router checks the pinned server identity through the real session module,
// which would run the cryptography. The mock reproduces its UI-facing surface.
const mockSession = `
let change = null, fingerprint = "mVTb9GKal7Bov7RP7UPjzKC39sH7AEamgKdfv4_2-tw";
export const initialize = async () => {
  if (change) throw Object.assign(new Error("Server identity changed"), { code: "TRUST_ANCHOR_CHANGED" });
  return {};
};
export const trustChange = () => change;
export const trustFingerprint = () => fingerprint;
export const trustPinState = () => "pinned";
export const groupFingerprint = (value) => String(value ?? "").replace(/(.{4})(?=.)/g, "$1 ");
export const acceptTrustAnchor = async (served) => {
  if (!change || change.served !== served) throw new Error("The server identity changed again.");
  fingerprint = change.served;
  change = null;
};
export const setMockTrustChange = (value) => { change = value; };
`;
const server = createServer(async (request, response) => {
  const pathname = new URL(request.url, "http://127.0.0.1").pathname;
  if (pathname === "/js/app/index.js") {
    response.writeHead(200, { "content-type": "text/javascript" });
    response.end(mockModule);
    return;
  }
  if (pathname === "/js/app/session.js") {
    response.writeHead(200, { "content-type": "text/javascript" });
    response.end(mockSession);
    return;
  }
  if (pathname === "/api/public/config") {
    response.writeHead(200, { "content-type": "application/json" });
    response.end(JSON.stringify({ v: 2 }));
    return;
  }
  const file = resolve(root, `.${decodeURIComponent(pathname)}`);
  if (file !== root && !file.startsWith(root + sep)) {
    response.writeHead(404).end();
    return;
  }
  // Read first: headers cannot be rewritten once a 200 has been sent.
  let body;
  try {
    body = await readFile(file);
  } catch {
    response.writeHead(404).end();
    return;
  }
  response.writeHead(200, {
    "content-type": mime[extname(file)] || "application/octet-stream",
  });
  response.end(body);
});

const mockModule = `
let active = sessionStorage.getItem("mock-session") ? JSON.parse(sessionStorage.getItem("mock-session")) : null;
const setActive=value=>{active=value;if(value)sessionStorage.setItem("mock-session",JSON.stringify(value));else sessionStorage.removeItem("mock-session")};
let mockRole = "owner";
let reviewHold=null,reviewResolve=null,pendingHold=null,pendingResolve=null,reviewStarted=0,pendingStarted=0,reviewFinished=0,pendingFinished=0;
let failPending=false;
let failReviews=false;
let mockLimits={max_questions:500,max_description_bytes:65536,max_question_label_bytes:2000};
export const reviewCreates=[];
export const reviewUpdates=[];
let failNextReviewUpdate=false;
export const failNextUpdate=()=>failNextReviewUpdate=true;
export const holdOverview=()=>{reviewHold=new Promise(resolve=>reviewResolve=resolve);pendingHold=new Promise(resolve=>pendingResolve=resolve);reviewStarted=0;pendingStarted=0;reviewFinished=0;pendingFinished=0};
export const overviewCalls=()=>({reviewStarted,pendingStarted,reviewFinished,pendingFinished});
export const failPendingResponses=value=>failPending=value;
export const failReviewRequests=value=>failReviews=value;
export const releaseOverview=()=>{reviewResolve?.({items:[{id:"delayed-review",title:"Delayed review",status:"published",is_creator:true,contentState:"ok"}],next:null});pendingResolve?.({items:[]});reviewHold=null;pendingHold=null;reviewResolve=null;pendingResolve=null};
export const addedMembers=[];
export const memberCalls=[];
const organizationRole=id=>id==="respondent-org"?"respondent":id==="reviewer-org"?"reviewer":mockRole;
const phrase = ["alpha", "bravo", "charlie", "delta", "echo", "foxtrot", "golf", "hotel", "india", "juliet", "kilo", "lima"];
export const getSourceURL=()=>"https://example.invalid/source";
export const MAX_TITLE_BYTES=300;
export const getLimits=()=>mockLimits;
export const setMockLimits=limits=>mockLimits={...mockLimits,...limits};
export const getSession=async()=>active;
export const invalidateSession=()=>setActive(null);
export const setMockScope=scope=>setActive({...active,scope});
export const register=async({email})=>{setActive({account_id:"acct",email,scope:"full"});return {recoveryWords:phrase,session:active};};
export const login=async({email,password})=>{if(password==="fail-password")throw new Error("Email or password is incorrect.");setActive({account_id:"acct",email,scope:"full"});return active;};
export const recover=async({email})=>{setActive({account_id:"acct",email,scope:"full"});return {recoveryWords:phrase,session:active};};
export const rotateRecovery=async()=>({recoveryWords:phrase,session:active});
export const setMockRole=role=>mockRole=role;
export const listOrganizations=async()=>({items:[{id:"org",name:"Demo workspace",role:mockRole,status:"approved"},{id:"other",name:"Other workspace",role:mockRole,status:"approved"},{id:"respondent-org",name:"Respondent workspace",role:"respondent",status:"approved"},{id:"reviewer-org",name:"Reviewer workspace",role:"reviewer",status:"approved"},{id:"pending-org",name:"Pending workspace",role:"owner",status:"pending"},{id:"revoked-org",name:"Revoked workspace",role:"owner",status:"revoked"}]});
let memberPages=1;
export const setMemberPages=count=>memberPages=count;
export const memberAfters=[];
export const listMembers=async({orgId,after})=>{memberCalls.push(orgId);memberAfters.push(after??null);if(!["owner","admin"].includes(organizationRole(orgId)))throw new Error("Forbidden");if(after){const page=Number(String(after).replace("page-",""));return {items:[{id:"extra-"+page,email:"extra-"+page+"@example.net",role:"respondent",status:"approved"}],next:page<memberPages?"page-"+(page+1):null};}return {next:memberPages>1?"page-2":null,items:[{id:"owner",email:"owner@example.net",role:"owner",status:"approved"},{id:"admin",email:"administrator.with.a.deliberately.long.address@subdomain.example.organization.example",role:"admin",status:"approved"},{id:"reviewer",email:"reviewer@example.net",role:"reviewer",status:"approved"},{id:"respondent",email:"respondent@example.net",role:"respondent",status:"approved"},{id:"pending",email:"pending@example.net",role:"respondent",status:"pending"},{id:"revoked",email:"revoked@example.net",role:"reviewer",status:"revoked"}]};};
export const addMember=async({email,role})=>addedMembers.push({email,role});
let inviteToken="mock-invite-token";
export const setInviteToken=value=>inviteToken=value;
export const createInvite=async()=>({token:inviteToken});
export const approveMember=async()=>{};
export const revokeMember=async()=>{};
export const changeMemberRole=async()=>{};
let mockReviews=[],mockPending=[];
export const setMockReviews=(items,pending=[])=>{mockReviews=items;mockPending=pending};
export const listReviews=async()=>{reviewStarted++;if(failReviews)throw new Error("Reviews unavailable");if(!reviewHold)return {items:mockReviews,next:null};const value=await reviewHold;reviewFinished++;return value};
export const listPendingResponses=async()=>{pendingStarted++;if(failPending)throw new Error("Pending responses unavailable");if(!pendingHold)return {items:mockPending};const value=await pendingHold;pendingFinished++;return value};
export const createReview=async(input)=>{reviewCreates.push(input);return {id:"BBBBBBBBBBBBBBBBBBBBBg",org_id:"org",title:"Draft review",status:"draft",creator_account_id:"acct",is_creator:true,revision:1,questions:[]}};
export const updateReview=async(input)=>{reviewUpdates.push(input);if(failNextReviewUpdate){failNextReviewUpdate=false;throw new Error("Temporary save failure")}return {}};
export const publishReview=async()=>({});
export const prepareResponse=async({answers})=>{if(answers.some(a=>String(a.value).length>6000))throw Object.assign(new Error("RESPONSE_TOO_LARGE"),{code:"RESPONSE_TOO_LARGE",size:524300,limit:524288});return {pendingId:"pending-response"}};
export const submitResponse=async()=>({status:"accepted",receipt:{version:1,signature:"mock-signed-receipt"}});
export const lookupReceipt=async()=>({status:"accepted",receipt:{version:1,signature:"mock-signed-receipt"}});
export const getReview=async({reviewId})=>({id:reviewId,org_id:reviewId==="AAAAAAAAAAAAAAAAAAAAAA"?"other":"org",title:reviewId==="AAAAAAAAAAAAAAAAAAAAAA"?"Demo review":"Draft review",description:"Share feedback",status:reviewId==="AAAAAAAAAAAAAAAAAAAAAA"?"closed":"draft",creator_account_id:"acct",is_creator:true,revision:1,questions:[{id:"question-1",text:"What should change?",type:"text",required:true,options:[]}]});
export const listResponses=async()=>({items:[{id:"r1",acceptedAt:"2026-01-01T00:00:00Z",status:"invalid",error:"RESPONSE_UNREADABLE",answers:[]}],next:null});
`;

async function verifyRecoveryTools(page, expected) {
  await page.getByRole("button", { name: "Copy phrase" }).click();
  await page
    .locator("#toast-region")
    .getByText("Recovery phrase copied.")
    .waitFor();
  const originalViewport = page.viewportSize();
  for (const width of [1365, 390]) {
    await page.setViewportSize({ width, height: width > 640 ? 900 : 844 });
    await page.evaluate(() => window.scrollTo(0, 0));
    await page
      .locator("#toast-region .toast")
      .evaluateAll((toasts) =>
        Promise.all(
          toasts.flatMap((toast) =>
            toast.getAnimations().map((animation) => animation.finished),
          ),
        ),
      );
    await fullShot(
      page,
      join(artifactDir, `anonce-toast-success-${width}.png`),
    );
  }
  await page.setViewportSize(originalViewport);
  await page
    .locator("#toast-region .toast")
    .filter({ hasText: "Recovery phrase copied." })
    .getByRole("button", { name: "Dismiss notification" })
    .click();
  await page
    .locator("#toast-region")
    .getByText("Recovery phrase copied.")
    .waitFor({ state: "detached" });
  assert.equal(
    await page.evaluate(() => navigator.clipboard.readText()),
    expected,
  );
  const downloadPromise = page.waitForEvent("download");
  await page.getByRole("button", { name: "Download .txt" }).click();
  const download = await downloadPromise;
  assert.equal(download.suggestedFilename(), "anonce-recovery-phrase.txt");
  assert.equal(await readFile(await download.path(), "utf8"), `${expected}\n`);
}

// A tall page is photographed by making the window as tall as the page, so
// the fixed bottom navigation appears where it really sits, at the bottom.
async function fullShot(shotPage, path) {
  const size = shotPage.viewportSize();
  const height = await shotPage.evaluate(
    () => document.documentElement.scrollHeight,
  );
  await shotPage.setViewportSize({
    width: size.width,
    height: Math.max(size.height, height),
  });
  await shotPage.screenshot({ path });
  await shotPage.setViewportSize(size);
}

// Exercise the actual journey markup, including controls below the fold.
async function verifyResponsiveControls(page, name, viewport, colorScheme) {
  const failures = await page.evaluate(() => {
    const failures = [];
    const visible = (node) => node.checkVisibility();
    const describe = (node) =>
      node.getAttribute("aria-label") ||
      node.textContent.trim().slice(0, 70) ||
      node.name ||
      node.id ||
      node.tagName;
    const controls = [
      ...document.querySelectorAll(
        "button, a.button, .nav a, input, select, textarea",
      ),
    ].filter(visible);
    for (const control of controls) {
      const checkable = control.matches(
        'input[type="checkbox"], input[type="radio"]',
      );
      const target = checkable
        ? [...(control.labels || [])].find(visible) || control
        : control;
      const rect = target.getBoundingClientRect();
      if (rect.width < 43.5 || rect.height < 43.5)
        failures.push(
          `${describe(control)} target ${rect.width}×${rect.height}`,
        );
      if (rect.left < -1 || rect.right > innerWidth + 1)
        failures.push(`${describe(control)} outside viewport`);
      if (
        innerWidth <= 640 &&
        control.matches("input, select, textarea") &&
        !checkable &&
        parseFloat(getComputedStyle(control).fontSize) < 16
      )
        failures.push(`${describe(control)} input text below 16px`);
    }
    for (const node of document.querySelectorAll(
      ".question-preview strong, .response-card h2, .response-card > p, .answer-copy, .receipt-data",
    )) {
      if (
        visible(node) &&
        node.scrollWidth > node.clientWidth + 1 &&
        node.clientWidth
      )
        failures.push(`${describe(node)} content does not fit`);
    }
    // Allow wrapping or stacking without prescribing a breakpoint or direction.
    for (const group of document.querySelectorAll(
      ".toolbar, .recovery-actions, .inline",
    )) {
      const children = [...group.children].filter(visible);
      for (let i = 0; i < children.length; i++) {
        const a = children[i].getBoundingClientRect();
        for (const child of children.slice(i + 1)) {
          const b = child.getBoundingClientRect();
          if (
            Math.min(a.right, b.right) - Math.max(a.left, b.left) > 1 &&
            Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top) > 1
          )
            failures.push(`${group.className} children overlap`);
        }
      }
    }
    // A select must be wide enough for its longest option, or the chosen role
    // is cut off (for example "Reviewer" shown as "Review").
    const ruler = document.createElement("canvas").getContext("2d");
    for (const select of document.querySelectorAll("select")) {
      if (!visible(select)) continue;
      const style = getComputedStyle(select);
      ruler.font = `${style.fontWeight} ${style.fontSize} ${style.fontFamily}`;
      const widest = Math.max(
        ...[...select.options].map(
          (option) => ruler.measureText(option.text).width,
        ),
      );
      const needed =
        widest + parseFloat(style.paddingLeft) + parseFloat(style.paddingRight);
      if (select.getBoundingClientRect().width < needed)
        failures.push(`${describe(select)} select clips its longest option`);
    }
    // One gap between a heading row (or the review tabs) and what follows it.
    for (const head of document.querySelectorAll(".section-head, .tabs")) {
      if (!visible(head)) continue;
      let next = head.nextElementSibling;
      while (next && !next.checkVisibility()) next = next.nextElementSibling;
      if (!next) continue;
      const gap =
        next.getBoundingClientRect().top - head.getBoundingClientRect().bottom;
      const title = head.querySelector(".section-title")?.textContent || "tabs";
      if (Math.abs(gap - 16) > 0.75)
        failures.push(`gap under “${title}” is ${gap}px, not 16px`);
    }
    return failures;
  });
  assert.deepEqual(
    failures,
    [],
    `${name} responsive controls at ${viewport.width}px (${colorScheme}): ${failures.join("; ")}`,
  );
}

let browser;
try {
  await new Promise((resolveListen) =>
    server.listen(0, "127.0.0.1", resolveListen),
  );
  const { port } = server.address();
  browser = await chromium.launch({ headless: true, args: ["--no-sandbox"] });
  const context = await browser.newContext({ acceptDownloads: true });
  const page = await context.newPage();
  const requestPayloads = [];
  page.on("request", (request) =>
    requestPayloads.push(`${request.url()} ${request.postData() || ""}`),
  );
  // Computed colors and sizes are only final once every finite animation and
  // transition has ended; reading them earlier sees mid-transition values.
  const settle = (capturePage) =>
    capturePage.evaluate(async () => {
      for (;;) {
        // A frame lets pending style changes start their transitions.
        await new Promise(requestAnimationFrame);
        const running = document
          .getAnimations()
          .filter(
            (animation) =>
              animation.playState !== "finished" &&
              animation.effect?.getComputedTiming().iterations !== Infinity,
          );
        if (!running.length) return;
        await Promise.allSettled(
          running.map((animation) => animation.finished),
        );
      }
    });
  // Waits until the held overview requests have delivered their responses.
  // Rendering after a response needs no further I/O, so a stale render would
  // already have happened by the next poll; the caller then asserts it did not.
  const overviewResponsesDelivered = (waitingPage) =>
    waitingPage.waitForFunction(async () => {
      const calls = (await import("/js/app/index.js")).overviewCalls();
      return calls.reviewFinished === 1 && calls.pendingFinished === 1;
    });
  const captures = async (name, capturePage = page) => {
    await capturePage
      .locator("#toast-region button")
      .evaluateAll((buttons) => buttons.forEach((button) => button.click()));
    for (const viewport of [
      { width: 1365, height: 900 },
      { width: 768, height: 1024 },
      { width: 390, height: 844 },
      { width: 375, height: 812 },
      { width: 320, height: 720 },
    ]) {
      await capturePage.setViewportSize(viewport);
      await capturePage.mouse.move(0, 0);
      for (const colorScheme of ["light", "dark"]) {
        await capturePage.emulateMedia({ colorScheme });
        await settle(capturePage);
        await capturePage.evaluate(() => window.scrollTo(0, 0));
        await verifyResponsiveControls(
          capturePage,
          name,
          viewport,
          colorScheme,
        );
        assert.equal(
          await capturePage.evaluate(
            () =>
              Math.abs(
                document.querySelector("main").getBoundingClientRect().left -
                  document.querySelector(".brand").getBoundingClientRect().left,
              ) < 1,
          ),
          true,
          `${name} main offset suggests phantom sidebar at ${viewport.width}px`,
        );
        assert.equal(
          await capturePage.evaluate(() => {
            const navigation = document.querySelector(".site-header nav");
            // Signed-out pages have no workspace navigation.
            if (!navigation) return true;
            const nav = navigation.getBoundingClientRect();
            const header = document
              .querySelector(".site-header")
              .getBoundingClientRect();
            return innerWidth <= 640
              ? nav.left >= 0 && nav.right <= innerWidth
              : nav.left >= header.left && nav.right <= header.right;
          }),
          true,
          `${name} navigation exceeds its responsive viewport at ${viewport.width}px`,
        );
        assert.equal(
          await capturePage.evaluate(
            () =>
              document.documentElement.scrollWidth <=
              document.documentElement.clientWidth,
          ),
          true,
          `${name} overflow at ${viewport.width}px`,
        );
        assert.equal(
          await capturePage.evaluate(() =>
            [...document.querySelectorAll(".button")].every(
              (button) =>
                button.getAttribute("aria-label") || button.textContent.trim(),
            ),
          ),
          true,
          `${name} button accessible name missing`,
        );
        // Every icon is a sprite reference that exists and takes the text color;
        // every labelled button carries one, and icon-only controls are named.
        const spriteIds = await capturePage.evaluate(async () => {
          const text = await (await fetch("./assets/icons.svg")).text();
          return [...text.matchAll(/<symbol id="([^"]+)"/g)].map((m) => m[1]);
        });
        const iconProblems = await capturePage.evaluate((ids) => {
          const problems = [];
          for (const svg of document.querySelectorAll("svg.icon")) {
            if (!svg.checkVisibility()) continue;
            const id = svg
              .querySelector("use")
              ?.getAttribute("href")
              ?.split("#")[1];
            if (!ids.includes(id)) problems.push(`unknown icon ${id}`);
            const box = svg.getBoundingClientRect();
            if (box.width < 12 || box.height < 12)
              problems.push(`icon ${id} renders at ${box.width}x${box.height}`);
            if (svg.getAttribute("aria-hidden") !== "true")
              problems.push(
                `icon ${id} is not hidden from assistive technology`,
              );
          }
          for (const control of document.querySelectorAll(".button")) {
            if (!control.checkVisibility()) continue;
            if (!control.querySelector("svg.icon"))
              problems.push(
                `button “${control.textContent.trim()}” has no icon`,
              );
          }
          for (const control of document.querySelectorAll(".icon-button")) {
            if (!control.checkVisibility()) continue;
            if (!control.getAttribute("aria-label") || !control.title)
              problems.push("icon-only control lacks a name or tooltip");
          }
          return problems;
        }, spriteIds);
        assert.deepEqual(
          iconProblems,
          [],
          `${name} icons at ${viewport.width}px (${colorScheme}): ${iconProblems.join("; ")}`,
        );
        const buttonContrast = await capturePage.evaluate(() => {
          const luminance = (color) =>
            color
              .match(/[\d.]+/g)
              .slice(0, 3)
              .map((value) => Number(value) / 255)
              .map((value) =>
                value <= 0.04045
                  ? value / 12.92
                  : ((value + 0.055) / 1.055) ** 2.4,
              )
              .reduce(
                (sum, value, index) =>
                  sum + value * [0.2126, 0.7152, 0.0722][index],
                0,
              );
          return [...document.querySelectorAll(".button")]
            .filter((button) => button.checkVisibility())
            .map((button) => {
              const style = getComputedStyle(button);
              const surfaceProbe = document.createElement("span");
              surfaceProbe.style.backgroundColor = getComputedStyle(
                document.documentElement,
              )
                .getPropertyValue("--surface")
                .trim();
              document.body.appendChild(surfaceProbe);
              const surface = getComputedStyle(surfaceProbe).backgroundColor;
              surfaceProbe.remove();
              const background =
                style.backgroundColor === "rgba(0, 0, 0, 0)"
                  ? surface
                  : style.backgroundColor;
              const colors = [style.color, background]
                .map(luminance)
                .sort((a, b) => b - a);
              return {
                label:
                  button.getAttribute("aria-label") ||
                  button.textContent.trim(),
                contrast: (colors[0] + 0.05) / (colors[1] + 0.05),
                foreground: style.color,
                background,
              };
            });
        });
        for (const {
          label,
          contrast,
          foreground,
          background,
        } of buttonContrast)
          assert.ok(
            contrast >= 4.5,
            `${name} button “${label}” contrast ${contrast.toFixed(2)} below 4.5:1 at ${viewport.width}px (${colorScheme}); ${foreground} on ${background}`,
          );
        assert.equal(
          await capturePage.evaluate(() => {
            const root = getComputedStyle(document.documentElement);
            const expected = (token) => {
              const probe = document.createElement("span");
              probe.style.backgroundColor = root.getPropertyValue(token).trim();
              document.body.appendChild(probe);
              const color = getComputedStyle(probe).backgroundColor;
              probe.remove();
              return color;
            };
            // An expanded toggle is highlighted on purpose.
            const secondary = [
              ...document.querySelectorAll(
                '.button.secondary:not([aria-expanded="true"])',
              ),
            ]
              .filter((button) => button.checkVisibility())
              .every(
                (button) =>
                  getComputedStyle(button).backgroundColor ===
                  expected(button.disabled ? "--soft" : "--button-secondary"),
              );
            const ghost = [...document.querySelectorAll(".button.ghost")]
              .filter((button) => button.checkVisibility())
              .every(
                (button) =>
                  getComputedStyle(button).backgroundColor ===
                    (button.disabled
                      ? expected("--soft")
                      : "rgba(0, 0, 0, 0)") &&
                  getComputedStyle(button).boxShadow === "none",
              );
            return secondary && ghost;
          }),
          true,
          `${name} secondary/ghost button treatment does not match its state at ${viewport.width}px (${colorScheme})`,
        );
        if (name === "members" && viewport.width <= 390) {
          // Compact member rows: ordinary addresses stay on one line, and a
          // pending member's two actions sit side by side.
          const rows = await capturePage.evaluate(() => {
            const one = (email) => {
              const node = [...document.querySelectorAll(".member-email")].find(
                (n) => n.textContent === email,
              );
              const style = getComputedStyle(node);
              return (
                node.getBoundingClientRect().height <
                parseFloat(style.lineHeight) * 1.5
              );
            };
            const approve = document
              .querySelector('[data-approve="pending"]')
              .getBoundingClientRect();
            const revoke = document
              .querySelector('[data-revoke="pending"]')
              .getBoundingClientRect();
            return {
              oneLine: [
                "owner@example.net",
                "reviewer@example.net",
                "respondent@example.net",
                "pending@example.net",
                "revoked@example.net",
              ].map((email) => [email, one(email)]),
              sameTop: Math.abs(approve.top - revoke.top) < 1,
              sideBySide: approve.right <= revoke.left,
            };
          });
          for (const [email, single] of rows.oneLine)
            assert.equal(
              single,
              true,
              `${email} breaks across lines at ${viewport.width}px`,
            );
          assert.equal(
            rows.sameTop,
            true,
            `Approve and Revoke differ in height at ${viewport.width}px`,
          );
          assert.equal(
            rows.sideBySide,
            true,
            `Approve and Revoke overlap at ${viewport.width}px`,
          );
        }
        if (name === "recovery")
          assert.equal(
            await capturePage.evaluate(() => {
              const alert = document
                .querySelector(".callout-warning")
                .getBoundingClientRect();
              const firstWord = document
                .querySelector(".word")
                .getBoundingClientRect();
              return firstWord.top - alert.bottom >= 12;
            }),
            true,
            `recovery warning touches word grid at ${viewport.width}px`,
          );
        if (name === "results") {
          const contrast = await capturePage.evaluate(() => {
            const luminance = (color) =>
              color
                .match(/[\d.]+/g)
                .slice(0, 3)
                .map((value) => Number(value) / 255)
                .map((value) =>
                  value <= 0.04045
                    ? value / 12.92
                    : ((value + 0.055) / 1.055) ** 2.4,
                )
                .reduce(
                  (sum, value, index) =>
                    sum + value * [0.2126, 0.7152, 0.0722][index],
                  0,
                );
            return ["positive", "warning", "danger", "closed", "muted"].map(
              (tone) => {
                const badge = document.createElement("span");
                badge.className = `status-badge status-${tone}`;
                const icon = document
                  .querySelector(".status-badge .icon")
                  ?.cloneNode();
                if (icon) badge.appendChild(icon);
                document.body.appendChild(badge);
                const style = getComputedStyle(badge);
                const ratio = (first, second) => {
                  const colors = [first, second]
                    .map(luminance)
                    .sort((a, b) => b - a);
                  return (colors[0] + 0.05) / (colors[1] + 0.05);
                };
                const textContrast = ratio(style.color, style.backgroundColor);
                const borderContrast = ratio(
                  style.borderTopColor,
                  style.backgroundColor,
                );
                // The icon is part of the text: it takes the badge's own color.
                const iconVisible = Boolean(
                  icon && getComputedStyle(icon).color === style.color,
                );
                badge.remove();
                return { tone, textContrast, borderContrast, iconVisible };
              },
            );
          });
          for (const {
            tone,
            textContrast,
            borderContrast,
            iconVisible,
          } of contrast) {
            assert.ok(
              textContrast >= 4.5,
              `${tone} badge text contrast ${textContrast.toFixed(2)} below WCAG AA at ${viewport.width}px (${colorScheme})`,
            );
            assert.ok(
              borderContrast >= 3,
              `${tone} badge boundary contrast ${borderContrast.toFixed(2)} below 3:1 at ${viewport.width}px (${colorScheme})`,
            );
            assert.equal(
              iconVisible,
              true,
              `${tone} badge icon does not follow the badge color at ${viewport.width}px (${colorScheme})`,
            );
          }
        }
        await fullShot(
          capturePage,
          join(
            artifactDir,
            `anonce-${name}-${viewport.width}-${colorScheme}.png`,
          ),
        );
      }
    }
  };
  await page.goto(`http://127.0.0.1:${port}/index.html#/login`);
  const logo = page.locator(".brand-logo");
  await logo.waitFor();
  assert.equal(
    await page.getByRole("link", { name: "Anonce home" }).count(),
    1,
  );
  assert.equal(
    await logo.evaluate(
      (image) =>
        image.complete &&
        image.naturalWidth > 0 &&
        Math.abs(image.naturalWidth / image.naturalHeight - 400 / 128) < 0.01 &&
        image.getBoundingClientRect().width > 0 &&
        image.getBoundingClientRect().height > 0,
    ),
    true,
    "brand logo did not load at its intrinsic proportions",
  );
  assert.equal(
    await page.locator('link[rel="icon"]').evaluate(async (link) => {
      const response = await fetch(link.href);
      return (
        response.ok &&
        response.headers.get("content-type").includes("image/svg+xml")
      );
    }),
    true,
    "SVG favicon failed to load",
  );
  const requiredLabelsAreMarked = async (capturePage = page) =>
    capturePage
      .locator(".field label")
      .evaluateAll((labels) =>
        labels
          .filter((label) => label.control?.required)
          .every(
            (label) =>
              label.querySelector(".required-indicator") &&
              label.querySelector(".sr-only")?.textContent === " required",
          ),
      );
  assert.equal(await requiredLabelsAreMarked(), true);
  assert.equal(
    await page.locator(".site-header nav").count(),
    0,
    "signed-out pages do not offer workspace navigation",
  );
  assert.equal(await page.title(), "Sign in · Anonce");
  assert.equal(
    await page.locator(".side,.mobile-head").count(),
    0,
    "sidebar or mobile dock is not allowed",
  );
  assert.ok(
    await page.locator(".site-footer").count(),
    "reference-style footer missing",
  );
  await captures("auth");
  await page.goto(`http://127.0.0.1:${port}/index.html#/register`);
  assert.equal(await requiredLabelsAreMarked(), true);
  assert.equal(
    await page
      .locator("#password")
      .evaluate((input) =>
        input
          .closest(".field")
          .querySelector(".help")
          ?.textContent.includes("At least 12 characters."),
      ),
    true,
    "registration password guidance is missing",
  );
  await page.locator("#email").fill("demo@example.net");
  await page.locator("#password").fill("correct horse battery staple");
  // The password can be shown and hidden again from the keyboard.
  const showPassword = page.getByRole("button", { name: "Show password" });
  assert.equal(
    await page.locator("#password").getAttribute("type"),
    "password",
  );
  await showPassword.focus();
  await page.keyboard.press("Enter");
  assert.equal(await page.locator("#password").getAttribute("type"), "text");
  assert.equal(await showPassword.getAttribute("aria-pressed"), "true");
  assert.match(
    await showPassword.locator("use").getAttribute("href"),
    /#eye-off$/,
  );
  await page.keyboard.press("Space");
  assert.equal(
    await page.locator("#password").getAttribute("type"),
    "password",
  );
  assert.equal(await showPassword.getAttribute("aria-pressed"), "false");
  assert.equal(
    await page.locator("#password").inputValue(),
    "correct horse battery staple",
    "toggling keeps what was typed",
  );
  await page.getByRole("button", { name: "Create account" }).click();
  await page.getByRole("heading", { name: "Your recovery phrase" }).waitFor();
  await captures("recovery");
  assert.ok(
    (await page.locator(".recovery-actions .icon").count()) >= 2,
    "recovery action icons missing",
  );
  await context.grantPermissions(["clipboard-read", "clipboard-write"]);
  const expectedPhrase =
    "alpha bravo charlie delta echo foxtrot golf hotel india juliet kilo lima";
  await verifyRecoveryTools(page, expectedPhrase);
  // Leaving before confirming the phrase is saved asks first.
  await page.getByRole("link", { name: "Organizations", exact: true }).click();
  const leaveDialog = page.getByRole("dialog", {
    name: "Leave without saving your recovery phrase?",
  });
  await leaveDialog.waitFor();
  await leaveDialog
    .getByRole("button", { name: "Keep phrase visible" })
    .click();
  await leaveDialog.waitFor({ state: "detached" });
  await page.getByRole("heading", { name: "Your recovery phrase" }).waitFor();
  await page.locator("#saved").check();
  await page.getByRole("button", { name: "Continue to Anonce" }).click();
  await page.getByRole("heading", { name: "Overview" }).waitFor();
  assert.equal(
    await page.locator(".site-header nav a").count(),
    3,
    "signed-in workspace navigation missing",
  );
  await page.evaluate(() => {
    location.hash = "#/orgs";
  });
  await page
    .getByRole("heading", { name: "Organizations", exact: true })
    .waitFor();
  await page.evaluate(async () =>
    (await import("/js/app/index.js")).holdOverview(),
  );
  await page.evaluate(() => {
    location.hash = "#/";
  });
  await page.getByRole("status").getByText("Loading your overview…").waitFor();
  await page.waitForFunction(async () => {
    const calls = (await import("/js/app/index.js")).overviewCalls();
    return calls.reviewStarted === 1 && calls.pendingStarted === 1;
  });
  assert.equal(
    await page.locator(".loading-card[aria-busy=true]").count(),
    1,
    "overview loading feedback appears before requests finish",
  );
  await page.emulateMedia({ reducedMotion: "reduce" });
  assert.equal(
    await page
      .locator(".loading-indicator")
      .evaluate((node) => getComputedStyle(node).animationName),
    "none",
    "loading animation respects reduced-motion preference",
  );
  await page.emulateMedia({ reducedMotion: "no-preference" });
  await page.evaluate(() => {
    location.hash = "#/account";
  });
  await page.getByRole("heading", { name: "Account & recovery" }).waitFor();
  assert.equal(await requiredLabelsAreMarked(), true);
  assert.equal(
    await page
      .locator("#password input[name=newPassword]")
      .evaluate((input) =>
        input
          .closest(".field")
          .querySelector(".help")
          ?.textContent.includes("At least 12 characters."),
      ),
    true,
    "account password guidance is missing",
  );
  await page.evaluate(async () =>
    (await import("/js/app/index.js")).releaseOverview(),
  );
  await overviewResponsesDelivered(page);
  assert.equal(
    await page.getByText("Delayed review", { exact: true }).count(),
    0,
    "late overview response must not replace newer route",
  );
  await page.evaluate(async () =>
    (await import("/js/app/index.js")).failPendingResponses(true),
  );
  await page.evaluate(() => {
    location.hash = "#/";
  });
  await page.getByRole("heading", { name: "Overview", exact: true }).waitFor();
  await page
    .locator("#toast-region")
    .getByText("Pending responses unavailable")
    .waitFor();
  await page.evaluate(async () =>
    (await import("/js/app/index.js")).failPendingResponses(false),
  );
  await page.evaluate(async () =>
    (await import("/js/app/index.js")).failReviewRequests(true),
  );
  await page.evaluate(() => {
    location.hash = "#/orgs";
  });
  await page
    .getByRole("heading", { name: "Organizations", exact: true })
    .waitFor();
  await page.evaluate(() => {
    location.hash = "#/";
  });
  await page
    .getByText("We couldn’t load reviews. Try again shortly.")
    .waitFor();
  assert.equal(
    await page.locator(".loading-card[aria-busy=true]").count(),
    0,
    "review failure clears loading feedback",
  );
  await page
    .locator("#toast-region")
    .getByText("Reviews unavailable")
    .waitFor();
  await page.evaluate(async () =>
    (await import("/js/app/index.js")).failReviewRequests(false),
  );
  await page.evaluate(() => {
    location.hash = "#/orgs";
  });
  await page
    .getByRole("heading", { name: "Organizations", exact: true })
    .waitFor();
  await page.evaluate(async () =>
    (await import("/js/app/index.js")).holdOverview(),
  );
  await page.evaluate(() => {
    location.hash = "#/";
  });
  await page.getByRole("status").getByText("Loading your overview…").waitFor();
  await page.waitForFunction(async () => {
    const calls = (await import("/js/app/index.js")).overviewCalls();
    return calls.reviewStarted === 1 && calls.pendingStarted === 1;
  });
  await page.evaluate(async () =>
    (await import("/js/app/index.js")).invalidateSession(),
  );
  await page.evaluate(() => {
    location.hash = "#/account";
  });
  await page.getByRole("heading", { name: "Welcome back" }).waitFor();
  await page.evaluate(async () =>
    (await import("/js/app/index.js")).releaseOverview(),
  );
  await overviewResponsesDelivered(page);
  assert.equal(
    await page.getByText("Delayed review", { exact: true }).count(),
    0,
    "late overview response must not render after session invalidation",
  );
  await page.goto(`http://127.0.0.1:${port}/index.html#/login`);
  await page.locator("#email").fill("demo@example.net");
  await page.locator("#password").fill("correct horse battery staple");
  await page.getByRole("button", { name: "Sign in" }).click();
  await page.getByRole("heading", { name: "Overview" }).waitFor();
  const errorContext = await browser.newContext();
  const errorPage = await errorContext.newPage();
  await errorPage.goto(`http://127.0.0.1:${port}/index.html#/login`);
  await errorPage.locator("#email").fill("demo@example.net");
  await errorPage.locator("#password").fill("fail-password");
  await errorPage.getByRole("button", { name: "Sign in" }).click();
  // A failed form reports inline, next to the form, and is announced.
  const inlineError = errorPage.locator("#auth [data-form-error]");
  await inlineError.getByText("Email or password is incorrect.").waitFor();
  assert.equal(await inlineError.getAttribute("role"), "alert");
  assert.equal(
    await errorPage.locator("#toast-region .toast").count(),
    0,
    "form failure must not also raise a toast",
  );
  for (const width of [1365, 390]) {
    await errorPage.setViewportSize({
      width,
      height: width > 640 ? 900 : 844,
    });
    await errorPage.evaluate(() => window.scrollTo(0, 0));
    await errorPage.screenshot({
      path: join(artifactDir, `anonce-form-error-${width}.png`),
    });
  }
  // A transient outcome without a form of its own is a toast. It sits along
  // the bottom edge and never covers the header, the organization or the
  // main navigation.
  await errorPage.evaluate(async () =>
    (await import("/js/ui/components/toast.js")).toast("Reviews unavailable"),
  );
  for (const width of [1365, 390]) {
    await errorPage.setViewportSize({
      width,
      height: width > 640 ? 900 : 844,
    });
    await errorPage.evaluate(() => window.scrollTo(0, 0));
    await errorPage
      .locator("#toast-region .toast")
      .evaluateAll((toasts) =>
        Promise.all(
          toasts.flatMap((toast) =>
            toast.getAnimations().map((animation) => animation.finished),
          ),
        ),
      );
    const clear = await errorPage.evaluate(() => {
      const toast = document
        .querySelector("#toast-region .toast")
        .getBoundingClientRect();
      const covered = [
        ...document.querySelectorAll(
          ".site-header a, .site-header-inner > *, .nav a",
        ),
      ].filter((node) => {
        const box = node.getBoundingClientRect();
        return (
          box.width &&
          box.left < toast.right &&
          box.right > toast.left &&
          box.top < toast.bottom &&
          box.bottom > toast.top
        );
      });
      return covered.length === 0;
    });
    assert.equal(clear, true, `toast covers navigation at ${width}px`);
    await errorPage.screenshot({
      path: join(artifactDir, `anonce-toast-error-${width}.png`),
    });
  }
  await errorPage
    .locator("#toast-region .toast")
    .getByRole("button", { name: "Dismiss notification" })
    .click();
  await errorPage.evaluate(async () => {
    const { toast } = await import("/js/ui/components/toast.js");
    toast("First failure");
    toast("Second failure");
  });
  await errorPage.locator("#toast-region").getByRole("alert").nth(1).waitFor();
  assert.equal(
    await errorPage.locator("#toast-region .toast").count(),
    2,
    "consecutive notifications remain available",
  );
  await errorPage
    .locator("#toast-region .toast")
    .first()
    .getByRole("button", { name: "Dismiss notification" })
    .click();
  assert.equal(
    await errorPage.locator("#toast-region .toast").count(),
    1,
    "dismissing one notification preserves the next",
  );

  for (const viewport of [
    { width: 1365, height: 900 },
    { width: 768, height: 1024 },
    { width: 390, height: 844 },
    { width: 375, height: 812 },
    { width: 320, height: 720 },
  ]) {
    await page.setViewportSize(viewport);
    const theme = await page.evaluate(() => ({
      scheme: getComputedStyle(document.documentElement).colorScheme,
      background: getComputedStyle(document.body).backgroundColor,
      overflow:
        document.documentElement.scrollWidth >
        document.documentElement.clientWidth,
    }));
    assert.equal(theme.scheme, "light dark");
    assert.equal(
      theme.overflow,
      false,
      `horizontal overflow at ${viewport.width}px`,
    );
  }

  assert.ok(
    requestPayloads.every(
      (payload) => !payload.includes("alpha bravo charlie"),
    ),
    "recovery phrase leaked into a network request",
  );

  await page.evaluate(() => {
    location.hash = "#/orgs";
  });
  await page.getByText("reviewer@example.net", { exact: true }).waitFor();
  assert.equal(
    await page.locator(".org-switch-name").textContent(),
    "Demo workspace",
  );
  assert.equal(
    await page.getByRole("heading", { name: "Members", exact: true }).count(),
    1,
    "member area uses a clear Members heading",
  );
  assert.equal(
    await page.locator(".section-context").textContent(),
    "Demo workspace",
    "member heading retains its organization context",
  );
  assert.equal(
    await page.locator("#member-area [data-role]").count(),
    3,
    "owners can edit roles only for approved non-owners",
  );
  assert.equal(
    await page.locator('#member-area [data-revoke="revoked"]').count(),
    0,
    "revoked members have no revoke action",
  );
  await page.getByRole("button", { name: "Add by email" }).click();
  // Only one of the two member forms is open at a time.
  await page.getByRole("button", { name: "Invite link" }).click();
  assert.equal(await page.locator("#add-area").isHidden(), true);
  assert.equal(await page.locator("#invite-area").isVisible(), true);
  assert.equal(
    await page.locator("#add-toggle").getAttribute("aria-expanded"),
    "false",
  );
  assert.equal(
    await page.locator("#invite-toggle").getAttribute("aria-expanded"),
    "true",
  );
  await page.getByRole("button", { name: "Add by email" }).click();
  assert.equal(await page.locator("#invite-area").isHidden(), true);
  assert.deepEqual(
    await page
      .locator("#member-role option")
      .evaluateAll((options) => options.map((option) => option.value)),
    ["admin", "reviewer", "respondent"],
  );
  await page.getByLabel("Member email").fill("new.member@example.net");
  await page.getByLabel("Role").last().selectOption("admin");
  await page.getByRole("button", { name: "Add member" }).click();
  await page.locator("#toast-region").getByText("Member added.").waitFor();
  assert.deepEqual(
    await page.evaluate(
      async () => (await import("/js/app/index.js")).addedMembers,
    ),
    [{ email: "new.member@example.net", role: "admin" }],
  );
  await captures("members");

  // Paged members: Load more appends the next page without losing the first,
  // and an action that reloads the list keeps the extra pages and the
  // member's place in the keyboard order.
  await page.evaluate(async () =>
    (await import("/js/app/index.js")).setMemberPages(2),
  );
  await page.getByRole("link", { name: "Overview" }).click();
  await page.getByRole("link", { name: "Organizations" }).click();
  await page.getByRole("button", { name: "Load more members" }).click();
  await page
    .locator("#member-area")
    .getByText("extra-2@example.net", { exact: true })
    .waitFor();
  assert.equal(
    await page.locator("#load-more-members").count(),
    0,
    "the last page removes Load more members",
  );
  assert.equal(
    await page.evaluate(() => document.activeElement?.id),
    "members-heading",
    "focus moves to the Members heading when the button disappears",
  );
  assert.equal(
    await page.locator("#member-area .member-row").count(),
    7,
    "later pages append to the loaded members",
  );
  await page.locator('[data-approve="pending"]').click();
  await page.locator("#toast-region").getByText("Member approved.").waitFor();
  await page
    .locator("#member-area")
    .getByText("extra-2@example.net", { exact: true })
    .waitFor();
  assert.equal(
    await page.locator("#member-area .member-row").count(),
    7,
    "a reload keeps pages that were already loaded",
  );
  assert.equal(
    await page.evaluate(() => document.activeElement?.dataset.approve),
    "pending",
    "focus returns to the same member control after the list reloads",
  );
  await page.evaluate(async () =>
    (await import("/js/app/index.js")).setMemberPages(1),
  );

  // Invite link creation: the link must be visible, focused and selected, and
  // is copied only by the explicit Copy button, never implicitly.
  const inviteCreated =
    "Invite link created. Use Copy to copy it, then share it with one person.";
  const inviteLink = `http://127.0.0.1:${port}/index.html#/invite/mock-invite-token`;
  const dismissToasts = () =>
    page
      .locator("#toast-region button")
      .evaluateAll((buttons) => buttons.forEach((button) => button.click()));
  const createInviteLink = async () => {
    await dismissToasts();
    await page.evaluate(() => window.scrollTo(0, 0));
    if (await page.locator("#invite-area").isHidden())
      await page.locator("#invite-toggle").click();
    await page.getByRole("button", { name: "Create invite link" }).click();
  };
  const inviteState = (label) =>
    page.evaluate((label) => {
      const field = document.querySelector("#invite-result input");
      const copy = document.querySelector("#invite-result #copy");
      const visible = (node) => {
        const rect = node.getBoundingClientRect();
        const x = rect.left + rect.width / 2;
        const y = rect.top + rect.height / 2;
        return (
          rect.top >= 0 &&
          rect.bottom <= innerHeight &&
          rect.left >= 0 &&
          rect.right <= innerWidth &&
          node.contains(document.elementFromPoint(x, y))
        );
      };
      return {
        label,
        value: field?.value,
        fieldVisible: field ? visible(field) : false,
        copyVisible: copy ? visible(copy) : false,
        focused: field === document.activeElement,
        selected:
          field?.selectionStart === 0 &&
          field?.selectionEnd === field?.value.length,
      };
    }, label);
  // A missing token is an error, never a link ending in "undefined".
  await page.evaluate(async () =>
    (await import("/js/app/index.js")).setInviteToken(""),
  );
  await createInviteLink();
  await page
    .locator("#invite [data-form-error]")
    .getByText("Could not create the invite link. Please try again.")
    .waitFor();
  assert.equal(
    await page.locator("#toast-region .toast-error").count(),
    0,
    "invite failure is reported inline, not as a toast",
  );
  assert.equal(
    await page.locator("#invite-result input").count(),
    0,
    "invite without a token must not render a link",
  );
  await page.evaluate(async () =>
    (await import("/js/app/index.js")).setInviteToken("mock-invite-token"),
  );
  for (const viewport of [
    { width: 1365, height: 900 },
    { width: 390, height: 844 },
  ]) {
    await page.setViewportSize(viewport);
    const at = `${viewport.width}px`;
    await page.evaluate(() => navigator.clipboard.writeText("stale"));
    await createInviteLink();
    await page
      .locator("#toast-region")
      .getByText(inviteCreated, { exact: true })
      .waitFor();
    const created = await inviteState("created");
    assert.equal(created.value, inviteLink, `invite link text at ${at}`);
    assert.equal(created.fieldVisible, true, `invite field hidden at ${at}`);
    assert.equal(created.copyVisible, true, `Copy button hidden at ${at}`);
    assert.equal(created.focused, true, `invite field not focused at ${at}`);
    assert.equal(created.selected, true, `invite field not selected at ${at}`);
    assert.equal(
      await page.evaluate(() => navigator.clipboard.readText()),
      "stale",
      `invite link was copied implicitly at ${at}`,
    );
    assert.equal(
      await page.locator("#toast-region .toast-error").count(),
      0,
      `successful creation shows an error at ${at}`,
    );
    await page.evaluate(() => navigator.clipboard.writeText("stale"));
    await dismissToasts();
    await page.locator("#invite-result #copy").click();
    await page
      .locator("#toast-region")
      .getByText("Invite link copied.", { exact: true })
      .waitFor();
    assert.equal(
      await page.evaluate(() => navigator.clipboard.readText()),
      inviteLink,
      `Copy button did not copy at ${at}`,
    );
    for (const mode of ["unavailable", "rejected"]) {
      await page.evaluate((mode) => {
        Object.defineProperty(navigator, "clipboard", {
          configurable: true,
          value:
            mode === "unavailable"
              ? undefined
              : { writeText: () => Promise.reject(new Error("denied")) },
        });
      }, mode);
      await createInviteLink();
      await page
        .locator("#toast-region")
        .getByText(inviteCreated, { exact: true })
        .waitFor();
      const failed = await inviteState(mode);
      assert.equal(failed.value, inviteLink, `${mode} link text at ${at}`);
      assert.equal(failed.fieldVisible, true, `${mode} field hidden at ${at}`);
      assert.equal(failed.copyVisible, true, `${mode} Copy hidden at ${at}`);
      assert.equal(failed.focused, true, `${mode} field unfocused at ${at}`);
      assert.equal(failed.selected, true, `${mode} field unselected at ${at}`);
      assert.equal(
        await page.locator("#toast-region .toast-error").count(),
        0,
        `${mode} automatic copy stacked an error toast at ${at}`,
      );
      await page.locator("#invite-role").focus();
      await page.locator("#invite-result #copy").click();
      await page
        .locator("#toast-region")
        .getByText("Could not copy invite link. Select and copy it manually.")
        .waitFor();
      const manual = await inviteState(mode);
      assert.equal(manual.value, inviteLink, `${mode} link kept at ${at}`);
      assert.equal(manual.focused, true, `${mode} Copy did not focus field`);
      assert.equal(manual.selected, true, `${mode} Copy did not select field`);
      await page.evaluate(() => {
        delete navigator.clipboard;
      });
    }
  }
  // A changed server identity blocks every flow until it is explicitly
  // trusted; the blocking screen is keyboard operable.
  const pinnedFingerprint = "mVTb9GKal7Bov7RP7UPjzKC39sH7AEamgKdfv4_2-tw",
    newFingerprint = "qrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456";
  await page.evaluate(
    async ([pinned, served]) =>
      (await import("/js/app/session.js")).setMockTrustChange({
        pinned,
        served,
        reason: "ca",
      }),
    [pinnedFingerprint, newFingerprint],
  );
  await page.evaluate(() => {
    location.hash = "#/account";
  });
  const trustHeading = page.getByRole("heading", {
    name: "Server identity changed",
  });
  await trustHeading.waitFor();
  assert.equal(
    await trustHeading.evaluate((node) => node === document.activeElement),
    true,
    "trust screen heading not focused",
  );
  assert.equal(await page.locator("#respond, #change-password").count(), 0);
  assert.equal(
    await page.locator("code.fingerprint[tabindex], code[aria-label]").count(),
    0,
    "fingerprints must not be focusable or named",
  );
  const shownFingerprints = await page
    .locator("code.fingerprint")
    .allTextContents();
  assert.deepEqual(shownFingerprints, [
    "mVTb 9GKa l7Bo v7RP 7UPj zKC3 9sH7 AEam gKdf v4_2 -tw",
    "qrst uvwx yzAB CDEF GHIJ KLMN OPQR STUV WXYZ 0123 456",
  ]);
  await page.keyboard.press("Tab");
  assert.equal(
    await page.evaluate(() => document.activeElement.id),
    "trust-retry",
  );
  await page.keyboard.press("Tab");
  assert.equal(
    await page.evaluate(() => document.activeElement.id),
    "trust-accept",
  );
  assert.notEqual(
    await page
      .locator("#trust-accept")
      .evaluate((node) => getComputedStyle(node).outlineStyle),
    "none",
    "trust button has no visible focus indicator",
  );
  await page.keyboard.press("Enter");
  await trustHeading.waitFor({ state: "detached" });
  await page.getByRole("heading", { name: "Account & recovery" }).waitFor();
  assert.equal(
    await page.locator("code.fingerprint").textContent(),
    "qrst uvwx yzAB CDEF GHIJ KLMN OPQR STUV WXYZ 0123 456",
    "accepted fingerprint not shown on the account page",
  );
  await page.evaluate(() => {
    location.hash = "#/orgs";
  });
  await page.getByRole("heading", { name: "Organizations" }).first().waitFor();
  await page.setViewportSize({ width: 320, height: 720 });

  for (const id of ["pending-org", "revoked-org"]) {
    assert.equal(
      await page.locator(`[data-org="${id}"]`).count(),
      0,
      `${id} has no switch action`,
    );
    assert.equal(
      await page.locator(".org-switch-name").textContent(),
      "Demo workspace",
    );
  }
  // The current organization shows a badge where the others have Switch.
  const switchTo = async (orgId) => {
    await page.locator(`[data-org="${orgId}"]`).click();
    assert.equal(
      await page.locator(`[data-org="${orgId}"]`).count(),
      0,
      `${orgId} is current and has no Switch button`,
    );
    assert.equal(
      await page.locator(".org-row.is-current .status-badge").textContent(),
      "Current",
    );
  };
  for (const orgId of ["reviewer-org", "respondent-org"]) {
    await switchTo(orgId);
    assert.equal(
      await page.locator("#member-area").count(),
      0,
      `${orgId} cannot see membership table`,
    );
    assert.equal(
      await page.getByRole("heading", { name: "Members", exact: true }).count(),
      0,
      `${orgId} cannot see membership heading`,
    );
    assert.equal(
      await page.evaluate(
        async (id) =>
          (await import("/js/app/index.js")).memberCalls.includes(id),
        orgId,
      ),
      false,
      `${orgId} must not request membership roster`,
    );
  }
  assert.equal(
    await page
      .locator(
        "#add-toggle,#invite-toggle,#member-area [data-role],#member-area [data-revoke]",
      )
      .count(),
    0,
    "respondents have no member management actions",
  );
  await page.getByRole("link", { name: "Overview", exact: true }).click();
  await page.getByRole("heading", { name: "Overview", exact: true }).waitFor();
  assert.equal(
    await page.getByRole("link", { name: "New review", exact: true }).count(),
    0,
    "respondents cannot create reviews",
  );
  assert.equal(
    await page.locator(".stat-grid").count(),
    0,
    "respondents cannot see creator metrics",
  );
  await captures("respondent");
  await page
    .getByRole("link", { name: "Organizations", exact: true })
    .first()
    .click();
  await page.locator('[data-org="org"]').click();
  await page.getByRole("button", { name: "Add by email" }).waitFor();
  await page.getByRole("link", { name: "Overview", exact: true }).click();
  await page.getByRole("link", { name: "New review", exact: true }).waitFor();
  assert.equal(
    await page.locator(".stat-grid").count(),
    1,
    "owner metrics return after switching back",
  );
  await captures("overview");
  // A populated overview: every row kind, long titles and pending responses.
  await page.evaluate(async () => {
    const api = await import("/js/app/index.js");
    api.setMockReviews(
      [
        {
          id: "r-open",
          title:
            "Quarterly engineering feedback with a deliberately long title that has to wrap",
          status: "published",
          is_creator: true,
          contentState: "ok",
          accepted_count: "12",
          issued_count: "1",
          completedOnThisBrowser: true,
        },
        {
          id: "r-draft",
          title: "Onboarding survey",
          status: "draft",
          is_creator: true,
          contentState: "ok",
          accepted_count: "0",
          issued_count: "0",
        },
        {
          id: "r-closed",
          title: "Annual review",
          status: "closed",
          is_creator: true,
          contentState: "ok",
          accepted_count: "40",
          issued_count: "42",
        },
        {
          id: "r-other",
          title: "Team health check",
          status: "published",
          is_creator: false,
          contentState: "ok",
        },
        {
          id: "r-locked",
          title: "hidden",
          status: "published",
          is_creator: false,
          contentState: "locked",
        },
      ],
      [{ pendingId: "p1", title: "Team health check" }],
    );
    location.hash = "#/orgs";
  });
  await page.getByRole("link", { name: "Overview", exact: true }).click();
  await page.getByText("Annual review", { exact: true }).waitFor();
  assert.equal(
    await page.getByRole("link", { name: "Edit draft", exact: true }).count(),
    1,
    "a draft offers Edit draft",
  );
  assert.equal(
    await page
      .getByRole("link", { name: "View responses", exact: true })
      .count(),
    2,
    "published and closed reviews offer View responses",
  );
  assert.equal(
    await page.getByRole("link", { name: "Respond", exact: true }).count(),
    2,
    "open, unlocked reviews offer Respond",
  );
  await page.getByText("12 responses accepted").waitFor();
  await page.getByText("1 permission issued").waitFor();
  await page.getByText("You responded on this browser").waitFor();
  await page.getByText("No response from this browser yet").first().waitFor();
  await captures("overview-populated");
  await page.evaluate(async () =>
    (await import("/js/app/index.js")).setMockReviews([], []),
  );

  await page.evaluate(async () => {
    (await import("/js/app/index.js")).setMockRole("admin");
    location.hash = "#/";
  });
  await page.getByRole("heading", { name: "Overview" }).waitFor();
  await page.evaluate(() => {
    location.hash = "#/orgs";
  });
  await page.getByText("reviewer@example.net", { exact: true }).waitFor();
  assert.equal(
    await page.locator("#member-area [data-role]").count(),
    0,
    "admins cannot change member roles",
  );
  assert.equal(
    await page
      .locator(
        '#member-area [data-revoke="reviewer"],#member-area [data-revoke="respondent"]',
      )
      .count(),
    2,
    "admins can manage non-admin reviewer and respondent members",
  );
  assert.equal(
    await page
      .locator(
        '#member-area [data-approve="owner"],#member-area [data-approve="admin"]',
      )
      .count(),
    0,
    "admins cannot approve owner or admin targets",
  );
  assert.equal(
    await page.locator('#member-area [data-revoke="revoked"]').count(),
    0,
    "admins cannot revoke an already revoked member",
  );
  await page.getByRole("button", { name: "Add by email" }).click();
  assert.deepEqual(
    await page
      .locator("#member-role option")
      .evaluateAll((options) => options.map((option) => option.value)),
    ["reviewer", "respondent"],
    "admins cannot add other admins",
  );
  // Revoking asks first, in a dialog that names the member and the
  // consequence. Escape and Cancel keep the member and return focus.
  const revokeButton = page.locator('[data-revoke="reviewer"]');
  const revokeDialog = page.getByRole("dialog", {
    name: "Revoke reviewer@example.net?",
  });
  await revokeButton.click();
  await revokeDialog.waitFor();
  assert.equal(
    await page.evaluate(() => document.activeElement?.textContent.trim()),
    "Cancel",
    "the dialog starts on its safe choice",
  );
  assert.equal(
    await revokeDialog.locator(".dialog-message").textContent(),
    "They lose access to this organization’s reviews but keep anything they already received.",
  );
  // The dialog in both themes and widths: its own buttons stay readable and
  // it never overflows the window.
  for (const viewport of [
    { width: 1365, height: 900 },
    { width: 390, height: 844 },
    { width: 320, height: 640 },
  ])
    for (const colorScheme of ["light", "dark"]) {
      await page.setViewportSize(viewport);
      await page.emulateMedia({ colorScheme });
      await settle(page);
      const dialogCheck = await page.evaluate(() => {
        const luminance = (color) =>
          color
            .match(/[\d.]+/g)
            .slice(0, 3)
            .map((value) => Number(value) / 255)
            .map((value) =>
              value <= 0.04045
                ? value / 12.92
                : ((value + 0.055) / 1.055) ** 2.4,
            )
            .reduce(
              (sum, value, i) => sum + value * [0.2126, 0.7152, 0.0722][i],
              0,
            );
        const ratio = (a, b) => {
          const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
          return (hi + 0.05) / (lo + 0.05);
        };
        const dialog = document.querySelector("dialog.dialog");
        const box = dialog.getBoundingClientRect();
        const style = getComputedStyle(dialog);
        return {
          fits:
            box.left >= 0 &&
            box.right <= innerWidth &&
            box.top >= 0 &&
            box.bottom <= innerHeight,
          text: ratio(style.color, style.backgroundColor),
          buttons: [...dialog.querySelectorAll(".button")].map((button) => {
            const s = getComputedStyle(button);
            const box = button.getBoundingClientRect();
            return {
              name: button.textContent.trim(),
              contrast: ratio(s.color, s.backgroundColor),
              tall: box.height >= 43.5,
            };
          }),
          mark: (() => {
            const mark = document.querySelector(".dialog-mark");
            const s = getComputedStyle(mark);
            return ratio(s.color, s.backgroundColor);
          })(),
        };
      });
      const at = `${viewport.width}px (${colorScheme})`;
      assert.equal(dialogCheck.fits, true, `dialog does not fit at ${at}`);
      assert.ok(dialogCheck.text >= 4.5, `dialog text contrast at ${at}`);
      assert.ok(dialogCheck.mark >= 3, `dialog icon contrast at ${at}`);
      for (const { name, contrast, tall } of dialogCheck.buttons) {
        assert.ok(
          contrast >= 4.5,
          `dialog button ${name} contrast ${contrast.toFixed(2)} at ${at}`,
        );
        assert.ok(tall, `dialog button ${name} below 44px at ${at}`);
      }
      if (viewport.width !== 320)
        await page.screenshot({
          path: join(
            artifactDir,
            `anonce-dialog-${viewport.width}-${colorScheme}.png`,
          ),
        });
    }
  await page.setViewportSize({ width: 1365, height: 900 });
  await page.emulateMedia({ colorScheme: "light" });
  await page.keyboard.press("Escape");
  await revokeDialog.waitFor({ state: "detached" });
  assert.equal(
    await revokeButton.evaluate((button) => button === document.activeElement),
    true,
    "Escape did not restore focus to the Revoke button",
  );
  assert.equal(
    await page.locator('[data-revoke="reviewer"]').count(),
    1,
    "a cancelled revoke keeps the member",
  );
  await revokeButton.click();
  await revokeDialog.getByRole("button", { name: "Cancel" }).click();
  await revokeDialog.waitFor({ state: "detached" });
  assert.equal(
    await revokeButton.evaluate((button) => button === document.activeElement),
    true,
    "Cancel did not restore focus to the Revoke button",
  );
  await revokeButton.click();
  await revokeDialog.getByRole("button", { name: "Revoke access" }).click();
  await page
    .locator("#toast-region")
    .getByText("Membership revoked.")
    .waitFor();

  await page.evaluate(() => {
    location.hash = "#/review/AAAAAAAAAAAAAAAAAAAAAA/results";
  });
  await page
    .getByText("This response could not be decrypted or validated.")
    .waitFor();
  assert.equal(
    await page.locator(".status-badge").textContent(),
    "Closed",
    "review status badge renders as markup",
  );
  assert.equal(
    await page.locator(".org-switch-name").textContent(),
    "Other workspace",
    "workspace label follows review organization",
  );
  assert.equal(
    await page
      .locator(".page-head .subtitle")
      .evaluate((node) => node.textContent.includes("<span")),
    false,
    "review status markup is not escaped as text",
  );
  assert.notEqual(
    await page
      .locator(".status-badge")
      .evaluate((node) => getComputedStyle(node).color),
    await page
      .locator(".status-badge")
      .evaluate((node) => getComputedStyle(node).backgroundColor),
    "closed badge text contrasts with fill",
  );
  await page.getByRole("link", { name: "Responses", exact: true }).waitFor();
  await page.getByRole("link", { name: "Questions", exact: true }).waitFor();
  assert.equal(
    await page
      .getByRole("button", { name: /^(Publish|Close) review$/ })
      .count(),
    0,
    "closed reviews cannot be published or closed again",
  );
  assert.equal(
    await page.getByRole("button", { name: "Share", exact: true }).count(),
    0,
    "member key delivery does not expose secret share links",
  );
  assert.equal(
    await page
      .locator(
        'a[href*="question_key"],a[href*="content_key"],input[value*="question_key"],input[value*="content_key"]',
      )
      .count(),
    0,
    "review UI must not expose content keys in links",
  );
  await captures("results");
  await page.getByRole("link", { name: "Questions", exact: true }).click();
  await page.getByText(/Questions cannot be changed after/).waitFor();
  assert.equal(
    await page.locator("#edit-review").count(),
    0,
    "published and closed reviews show questions without an editor",
  );
  assert.equal(
    await page.getByText("What should change?", { exact: true }).count(),
    1,
  );
  await captures("review-questions");
  await page.evaluate(async () => {
    const api = await import("/js/app/index.js");
    api.setMockLimits({
      max_questions: 2,
      max_description_bytes: 65536,
      max_question_label_bytes: 2000,
    });
  });
  await page.evaluate(() => {
    location.hash = "#/review/new/edit";
  });
  await page.getByRole("heading", { name: "Create a review" }).waitFor();
  await captures("review-setup");
  assert.equal(
    await page.evaluate(
      async () => (await import("/js/app/index.js")).reviewCreates.length,
    ),
    0,
    "opening the setup must not create a draft",
  );
  assert.equal(
    await page
      .locator('textarea[name="description"]')
      .getAttribute("maxlength"),
    "65536",
  );
  assert.equal(await page.locator("#questions .question").count(), 0);
  // Ordinary words fill in milliseconds; one 65536-character word takes the
  // browser over a second to lay out, which says nothing about the limit.
  await page
    .locator('textarea[name="description"]')
    .fill("word ".repeat(13108).slice(0, 65536));
  assert.equal(
    await page
      .locator('textarea[name="description"]')
      .inputValue()
      .then((value) => value.length),
    65536,
  );
  await page.locator('textarea[name="description"]').fill("");
  // The limit is in bytes: 101 Nepali letters are 303 bytes but only 101
  // UTF-16 units, so maxlength alone would accept them.
  await page.getByLabel("Title").fill("अ".repeat(101));
  assert.match(
    await page.getByLabel("Title").evaluate((input) => input.validationMessage),
    /Title is 303 bytes; the limit is 300/,
  );
  await page.getByLabel("Title").fill("New journey review");
  assert.equal(
    await page.getByLabel("Title").evaluate((input) => input.validity.valid),
    true,
  );
  assert.equal(
    await page.locator('[name="maxResponses"]').getAttribute("max"),
    "100",
    "responses per member stops at the protocol limit",
  );
  await page.getByRole("button", { name: "Add question" }).click();
  assert.equal(await page.locator("#questions .question").count(), 1);
  assert.equal(
    await page.getByRole("button", { name: "Add question" }).isDisabled(),
    false,
  );
  assert.equal(
    await page.locator('[name="qtext"]').first().getAttribute("maxlength"),
    "2000",
  );
  await page.locator('[name="qtext"]').first().fill("What would help?");
  await page.getByRole("button", { name: "Add question" }).click();
  assert.equal(await page.locator("#questions .question").count(), 2);
  assert.equal(
    await page.getByRole("button", { name: "Add question" }).isDisabled(),
    true,
  );
  assert.equal(
    await page
      .locator('[name="qtext"]')
      .last()
      .evaluate(
        (input) => input === document.activeElement && input.labels.length,
      ),
    1,
    "a new question receives focus and has a linked label",
  );
  assert.equal(await requiredLabelsAreMarked(), true);
  // Click the icon itself, which is where pointer users land.
  await page.locator("[data-remove] .icon").last().click();
  assert.equal(await page.locator("#questions .question").count(), 1);
  await page.getByRole("button", { name: "Add question" }).click();
  const choiceType = page.locator('[name="qtype"]').last();
  const choices = page.locator('[name="qoptions"]').last();
  assert.equal(await choices.isVisible(), false, "text questions hide choices");
  await choiceType.selectOption("single");
  await choices.fill("Only one");
  assert.equal(
    await choices.evaluate((input) => input.validationMessage),
    "Add at least two choices, one per line.",
  );
  await choiceType.selectOption("text");
  assert.equal(
    await choices.evaluate((input) => input.validity.valid),
    true,
    "hidden choices do not block submission",
  );
  await page.locator('[name="qtext"]').last().fill("Anything else?");
  await page.locator('[name="maxResponses"]').fill("3");
  await page.locator('[name="opensAt"]').fill("2026-12-15T17:00");
  await page.locator('[name="closesAt"]').fill("2026-12-01T09:00");
  assert.equal(
    await page
      .locator('[name="closesAt"]')
      .evaluate((input) => input.validationMessage),
    "Closing time must be after opening time.",
  );
  await page.locator('[name="opensAt"]').fill("2026-12-01T09:00");
  await page.locator('[name="closesAt"]').fill("2026-12-15T17:00");
  await page
    .locator('textarea[name="description"]')
    .fill(
      "Long feedback context ".repeat(30) +
        "https://example.invalid/" +
        "unbroken-content-".repeat(20),
    );
  await page.evaluate(async () =>
    (await import("/js/app/index.js")).failNextUpdate(),
  );
  await page.getByRole("button", { name: "Create review" }).click();
  await page.getByText(/Could not save the review setup/).waitFor();
  assert.equal(
    await page.locator('[name="qtext"]').first().inputValue(),
    "What would help?",
  );
  assert.equal(await page.locator('[name="maxResponses"]').inputValue(), "3");
  await page.getByRole("button", { name: "Create review" }).click();
  await page.getByRole("heading", { name: "Draft review" }).waitFor();
  const saved = await page.evaluate(async () => {
    const api = await import("/js/app/index.js");
    return { creates: api.reviewCreates, updates: api.reviewUpdates };
  });
  assert.equal(saved.creates.length, 1, "retry must not create another draft");
  assert.equal(saved.updates.length, 2);
  assert.equal(saved.updates[1].title, "New journey review");
  assert.equal(saved.updates[1].maxResponses, 3);
  assert.match(saved.updates[1].description, /^Long feedback context/);
  assert.deepEqual(
    saved.updates[1].questions.map((q) => q.text),
    ["What would help?", "Anything else?"],
  );
  assert.deepEqual(
    saved.updates[1].questions.map((q) => q.options),
    [[], []],
    "text questions never submit leftover choices",
  );
  assert.equal(
    saved.updates[1].opensAt,
    new Date("2026-12-01T09:00").toISOString(),
  );
  assert.equal(
    saved.updates[1].closesAt,
    new Date("2026-12-15T17:00").toISOString(),
  );
  await captures("review-edit");
  assert.equal(
    await page.locator('[name="qtext"]').first().getAttribute("maxlength"),
    "2000",
  );
  await page.locator('[name="qtext"]').first().fill("What would help?");
  await page.getByRole("button", { name: "Preview" }).click();
  await page.getByText("What would help?", { exact: true }).waitFor();
  await page.getByRole("button", { name: "Publish review" }).click();
  await page
    .locator("#review-status")
    .getByText(/Save your draft first/)
    .waitFor();
  assert.equal(
    await page.locator("#toast-region .toast").count(),
    0,
    "a publish precondition is reported next to the button, not as a toast",
  );
  await page.getByRole("button", { name: "Save draft" }).click();
  await page
    .locator("#toast-region")
    .getByText("Review draft saved.")
    .waitFor();
  await page.getByRole("button", { name: "Publish review" }).click();
  await page.locator("#toast-region").getByText("Review published.").waitFor();
  await page.evaluate(() => {
    location.hash = "#/respond/AAAAAAAAAAAAAAAAAAAAAA";
  });
  await page.getByRole("heading", { name: "Demo review" }).waitFor();
  await captures("response-form");
  // "Who can see what?" starts closed, toggles from the keyboard, and shows a
  // visible focus ring.
  const visibility = page.locator("details.disclosure");
  const visibilitySummary = visibility.locator("summary");
  assert.equal(await visibility.evaluate((el) => el.open), false);
  await visibilitySummary.focus();
  // Move by keyboard so the browser treats the focus as keyboard focus.
  await page.keyboard.press("Shift+Tab");
  await page.keyboard.press("Tab");
  assert.equal(
    await page.evaluate(() => document.activeElement?.tagName),
    "SUMMARY",
  );
  assert.notEqual(
    await visibilitySummary.evaluate((el) => getComputedStyle(el).outlineStyle),
    "none",
    "the summary shows a focus ring",
  );
  await page.keyboard.press("Enter");
  assert.equal(await visibility.evaluate((el) => el.open), true);
  await captures("response-form-visibility-open");
  await page.keyboard.press("Space");
  assert.equal(await visibility.evaluate((el) => el.open), false);
  await page.keyboard.press("Space");
  assert.equal(await visibility.evaluate((el) => el.open), true);
  await page.getByText("Review creator:", { exact: true }).waitFor();
  await page.getByText("Server operator:", { exact: true }).waitFor();
  await page.getByText("Keep in mind:", { exact: true }).waitFor();
  await page
    .getByText(
      /network addresses and timing, which can help link your activity to a response/i,
    )
    .waitFor();
  await page.keyboard.press("Enter");
  assert.equal(await visibility.evaluate((el) => el.open), false);
  // An over-long answer is blocked inline, kept intact, and never cut.
  const longAnswer = "界".repeat(6001);
  await page.getByLabel("What should change?").fill(longAnswer);
  await page.getByRole("button", { name: "Send response" }).click();
  await page
    .locator("#respond > .form-error")
    .getByText("Your answers are too long to send.")
    .waitFor();
  assert.equal(
    await page.getByLabel("What should change?").inputValue(),
    longAnswer,
    "the long answer is kept whole",
  );
  assert.equal(
    await page.evaluate(() => document.activeElement?.id),
    "answer-0",
    "focus moves to the longest answer",
  );
  assert.equal(
    await page.getByRole("button", { name: "Send response" }).isEnabled(),
    true,
  );
  await page.getByLabel("What should change?").fill("Clearer guidance");
  assert.equal(await page.locator("#respond > .form-error").textContent(), "");
  await page.getByRole("button", { name: "Send response" }).click();
  await page
    .getByRole("heading", { name: "Response accepted", exact: true })
    .waitFor();
  assert.equal(
    await page.evaluate(() => document.activeElement?.id),
    "receipt-heading",
    "focus moves to the receipt when the form is replaced",
  );
  assert.equal(
    await page
      .getByText("Acceptance date unavailable", { exact: true })
      .count(),
    1,
    "missing acceptance date should appear once without duplicated copy",
  );
  assert.equal(
    await page
      .getByText("Accepted on Acceptance date unavailable", { exact: true })
      .count(),
    0,
    "missing acceptance date should not duplicate the Accepted on label",
  );
  await captures("receipt");
  await page.getByText("Receipt signature verified", { exact: true }).waitFor();
  await page.setViewportSize({ width: 390, height: 844 });
  await page.emulateMedia({ colorScheme: "dark" });
  const routeBeforeSkip = await page.evaluate(() => location.hash);
  const headingBeforeSkip = await page
    .getByRole("heading", { level: 1 })
    .textContent();
  await page.locator(".skip-link").focus();
  await page.locator(".skip-link").press("Enter");
  const skipResult = await page.evaluate(() => ({
    route: location.hash,
    focus: document.activeElement?.id,
    heading:
      document.querySelector(".page-head h1")?.textContent ||
      document.querySelector(".response-card h1")?.textContent,
  }));
  assert.equal(
    skipResult.route,
    routeBeforeSkip,
    "skip navigation changed application route",
  );
  assert.equal(
    skipResult.focus,
    "main-content",
    "skip navigation did not focus main landmark",
  );
  assert.equal(
    await page.evaluate(() => {
      const main = document.querySelector("#main-content");
      return (
        main.matches(":focus-visible") &&
        getComputedStyle(main).boxShadow !== "none"
      );
    }),
    true,
    "skip navigation did not leave a visible focus cue on main content",
  );
  assert.equal(
    skipResult.heading,
    headingBeforeSkip,
    "skip navigation replaced current page",
  );
  for (const width of [1365, 390]) {
    await page.setViewportSize({ width, height: 844 });
    await page.evaluate(() => window.scrollTo(0, 0));
    await page.locator(".skip-link").focus();
    assert.equal(
      await page.evaluate(() => {
        const link = document.querySelector(".skip-link");
        const box = link.getBoundingClientRect();
        return (
          document.elementFromPoint(
            box.left + box.width / 2,
            box.top + box.height / 2,
          ) === link
        );
      }),
      true,
      `focused skip link is hidden behind other content at ${width}px`,
    );
  }

  for (const viewport of [
    { width: 1365, height: 900 },
    { width: 390, height: 844 },
  ]) {
    await page.setViewportSize(viewport);
    const iconColors = {};
    for (const colorScheme of ["light", "dark"]) {
      await page.emulateMedia({ colorScheme });
      const theme = await page.evaluate(() => ({
        scheme: getComputedStyle(document.documentElement).colorScheme,
        background: getComputedStyle(document.documentElement)
          .getPropertyValue("--paper")
          .trim(),
        overflow:
          document.documentElement.scrollWidth >
          document.documentElement.clientWidth,
      }));
      assert.equal(theme.scheme, "light dark");
      assert.equal(
        theme.background,
        colorScheme === "dark" ? "#141318" : "#f4f7f9",
        `${colorScheme} theme missing at ${viewport.width}px`,
      );
      if (colorScheme === "dark")
        assert.equal(
          await page.evaluate(
            () => getComputedStyle(document.body).backgroundColor,
          ),
          "rgb(20, 19, 24)",
          "dark theme background must use charcoal",
        );
      // Icons take the color of their text, so they follow the theme.
      const palette = await page.evaluate(() => ({
        source: [
          getComputedStyle(document.querySelector(".source-link .icon")).color,
          getComputedStyle(document.querySelector(".source-link")).color,
        ],
        navigation: [
          getComputedStyle(document.querySelector(".nav a .icon")).color,
          getComputedStyle(document.querySelector(".nav a")).color,
        ],
      }));
      assert.equal(
        palette.source[0],
        palette.source[1],
        `${colorScheme} source link icon does not follow its text`,
      );
      assert.equal(
        palette.navigation[0],
        palette.navigation[1],
        `${colorScheme} navigation icon does not follow its text`,
      );
      iconColors[colorScheme] = palette.navigation[0];
      assert.equal(
        theme.overflow,
        false,
        `horizontal overflow at ${viewport.width}px`,
      );
      await fullShot(
        page,
        join(artifactDir, `anonce-${viewport.width}-${colorScheme}.png`),
      );
    }
    assert.notEqual(
      iconColors.dark,
      iconColors.light,
      `icon color did not change for dark mode at ${viewport.width}px`,
    );
  }

  const recoveryPage = await context.newPage();
  await recoveryPage.goto(`http://127.0.0.1:${port}/index.html#/recover`);
  await recoveryPage.locator("#email").fill("demo@example.net");
  await recoveryPage.locator("#words").fill("old phrase from user");
  await recoveryPage
    .locator("#password")
    .fill("another correct horse battery staple");
  await recoveryPage.getByRole("button", { name: "Recover account" }).click();
  await recoveryPage
    .getByRole("heading", { name: "Your recovery phrase" })
    .waitFor();
  await verifyRecoveryTools(recoveryPage, expectedPhrase);
  await recoveryPage.locator("#saved").check();
  await recoveryPage
    .getByRole("button", { name: "Continue to Anonce" })
    .click();
  await recoveryPage.getByRole("heading", { name: "Overview" }).waitFor();
  for (const viewport of [
    { width: 1365, height: 900 },
    { width: 390, height: 844 },
  ]) {
    await recoveryPage.setViewportSize(viewport);
    for (const colorScheme of ["light", "dark"]) {
      await recoveryPage.emulateMedia({ colorScheme });
      await recoveryPage.evaluate(() => window.scrollTo(0, 0));
      assert.equal(
        await recoveryPage.evaluate(
          () =>
            document.documentElement.scrollWidth <=
            document.documentElement.clientWidth,
        ),
        true,
        `workspace overflow at ${viewport.width}px`,
      );
      assert.equal(
        await recoveryPage.evaluate(
          () =>
            Math.abs(
              document.querySelector("main").getBoundingClientRect().left -
                document.querySelector(".brand").getBoundingClientRect().left,
            ) < 1,
        ),
        true,
        `workspace main offset suggests phantom sidebar at ${viewport.width}px`,
      );
      await fullShot(
        recoveryPage,
        join(
          artifactDir,
          `anonce-workspace-${viewport.width}-${colorScheme}.png`,
        ),
      );
    }
  }
  await recoveryPage.evaluate(() => {
    location.hash = "#/account";
  });
  await recoveryPage
    .getByRole("heading", { name: "Recovery phrase" })
    .waitFor();
  await captures("account", recoveryPage);
  await recoveryPage
    .locator('input[name="currentPassword"]')
    .last()
    .fill("current password");
  await recoveryPage
    .getByRole("button", { name: "Replace recovery phrase" })
    .click();
  await recoveryPage.getByRole("button", { name: "Copy phrase" }).waitFor();
  assert.ok(
    (await recoveryPage
      .locator("#new-phrase .recovery-actions .icon")
      .count()) >= 2,
    "rotated recovery action icons missing",
  );
  await verifyRecoveryTools(recoveryPage, expectedPhrase);
  const rotateButton = recoveryPage.getByRole("button", {
    name: "Replace recovery phrase",
  });
  // With a new phrase on screen, replacing it again asks before discarding.
  const phraseDialog = recoveryPage.getByRole("dialog", {
    name: "Leave without saving your recovery phrase?",
  });
  await rotateButton.click();
  await phraseDialog.waitFor();
  await phraseDialog
    .getByRole("button", { name: "Keep phrase visible" })
    .click();
  await phraseDialog.waitFor({ state: "detached" });
  assert.equal(
    await recoveryPage.locator("#new-phrase .word").count(),
    12,
    "keeping the phrase leaves it on screen",
  );
  await recoveryPage.waitForFunction(
    () => !document.querySelector("#rotate [type=submit]").disabled,
    null,
    { timeout: 3000 },
  );
  assert.equal(
    await rotateButton.locator(".icon").count(),
    1,
    "the button keeps its icon after the busy state",
  );
  // Leaving the page with an unsaved phrase asks too; Discard moves on.
  await recoveryPage
    .getByRole("link", { name: "Overview", exact: true })
    .click();
  await phraseDialog.waitFor();
  assert.equal(
    await recoveryPage.evaluate(() => location.hash),
    "#/account",
    "the address stays on the phrase page while the visitor decides",
  );
  await recoveryPage.keyboard.press("Escape");
  await phraseDialog.waitFor({ state: "detached" });
  assert.equal(await recoveryPage.locator("#new-phrase .word").count(), 12);
  await recoveryPage
    .getByRole("link", { name: "Overview", exact: true })
    .click();
  await phraseDialog.getByRole("button", { name: "Discard phrase" }).click();
  await recoveryPage.getByRole("heading", { name: "Overview" }).waitFor();
  assert.equal(await recoveryPage.evaluate(() => location.hash), "#/");
  console.log(
    "UI check passed: auth, registration/recovery, org membership and confirm dialog, review create/edit/preview/publish/results, submission/receipt, account rotation, notifications, focus, theme and responsive checks.",
  );
} finally {
  await browser?.close();
  await new Promise((resolveClose, reject) =>
    server.close((error) => (error ? reject(error) : resolveClose())),
  );
}
