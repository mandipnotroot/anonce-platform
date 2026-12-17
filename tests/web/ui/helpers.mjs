// SPDX-License-Identifier: AGPL-3.0-only
// Test helpers: bundle a real UI module with esbuild and run it in a vm
// context, replacing the modules it imports with stubs that delegate to
// globals supplied by the test.
import { build } from "esbuild";
import vm from "node:vm";
import { readFileSync, readdirSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

export const webDir = fileURLToPath(new URL("../../../web/", import.meta.url));
export const uiDir = join(webDir, "js/ui");

export const read = (relative) => readFileSync(join(webDir, relative), "utf8");
// Source of a module under web/js/ui.
export const sourceOf = (relative) => read(`js/ui/${relative}`);
export const html = read("index.html");
// The stylesheets as the page cascades them: index.html link order.
export const styles = [
  ...html.matchAll(/<link\s+rel="stylesheet"\s+href="\.\/([^"]+)"/g),
]
  .map((match) => read(match[1]))
  .join("\n");

function listSources(directory) {
  return readdirSync(directory, { withFileTypes: true }).flatMap((entry) =>
    entry.isDirectory()
      ? listSources(join(directory, entry.name))
      : entry.name.endsWith(".js")
        ? [join(directory, entry.name)]
        : [],
  );
}
// Every module under web/js/ui concatenated, for source-level assertions.
export const allSource = listSources(uiDir)
  .map((file) => readFileSync(file, "utf8"))
  .join("\n");
export const mainSource = read("js/main.js");

// Names each module is imported for, so a stub can export exactly those.
function importedNames() {
  const needed = new Map();
  const add = (target, name) => {
    if (!needed.has(target)) needed.set(target, new Set());
    needed.get(target).add(name);
  };
  for (const file of [...listSources(uiDir), join(webDir, "js/main.js")]) {
    const text = readFileSync(file, "utf8");
    for (const match of text.matchAll(
      /import\s*\{([^}]*)\}\s*from\s*"(\.[^"]+)"/g,
    )) {
      const target = resolve(dirname(file), match[2]);
      for (const part of match[1].split(","))
        if (part.trim()) add(target, part.trim().split(/\s+as\s+/)[0]);
    }
    for (const match of text.matchAll(
      /import\s*\*\s*as\s+(\w+)\s+from\s*"(\.[^"]+)"/g,
    )) {
      const target = resolve(dirname(file), match[2]);
      for (const use of text.matchAll(
        new RegExp(`\\b${match[1]}\\.(\\w+)`, "g"),
      ))
        add(target, use[1]);
    }
  }
  return needed;
}
const EAGER_VALUES = new Set(["state", "root"]);
function stubSource(names, isFacade) {
  return [...names]
    .map((name) => {
      const global = isFacade
        ? `globalThis.api?.${name}`
        : `globalThis.${name}`;
      const call = isFacade ? `globalThis.api.${name}` : `globalThis.${name}`;
      return EAGER_VALUES.has(name) || /^[A-Z0-9_]+$/.test(name)
        ? `export const ${name} = ${global};`
        : `export const ${name} = (...args) => ${call}(...args);`;
    })
    .join("\n");
}

// Load web/js/ui/<relative> in a fresh vm context. Imports are stubs that
// delegate to `globals` (the facade to `globals.api`), except modules listed
// in `real`, which are bundled for real (paths relative to web/js/ui).
export async function loadModule(relative, { globals = {}, real = [] } = {}) {
  const entry = join(uiDir, relative);
  const needed = importedNames();
  const realPaths = real.map((name) => join(uiDir, name));
  const result = await build({
    entryPoints: [entry],
    bundle: true,
    write: false,
    format: "iife",
    globalName: "__module",
    platform: "browser",
    target: "esnext",
    logLevel: "silent",
    plugins: [
      {
        name: "ui-stubs",
        setup(b) {
          b.onResolve({ filter: /^\./ }, (args) => {
            const target = resolve(args.resolveDir, args.path);
            return realPaths.includes(target)
              ? { path: target }
              : { path: target, namespace: "stub" };
          });
          b.onLoad({ filter: /.*/, namespace: "stub" }, (args) => ({
            contents: stubSource(
              needed.get(args.path) || new Set(),
              args.path.endsWith("/app/index.js"),
            ),
            loader: "js",
          }));
        },
      },
    ],
  });
  const context = {
    TextEncoder,
    URLSearchParams,
    console,
    queueMicrotask,
    ...globals,
  };
  return vm.runInNewContext(`${result.outputFiles[0].text}\n__module`, context);
}

// Plain data from another realm, for deep equality against local literals.
export const plain = (value) => JSON.parse(JSON.stringify(value));

export function deferred() {
  let resolvePromise, rejectPromise;
  const promise = new Promise((yes, no) => {
    resolvePromise = yes;
    rejectPromise = no;
  });
  return { promise, resolve: resolvePromise, reject: rejectPromise };
}

// A minimal stand-in for a labelled button: its text lives in a
// .button-label element, and the icon is never touched by label changes.
export function fakeButton(text) {
  const label = { textContent: text };
  return {
    disabled: false,
    isConnected: true,
    label,
    querySelector: (selector) => (selector === ".button-label" ? label : null),
    get textContent() {
      return label.textContent;
    },
    set textContent(value) {
      label.textContent = value;
    },
    focus() {
      this.focused = true;
    },
  };
}

// The real markup helpers (icons, buttons, cards, callouts), for tests whose
// subject is a view and not the helpers themselves. Spread it into `globals`
// before the test's own fakes.
const iconModule = await loadModule("components/icons.js", {
  real: ["format.js"],
});
const cardsModule = await loadModule("components/cards.js", {
  real: ["format.js"],
  globals: {
    icon: iconModule.icon,
    retryButton: iconModule.retryButton,
  },
});
export const markup = {
  icon: iconModule.icon,
  actionButton: iconModule.actionButton,
  submitButton: iconModule.submitButton,
  linkButton: iconModule.linkButton,
  iconButton: iconModule.iconButton,
  retryButton: iconModule.retryButton,
  lockControl: iconModule.lockControl,
  setButtonText: iconModule.setButtonText,
  callout: cardsModule.callout,
  emptyCard: cardsModule.emptyCard,
  errorCard: cardsModule.errorCard,
  loadingCard: cardsModule.loadingCard,
  statCard: cardsModule.statCard,
  statusBadge: cardsModule.statusBadge,
};
