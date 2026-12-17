// SPDX-License-Identifier: AGPL-3.0-only
import test from "node:test";
import assert from "node:assert/strict";
import { allSource, html, read, sourceOf, styles } from "./helpers.mjs";

const LINKED = [
  "styles/tokens.css",
  "styles/base.css",
  "styles/header.css",
  "styles/layout.css",
  "styles/cards.css",
  "styles/components.css",
  "styles/forms.css",
  "styles/lists.css",
  "styles/questions.css",
  "styles/account.css",
  "styles/states.css",
  "styles/feedback.css",
  "styles/focus.css",
  "styles/forced-colors.css",
];

test("stylesheets are linked separately in cascade order, one file per concern", () => {
  const links = [
    ...html.matchAll(/<link\s+rel="stylesheet"\s+href="\.\/(styles\/[^"]+)"/g),
  ].map((match) => match[1]);
  assert.deepEqual(links, LINKED);
  assert.doesNotMatch(styles, /@import/);
  assert.match(html, /<script type="module" src="\.\/js\/main\.js">/);
});

test("the font is referenced relative to the stylesheet directory", () => {
  assert.match(
    read("styles/tokens.css"),
    /url\("\.\.\/assets\/geist-variable\.woff2"\)/,
  );
  assert.doesNotMatch(styles, /url\("\.\/assets/);
});

test("the page needs no inline styles, remote resources or image filters", () => {
  // The Content-Security-Policy allows only same-origin styles and images.
  assert.doesNotMatch(html, /\sstyle=/);
  assert.doesNotMatch(styles, /https?:\/\//);
  assert.doesNotMatch(styles, /url\(["']?data:/);
  // Icons are drawn from the sprite in currentColor, never recolored by
  // guessed filter chains.
  assert.doesNotMatch(styles, /filter\s*:/);
  assert.doesNotMatch(styles, /-icon-filter/);
});

test("!important is reserved for the [hidden] attribute", () => {
  const uses = styles.match(/[^{};]*!important/g) || [];
  assert.equal(uses.length, 1);
  assert.match(uses[0], /display: none !important/);
  assert.match(
    read("styles/base.css"),
    /\[hidden\]\s*\{\s*display:\s*none !important;?\s*\}/,
  );
});

test("each component is defined once, with its responsive rules beside it", () => {
  // Breakpoints live inside the file of the component they adapt. A catch-all
  // responsive sheet would be an override layer fighting earlier rules.
  assert.doesNotMatch(html, /responsive\.css/);
  const topLevelRule = (selector) =>
    new RegExp(`^${selector.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")} \\{`, "gm");
  const definitions = (selector) =>
    (styles.match(topLevelRule(selector)) || []).length;
  for (const selector of [
    ".button",
    ".card",
    ".callout",
    ".field",
    ".select",
    ".toast",
    ".dialog",
    ".org-switch",
    ".nav",
    ".member-row",
    ".review-row",
    ".stat-grid",
  ])
    assert.equal(definitions(selector), 1, `${selector} is defined once`);
  const media = [...styles.matchAll(/@media\s*\(([^)]*)\)/g)].map((m) => m[1]);
  const widths = new Set(
    media.filter((m) => m.includes("max-width")).map((m) => m.trim()),
  );
  assert.deepEqual(
    [...widths].sort(),
    ["max-width: 640px", "max-width: 900px"],
    "two breakpoints, shared by every component",
  );
});

test("page and section headings have deliberate breathing room", () => {
  assert.match(
    styles,
    /\.subtitle \{[^}]*margin: var\(--space-3\) 0 0;/,
    "a subtitle sits one step below its heading",
  );
  assert.match(
    styles,
    /\.content \{[^}]*flex-direction: column;[^}]*gap: var\(--section-gap\)/,
    "sections are spaced by one token, not by per-section margins",
  );
  assert.match(styles, /--section-gap:\s*var\(--space-8\)/);
  assert.match(
    styles,
    /@media\s*\(max-width:\s*640px\)\s*\{\s*:root\s*\{[^}]*--section-gap:\s*var\(--space-6\)/,
  );
});

test("pages use three content widths from tokens", () => {
  assert.match(styles, /--width-narrow:\s*460px/);
  assert.match(styles, /--width-form:\s*760px/);
  assert.match(styles, /--width-wide:\s*1000px/);
  assert.match(styles, /\.content-form \{\s*max-width: var\(--width-form\)/);
  assert.match(
    styles,
    /\.content-narrow \{\s*max-width: var\(--width-narrow\)/,
  );
  // Every screen picks one: auth and invitations are narrow, forms and review
  // pages share the form width, lists use the default wide column.
  assert.match(sourceOf("views/auth.js"), /"narrow"/);
  assert.match(sourceOf("views/organizations.js"), /"narrow"/);
  for (const view of ["account", "respond", "review-detail", "review-editor"])
    assert.match(sourceOf(`views/${view}.js`), /"form"/, view);
  // No component sets its own page width.
  assert.doesNotMatch(
    styles,
    /\.(response-card|auth-card|form-card)\s*\{[^}]*max-width/,
  );
});

test("workspace navigation has responsive app navigation styles", () => {
  assert.match(
    styles,
    /@media\s*\(max-width:\s*640px\)[\s\S]*?\.nav \{\s*position: fixed;[\s\S]*?grid-auto-flow: column;\s*grid-auto-columns: minmax\(0, 1fr\)/,
  );
  assert.match(
    styles,
    /\.nav a\.active \{\s*background: var\(--tint\);\s*color: var\(--blue\);?\s*\}/,
  );
  assert.match(styles, /\.site-header \{\s*position: sticky;\s*top: 0/);
  assert.match(styles, /inset: auto 0 0/);
  assert.match(styles, /env\(safe-area-inset-bottom\)/);
});

test("the bottom bar height is one token that also clears content and notices", () => {
  assert.match(styles, /--nav-height:\s*64px/);
  assert.match(
    styles,
    /:root:has\(body\.has-nav\) \{\s*--nav-clearance: calc\(var\(--nav-height\) \+ env\(safe-area-inset-bottom\)\)/,
  );
  assert.match(styles, /\.nav \{[^}]*height: var\(--nav-clearance\)/);
  assert.match(
    styles,
    /\.shell \{[^}]*padding-bottom: var\(--nav-clearance\)/,
    "the footer sits above the bottom bar",
  );
  assert.match(
    styles,
    /\.toast-region \{[^}]*--inset: calc\(var\(--nav-clearance\) \+ var\(--space-4\)\);[^}]*position: sticky;[^}]*bottom: var\(--inset\);[^}]*margin-bottom: var\(--inset\)/,
    "notices stick to the bottom edge above the bottom bar and take room at the page end",
  );
  assert.match(styles, /\.toast-region:empty \{\s*display: none/);
  // A focused control is scrolled clear of the bar and of up to three notices.
  assert.match(
    styles,
    /scroll-padding-bottom: calc\(\s*var\(--nav-clearance\) \+ var\(--toast-count\) \*\s*\(var\(--toast-slot\) \+ var\(--space-3\)\)/,
  );
  for (const count of [1, 2, 3])
    assert.match(
      styles,
      new RegExp(
        `:root:has\\(\\.toast-region > \\.toast(:nth-child\\(${count}\\))?\\) \\{\\s*--toast-count: ${count}`,
      ),
    );
});

test("the organization in the header is a link styled as a control", () => {
  const frame = sourceOf("components/frame.js");
  assert.match(frame, /<a class="org-switch" href="#\/orgs"/);
  assert.doesNotMatch(frame, /workspace-label/);
  assert.match(
    styles,
    /\.org-switch:hover,\s*\.org-switch\[aria-current="page"\]/,
  );
  assert.match(
    styles,
    /\.org-switch \{[^}]*min-height: var\(--target-size\)[^}]*border: 1px solid var\(--control-line\)/,
  );
});

test("shared spacing tokens drive cards, forms, fields, and responsive layouts", () => {
  for (const token of [
    "--space-2",
    "--space-3",
    "--space-4",
    "--space-5",
    "--space-6",
  ]) {
    assert.match(
      styles,
      new RegExp(`\\bvar\\(${token}\\)`),
      `${token} must be used`,
    );
  }
  assert.match(styles, /\.card \{[^}]*padding: var\(--card-padding\)/);
  assert.match(styles, /--card-padding:\s*var\(--space-6\)/);
  assert.match(
    styles,
    /@media\s*\(max-width:\s*640px\)\s*\{\s*:root\s*\{[^}]*--card-padding:\s*var\(--space-5\)/,
  );
  assert.match(styles, /\.field \{[^}]*gap: var\(--space-2\)/);
  assert.match(styles, /--radius-control:\s*10px/);
  assert.match(styles, /--radius-card:\s*16px/);
});

test("skip navigation retains a visible focus cue on the main content", () => {
  assert.match(
    styles,
    /\.main:focus-visible\s*\{\s*box-shadow:\s*inset 0 3px var\(--blue\);?\s*\}/,
  );
});

test("required fields use a danger-colored marker", () => {
  assert.match(styles, /\.required-indicator\s*\{\s*color:\s*var\(--danger\)/);
});

test("browser theme metadata follows light and dark system preference", () => {
  assert.match(
    html,
    /theme-color"\s+content="#f4f7f9"\s+media="\(prefers-color-scheme: light\)"/,
  );
  assert.match(
    html,
    /theme-color"\s+content="#141318"\s+media="\(prefers-color-scheme: dark\)"/,
  );
});

test("button variants set one set of properties so disabled overrides all", () => {
  for (const variant of ["secondary", "ghost", "danger", "danger-outline"])
    assert.match(
      styles,
      new RegExp(`\\.button\\.${variant} \\{[^}]*background:[^}]*color:`),
      variant,
    );
  // Hover never applies to a disabled button, whatever its variant.
  assert.doesNotMatch(styles, /\.button(\.[a-z-]+)?:hover \{/);
  assert.match(styles, /\.button:disabled \{[^}]*background: var\(--soft\)/);
  assert.match(
    styles,
    /\.button\.small \{\s*--icon-size: var\(--icon-size-small\)/,
  );
});

test("icons are sized and colored by the text around them", () => {
  assert.match(
    styles,
    /\.icon \{\s*display: inline-block;\s*width: var\(--icon-size\);\s*height: var\(--icon-size\)/,
  );
  assert.doesNotMatch(styles, /\.icon-failed/);
  // Colors come from currentColor in the sprite; components only choose the
  // text color of the element that holds the icon.
  assert.match(read("assets/icons.svg"), /stroke="currentColor"/);
});

test("organization rows give the current organization a badge and the rest a button", () => {
  const organizations = sourceOf("views/organizations.js");
  assert.match(organizations, /if \(current\) return statusBadge\("current"\)/);
  assert.match(
    organizations,
    /actionButton\(\s*"switchOrganization",\s*"Switch",[\s\S]*?"secondary small"/,
  );
  assert.match(organizations, /<ul class="card card-list" role="list">/);
  assert.match(
    styles,
    /\.org-row\.is-current \{[^}]*box-shadow: inset 3px 0 var\(--blue\)/,
  );
  assert.match(
    styles,
    /\.card-list > li \+ li \{\s*border-top: 1px solid var\(--line\)/,
  );
  assert.match(
    styles,
    /\.org-row \{[^}]*grid-template-columns: auto minmax\(0, 1fr\) auto/,
  );
});

test("member rows reflow in two steps and never repeat field labels", () => {
  const members = sourceOf("views/members.js");
  assert.doesNotMatch(members, /data-label=/);
  // Medium windows: the address on its own line, then role, status, actions.
  assert.match(
    styles,
    /@media\s*\(max-width:\s*900px\)\s*\{\s*\.member-row \{[^}]*grid-template-areas:\s*"email email email"\s*"role status actions"/,
  );
  // Compact windows: the address has the whole row; status follows (with a
  // plain-text role), and an editable role shares the last row with the
  // actions, so the buttons sit side by side.
  assert.match(
    styles,
    /@media\s*\(max-width:\s*640px\)[\s\S]*?\.member-row \{[^}]*grid-template-areas:\s*"email email"\s*"status role"\s*"actions actions"[\s\S]*?\.member-row\.has-role-control \{\s*grid-template-areas:\s*"email email"\s*"status status"\s*"role actions"/,
  );
  assert.match(
    members,
    /member-row\$\{editableRole \? " has-role-control" : ""\}/,
  );
});

test("headings carry no icon and every section spaces its heading the same way", () => {
  assert.match(
    sourceOf("components/icons.js"),
    /Headings, statistic labels and form\s*\/\/\s*section titles carry no icon/,
  );
  // No section title, stat label or form section head draws an icon.
  assert.doesNotMatch(allSource, /class="section-title"[^>]*>\$\{icon\(/);
  assert.doesNotMatch(allSource, /sectionTitle\("\w+", /);
  assert.doesNotMatch(sourceOf("components/cards.js"), /stat-label">\$\{icon/);
  assert.doesNotMatch(allSource, /form-section-head/);
  // One gap between a heading and what it introduces, from one token.
  assert.match(styles, /--stack-gap:\s*var\(--space-4\)/);
  for (const selector of [".page-section", ".card-stack", ".form-section"])
    assert.match(
      styles,
      new RegExp(`\\${selector} \\{[^}]*gap: var\\(--stack-gap\\)`),
      selector,
    );
  assert.match(styles, /\.stack:empty \{\s*display: none/);
  // Every form section starts with a section head and keeps its fields in one
  // group, so head-to-field spacing is the shared gap.
  const editor = sourceOf("views/review-editor.js");
  assert.equal(
    (
      editor.match(
        /<section class="card form-section"><div class="section-head">/g,
      ) || []
    ).length,
    2,
  );
  assert.match(
    sourceOf("components/question-editor.js"),
    /<section class="card form-section"><div class="section-head">/,
  );
});

test("meta items are separated by spacing, never by a separator that can be orphaned", () => {
  assert.doesNotMatch(styles, /content:\s*"·"/);
  assert.match(
    styles,
    /\.review-info \.review-meta \{[^}]*gap: var\(--space-1\) var\(--space-3\)/,
  );
});

test("select carets, the disclosure marker and password toggles are real icons", () => {
  assert.match(styles, /\.select select \{[^}]*appearance: none/);
  assert.match(styles, /\.select > \.icon \{[^}]*pointer-events: none/);
  assert.match(
    styles,
    /\.disclosure summary::-webkit-details-marker \{\s*display: none/,
  );
  assert.doesNotMatch(styles, /summary::before/);
  assert.match(
    styles,
    /\.disclosure\[open\] \.disclosure-chevron \{\s*transform: rotate\(180deg\)/,
  );
  assert.match(
    styles,
    /\.password-field \.icon-button \{[^}]*position: absolute/,
  );
});

test("the skip link stacks above the sticky header and mobile navigation", () => {
  const layer = (name) =>
    Number(styles.match(new RegExp(`--layer-${name}:\\s*(\\d+)`))?.[1]);
  assert.ok(layer("skip-link") > layer("toast"));
  assert.ok(layer("toast") > layer("nav"));
  assert.ok(layer("nav") > layer("header"));
  assert.match(
    styles,
    /\.skip-link\s*\{[^}]*z-index:\s*var\(--layer-skip-link\)/,
  );
});

test("forced colors keeps surfaces and controls outlined", () => {
  const forced = read("styles/forced-colors.css");
  for (const selector of [".button", ".card", ".dialog", ".toast", ".callout"])
    assert.ok(forced.includes(selector), selector);
  assert.match(forced, /@media \(forced-colors: active\)/);
});

test("reduced motion removes animation and transitions", () => {
  for (const file of ["focus", "feedback", "states"])
    assert.match(
      read(`styles/${file}.css`),
      /@media \(prefers-reduced-motion: no-preference\)/,
      file,
    );
  assert.doesNotMatch(
    styles.replace(
      /@media \(prefers-reduced-motion: no-preference\) \{[\s\S]*?\n\}\n/g,
      "",
    ),
    /(^|\n)\s*(animation|transition)\s*:/,
    "motion is declared only where the visitor allows it",
  );
});

// Contrast of the paired colors the interface relies on, in both themes.
function luminance(hex) {
  const digits = hex.replace("#", "");
  const full =
    digits.length === 3
      ? [...digits].map((digit) => digit + digit).join("")
      : digits;
  const channels = full
    .match(/../g)
    .map((pair) => parseInt(pair, 16) / 255)
    .map((v) => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4));
  return 0.2126 * channels[0] + 0.7152 * channels[1] + 0.0722 * channels[2];
}
const contrast = (a, b) => {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
};
function themeTokens() {
  const tokens = read("styles/tokens.css");
  const light = Object.fromEntries(
    [
      ...tokens
        .split("@media (prefers-color-scheme: dark)")[0]
        .matchAll(/--([\w-]+):\s*(#[0-9a-f]{6}|#[0-9a-f]{3})\b/gi),
    ].map((m) => [m[1], m[2]]),
  );
  const darkBlock = tokens.split("@media (prefers-color-scheme: dark)")[1];
  const dark = {
    ...light,
    ...Object.fromEntries(
      [
        ...darkBlock.matchAll(/--([\w-]+):\s*(#[0-9a-f]{6}|#[0-9a-f]{3})\b/gi),
      ].map((m) => [m[1], m[2]]),
    ),
  };
  return { light, dark };
}

test("danger, status and button color pairs meet WCAG AA in both themes", () => {
  const { light, dark } = themeTokens();
  for (const [name, t] of [
    ["light", light],
    ["dark", dark],
  ]) {
    const pairs = [
      ["danger-solid-ink", "danger-solid"],
      ["danger-solid-ink", "danger-solid-hover"],
      ["button-ink", "blue"],
      ["button-ink", "blue-hover"],
      ["danger", "surface"],
      ["danger", "status-danger-bg"],
      ["blue", "tint"],
      ["ink", "surface"],
      ["muted", "surface"],
      ["muted", "paper"],
      ["muted", "soft"],
      ["blue", "surface"],
      ["ink", "tint"],
      ["ink", "soft"],
      ["ink", "status-positive-bg"],
      ["ink", "status-warning-bg"],
      ["ink", "status-danger-bg"],
      ["muted", "status-positive-bg"],
      ["status-positive-ink", "status-positive-bg"],
      ["status-warning-ink", "status-warning-bg"],
      ["status-danger-ink", "status-danger-bg"],
      ["status-closed-ink", "status-closed-bg"],
    ];
    for (const [foreground, background] of pairs)
      assert.ok(
        contrast(t[foreground], t[background]) >= 4.5,
        `${name}: ${foreground} on ${background} is ${contrast(t[foreground], t[background]).toFixed(2)}:1`,
      );
    // Control borders must be visible against what they sit on (3:1).
    for (const surface of ["surface", "paper"])
      assert.ok(
        contrast(t["control-line"], t[surface]) >= 3,
        `${name}: control-line on ${surface}`,
      );
  }
});
