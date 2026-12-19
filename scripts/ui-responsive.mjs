// SPDX-License-Identifier: AGPL-3.0-only
// Focused browser check of the page frame (header, organization link, main and
// bottom navigation, footer) at responsive breakpoints. It runs the real
// application from web/ against a minimal stand-in for the API facade.
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { mkdir, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { extname, join, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright";

const root = resolve(fileURLToPath(new URL("../web/", import.meta.url)));
const artifactDir =
  process.env.ANONCE_UI_ARTIFACT_DIR || join(tmpdir(), "anonce-ui");
const widths = [320, 375, 390, 640, 768, 1280, 1365];
const longName =
  "Design workspace with a deliberately long organization name for responsive header checks";
const mime = {
  ".html": "text/html",
  ".css": "text/css",
  ".js": "text/javascript",
  ".woff2": "font/woff2",
  ".svg": "image/svg+xml",
};
let organizationName = longName;
const facade = () => `
export const getSourceURL = () => "https://example.invalid/source";
export const getSession = async () => ({ email: "member.with.a.long.address@example.organization.example", scope: "full" });
export const listOrganizations = async () => ({ items: [{ id: "org", name: ${JSON.stringify(organizationName)}, role: "owner", status: "approved" }] });
export const listReviews = async () => ({ items: [], next: null });
export const listPendingResponses = async () => ({ items: [] });
`;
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
    response.end(facade());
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

await mkdir(artifactDir, { recursive: true });
await new Promise((done) => server.listen(0, "127.0.0.1", done));
const origin = `http://127.0.0.1:${server.address().port}`;
const browser = await chromium.launch({ headless: true });
try {
  const page = await browser.newPage({ colorScheme: "light" });
  const pageErrors = [];
  page.on("pageerror", (error) => pageErrors.push(error.message));

  // The loading screen, before the application starts, must fill the window
  // without creating a scrollbar or tiling its background.
  await page.route("**/js/main.js", (route) =>
    route.fulfill({ contentType: "text/javascript", body: "" }),
  );
  for (const width of [390, 1280]) {
    for (const height of [844, 1100]) {
      await page.setViewportSize({ width, height });
      for (const colorScheme of ["light", "dark"]) {
        await page.emulateMedia({ colorScheme });
        await page.goto(`${origin}/index.html`);
        const loading = await page.evaluate(() => ({
          rootHeight: document.documentElement.getBoundingClientRect().height,
          viewportHeight: document.documentElement.clientHeight,
          scrollHeight: document.documentElement.scrollHeight,
          backgroundRepeat: getComputedStyle(document.body).backgroundRepeat,
          bootCount: document.querySelectorAll("#app .boot").length,
          navCount: document.querySelectorAll(".nav").length,
        }));
        assert.equal(loading.bootCount, 1, "boot markup is present");
        assert.equal(loading.navCount, 0, "loading screen has no navigation");
        assert.ok(
          loading.rootHeight >= loading.viewportHeight,
          `canvas ends before the viewport at ${width}x${height} (${colorScheme})`,
        );
        assert.equal(
          loading.scrollHeight,
          loading.viewportHeight,
          `loading screen scrolls at ${width}x${height} (${colorScheme})`,
        );
        assert.equal(
          loading.backgroundRepeat.split(",")[0].trim(),
          "no-repeat",
          "ambient gradient must not tile",
        );
      }
    }
  }
  await page.unroute("**/js/main.js");

  await page.setViewportSize({ width: 1280, height: 900 });
  // A hash-only change would keep the stub page, so start from a blank one.
  await page.goto("about:blank");
  await page.goto(`${origin}/index.html#/`);
  await page
    .locator(".org-switch")
    .waitFor({ timeout: 5000 })
    .catch((error) => {
      throw new Error(`${error.message}\n${pageErrors.join("\n")}`);
    });
  // Make the page tall enough to scroll, as a long review list would.
  await page.evaluate(() => {
    const filler = document.createElement("div");
    filler.id = "filler";
    filler.style.height = "1600px";
    document.querySelector(".content").appendChild(filler);
  });

  for (const width of widths) {
    await page.setViewportSize({ width, height: 900 });
    for (const colorScheme of ["light", "dark"]) {
      await page.emulateMedia({ colorScheme });
      await page.evaluate(() => scrollTo(0, 0));
      const result = await page.evaluate(() => {
        const links = [...document.querySelectorAll(".nav a")];
        const switcher = document.querySelector(".org-switch");
        const switchBox = switcher.getBoundingClientRect();
        const brand = document.querySelector(".brand").getBoundingClientRect();
        return {
          documentWidth: document.documentElement.scrollWidth,
          linkHeights: links.map((link) =>
            Math.round(link.getBoundingClientRect().height),
          ),
          targets: [...links, switcher].map((node) => {
            const { width, height } = node.getBoundingClientRect();
            return { width, height };
          }),
          labelFits: links.every((l) => l.scrollWidth <= l.clientWidth + 1),
          activeCount: links.filter(
            (l) => l.getAttribute("aria-current") === "page",
          ).length,
          accountName: links
            .find((l) => l.getAttribute("href") === "#/account")
            .getAttribute("aria-label"),
          accountText: links
            .find((l) => l.getAttribute("href") === "#/account")
            .innerText.trim(),
          switchTag: switcher.tagName,
          switchHref: switcher.getAttribute("href"),
          switchName: switcher.querySelector(".org-switch-name").textContent,
          switchLabel: switcher.getAttribute("aria-label"),
          switchLeft: switchBox.left,
          switchWidth: switchBox.width,
          brandLeft: brand.left,
          geometry: links.map((link) => {
            const icon = link.querySelector(".icon").getBoundingClientRect();
            const label = link
              .querySelector(".nav-label")
              .getBoundingClientRect();
            return {
              iconRight: icon.right,
              iconBottom: icon.bottom,
              iconCenter: icon.left + icon.width / 2,
              labelLeft: label.left,
              labelTop: label.top,
              labelCenter: label.left + label.width / 2,
            };
          }),
          header: (() => {
            const bar = document
              .querySelector(".site-header")
              .getBoundingClientRect();
            const main = document.querySelector("main").getBoundingClientRect();
            return {
              left: bar.left,
              right: bar.right,
              mainLeft: main.left,
              overflow:
                document.querySelector(".site-header").scrollWidth >
                document.querySelector(".site-header").clientWidth,
            };
          })(),
        };
      });
      const at = `${width}px (${colorScheme})`;
      assert.equal(result.documentWidth, width, `horizontal overflow at ${at}`);
      assert.equal(
        result.labelFits,
        true,
        `navigation label overflow at ${at}`,
      );
      assert.equal(result.activeCount, 1);
      assert.ok(
        result.targets.every(
          ({ width: w, height }) => w >= 43.5 && height >= 43.5,
        ),
        `navigation or organization target below 44×44 at ${at}`,
      );
      assert.equal(result.accountName, "Account and recovery");
      assert.equal(
        result.accountText,
        width <= 640 ? "Account" : "Account & recovery",
      );
      assert.equal(result.switchTag, "A", "the organization is a link");
      assert.equal(result.switchHref, "#/orgs");
      assert.equal(result.switchName, longName);
      assert.equal(
        result.switchLabel,
        `Current organization: ${longName}. Switch organization`,
      );
      assert.ok(Math.abs(result.header.left) <= 1);
      assert.ok(Math.abs(result.header.right - width) <= 1);
      assert.ok(
        Math.abs(result.brandLeft - result.header.mainLeft) <= 1,
        `header content is misaligned with the page at ${at}`,
      );
      assert.equal(result.header.overflow, false, `header overflow at ${at}`);

      if (width <= 640) {
        // The organization fills its own row between the page gutters.
        assert.ok(
          Math.abs(result.switchLeft - result.brandLeft) <= 1 &&
            Math.abs(result.switchWidth - (width - 2 * result.brandLeft)) <= 1,
          `organization link does not fill the content width at ${at}`,
        );
        const nav = await page.locator(".nav").evaluate((node) => ({
          position: getComputedStyle(node).position,
          bottom: node.getBoundingClientRect().bottom,
          height: innerHeight,
        }));
        assert.equal(nav.position, "fixed");
        assert.ok(
          Math.abs(nav.bottom - nav.height) <= 1,
          `bottom bar moved at ${at}`,
        );
        assert.equal(
          new Set(result.linkHeights).size,
          1,
          `uneven tiles at ${at}`,
        );
        for (const g of result.geometry) {
          assert.ok(
            Math.abs(g.iconCenter - g.labelCenter) <= 1,
            `icon and label not centered at ${at}`,
          );
          assert.ok(
            g.labelTop > g.iconBottom,
            `label does not follow icon at ${at}`,
          );
        }
        // Scrolled to the end, the footer is clear of the bottom bar.
        await page.evaluate(() =>
          scrollTo(0, document.documentElement.scrollHeight),
        );
        assert.ok(
          await page.evaluate(
            () =>
              document.querySelector(".site-footer").getBoundingClientRect()
                .bottom -
                1 <=
              document.querySelector(".nav").getBoundingClientRect().top,
          ),
          `footer is under the bottom bar at ${at}`,
        );
        assert.equal(
          await page
            .locator(".site-header")
            .evaluate((h) => getComputedStyle(h).position),
          "static",
        );
      } else {
        if (width > 900)
          assert.equal(
            new Set(result.linkHeights).size,
            1,
            `uneven tiles at ${at}`,
          );
        for (const { iconRight, labelLeft } of result.geometry)
          assert.ok(
            labelLeft - iconRight >= 10,
            `icon/text gap below 10px at ${at}`,
          );
        assert.equal(
          await page
            .locator(".site-header")
            .evaluate((h) => getComputedStyle(h).position),
          "sticky",
        );
        await page.evaluate(() => scrollTo(0, 300));
        assert.ok(
          await page
            .locator(".site-header")
            .evaluate((h) => h.getBoundingClientRect().top >= -1),
          `sticky header lost after scroll at ${at}`,
        );
        // Scrolled content passes under the bar to both window edges.
        assert.ok(
          await page.evaluate(() => {
            const bar = document.querySelector(".site-header");
            const y = bar.getBoundingClientRect().height / 2;
            return [1, innerWidth / 2, innerWidth - 2].every(
              (x) =>
                document.elementFromPoint(x, y)?.closest(".site-header") ===
                bar,
            );
          }),
          `sticky header does not cover the window width at ${at}`,
        );
      }

      // A notification never covers the header, the organization or the
      // main navigation.
      await page.evaluate(() => scrollTo(0, 0));
      await page.evaluate(async () =>
        (await import("/js/ui/components/toast.js")).toast(
          "Review published.",
          "success",
        ),
      );
      const covered = await page.evaluate(() => {
        const toast = document.querySelector(".toast").getBoundingClientRect();
        return [
          ...document.querySelectorAll(
            ".brand, .org-switch, .header-account, .nav a",
          ),
        ]
          .filter((node) => {
            const box = node.getBoundingClientRect();
            return (
              box.width &&
              box.left < toast.right &&
              box.right > toast.left &&
              box.top < toast.bottom &&
              box.bottom > toast.top
            );
          })
          .map((node) => node.className || node.tagName);
      });
      assert.deepEqual(
        covered,
        [],
        `toast covers ${covered.join(", ")} at ${at}`,
      );
      await page.evaluate(() =>
        Promise.all(document.getAnimations().map((a) => a.finished)),
      );
      if (width === 390 || width === 1365)
        await page.screenshot({
          path: `${artifactDir}/frame-toast-${width}-${colorScheme}.png`,
        });
      await page.evaluate(() =>
        document.querySelector(".toast .icon-button").click(),
      );
      await page.evaluate(() => scrollTo(0, 0));
      await page.evaluate(() =>
        Promise.all(document.getAnimations().map((a) => a.finished)),
      );
      if (width === 320 || width === 1280)
        await page.screenshot({
          path: `${artifactDir}/navigation-${width}-${colorScheme}.png`,
        });
    }
  }

  // Notifications reserve room at the end of the page and the window keeps
  // focused controls clear of them, for one to three stacked notices.
  await page.evaluate(() => {
    document.querySelector("#filler")?.remove();
    const tail = document.createElement("div");
    tail.id = "tail";
    tail.style.paddingTop = "1400px";
    tail.innerHTML =
      '<button class="button" id="last-action" type="button">Last action</button>';
    document.querySelector(".content").appendChild(tail);
  });
  const longNotice =
    "Something went wrong while saving your changes. Check your connection and try again in a moment.";
  for (const viewport of [
    { width: 320, height: 720 },
    { width: 390, height: 844 },
    { width: 1365, height: 900 },
  ])
    for (const colorScheme of ["light", "dark"])
      for (const count of [1, 2, 3]) {
        await page.setViewportSize(viewport);
        await page.emulateMedia({ colorScheme });
        const at = `${viewport.width}px, ${count} notices (${colorScheme})`;
        await page.evaluate(
          async ([message, total]) => {
            const { toast } = await import("/js/ui/components/toast.js");
            for (let i = 0; i < total; i++) toast(`${message} (${i + 1})`);
          },
          [longNotice, count],
        );
        const obscured = () =>
          page.evaluate(() => {
            const target = document
              .querySelector("#last-action")
              .getBoundingClientRect();
            const covers = [
              ...document.querySelectorAll(".toast"),
              ...document.querySelectorAll(".nav"),
            ].filter((node) => {
              const box = node.getBoundingClientRect();
              return (
                box.left < target.right &&
                box.right > target.left &&
                box.top < target.bottom &&
                box.bottom > target.top
              );
            });
            return {
              covered: covers.length,
              visible: target.top >= 0 && target.bottom <= innerHeight,
            };
          });
        // At the end of the page the notices sit below the footer, not on it,
        // and the last action can be scrolled to a place nothing covers.
        await page.evaluate(() =>
          scrollTo(0, document.documentElement.scrollHeight),
        );
        assert.ok(
          await page.evaluate(() => {
            const footer = document
              .querySelector(".site-footer")
              .getBoundingClientRect();
            return [...document.querySelectorAll(".toast")].every(
              (toast) => toast.getBoundingClientRect().top >= footer.bottom - 1,
            );
          }),
          `notices cover the footer at the end of the page at ${at}`,
        );
        await page
          .locator("#last-action")
          .evaluate((node) => node.scrollIntoView({ block: "center" }));
        assert.deepEqual(
          await obscured(),
          { covered: 0, visible: true },
          `the last action cannot be scrolled clear at ${at}`,
        );
        // A control reached by keyboard is scrolled clear too.
        await page.evaluate(() => scrollTo(0, 0));
        await page.locator("#last-action").blur();
        await page.locator("#last-action").focus();
        assert.deepEqual(
          await obscured(),
          { covered: 0, visible: true },
          `a focused control is obscured at ${at}`,
        );
        await page.evaluate(() =>
          Promise.all(document.getAnimations().map((a) => a.finished)),
        );
        if (count === 3 && colorScheme === "light" && viewport.width !== 320)
          await page.screenshot({
            path: `${artifactDir}/toast-reserve-${viewport.width}.png`,
          });
        await page.evaluate(() => {
          document.querySelectorAll(".toast").forEach((t) => t.remove());
        });
      }
  await page.evaluate(() => document.querySelector("#tail")?.remove());

  // A short organization name keeps the same row and target size.
  await page.setViewportSize({ width: 390, height: 900 });
  await page
    .locator(".org-switch-name")
    .evaluate((node) => (node.textContent = "Mandip"));
  await page.screenshot({ path: `${artifactDir}/org-switch-390-short.png` });

  await page.setViewportSize({ width: 320, height: 256 });
  const shortViewport = await page.evaluate(() => ({
    width: document.documentElement.scrollWidth,
    viewport: document.documentElement.clientWidth,
    navTargets: [...document.querySelectorAll(".nav a")].map((link) => {
      const { width, height } = link.getBoundingClientRect();
      return { width, height };
    }),
  }));
  assert.equal(
    shortViewport.width,
    shortViewport.viewport,
    "horizontal overflow at 320×256",
  );
  assert.ok(
    shortViewport.navTargets.every(
      ({ width, height }) => width >= 43.5 && height >= 43.5,
    ),
    "navigation target below 44×44 CSS pixels at short viewport",
  );
  assert.deepEqual(pageErrors, [], "the page raised errors");
  console.log("UI responsive check passed.");
} finally {
  await browser.close();
  await new Promise((done) => server.close(done));
}
