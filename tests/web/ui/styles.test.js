// SPDX-License-Identifier: AGPL-3.0-only
import test from "node:test";
import assert from "node:assert/strict";
import { html, read, sourceOf, styles } from "./helpers.mjs";

test("stylesheets are linked separately in the original cascade order", () => {
  const links = [
    ...html.matchAll(/<link\s+rel="stylesheet"\s+href="\.\/(styles\/[^"]+)"/g),
  ].map((match) => match[1]);
  assert.deepEqual(links, [
    "styles/tokens.css",
    "styles/base.css",
    "styles/header.css",
    "styles/layout.css",
    "styles/cards.css",
    "styles/components.css",
    "styles/lists.css",
    "styles/states.css",
    "styles/forms.css",
    "styles/questions.css",
    "styles/account.css",
    "styles/members.css",
    "styles/feedback.css",
    "styles/focus.css",
    "styles/responsive.css",
    "styles/forced-colors.css",
  ]);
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

test("page and section headings have deliberate breathing room", () => {
  assert.match(
    styles,
    /\.page-head h1 \+ \.subtitle,[\s\S]*?margin-top: var\(--space-3\);/,
  );
  assert.match(
    styles,
    /\.section-row \{[\s\S]*?margin: var\(--space-10\) 0 var\(--space-4\);/,
  );
  assert.match(
    styles,
    /\.auth-card > h1 \+ p \{[\s\S]*?margin-bottom: var\(--space-5\);/,
  );
});

test("workspace navigation has responsive app navigation styles", () => {
  assert.match(
    styles,
    /@media\s*\(max-width:\s*640px\)[\s\S]*?\.nav\s*\{\s*display:\s*grid;\s*grid-auto-flow:\s*column;\s*grid-auto-columns:\s*minmax\(0,\s*1fr\)/,
  );
  assert.match(
    styles,
    /\.nav a\.active\s*\{\s*background:\s*var\(--tint\);\s*color:\s*var\(--blue\);?\s*\}/,
  );
  assert.match(styles, /\.site-header\s*\{\s*position:\s*sticky;\s*top:\s*0/);
  assert.match(styles, /inset: auto 0 0/);
  assert.match(styles, /env\(safe-area-inset-bottom\)/);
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
  assert.match(styles, /\.card \{\s*padding:\s*var\(--space-6\)/);
  assert.match(styles, /\.field\s*\{[^}]*gap:\s*var\(--space-2\)/);
  assert.match(
    styles,
    /\.card\s*,\s*\.form-card\s*,\s*\.auth-card\s*\{\s*padding:\s*var\(--space-5\)/,
  );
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

test("shared responsive rules live with components rather than appended overrides", () => {
  assert.match(styles, /\.card \{\s*padding: var\(--space-6\)/);
  assert.match(styles, /\.simple-table\s*\{[^}]*min-width:\s*620px;/);
  assert.match(styles, /\.review-row \{[^}]*flex-wrap: wrap/);
  assert.match(
    styles,
    /@media\s*\(max-width:\s*640px\)[\s\S]*?\.stat:last-child:nth-child\(odd\)/,
  );
});

test("organization rows group role and status while preserving Open action target", () => {
  assert.match(
    sourceOf("views/organizations.js"),
    /class="review-row org-row\$\{[\s\S]*?class="review-info org-info"[\s\S]*?class="org-meta"[\s\S]*?class="org-role"[\s\S]*?\$\{statusBadge\(o\.status \|\| "active"\)\}[\s\S]*?class="button secondary org-open" data-org="\$\{esc\(o\.id\)\}"/,
  );
  assert.match(
    styles,
    /\.org-row \.org-info strong \{[^}]*font-size: var\(--text-body\)/,
  );
  assert.match(
    styles,
    /\.org-row \+ \.org-row \{[^}]*border-top: 1px solid var\(--line\)/,
  );
  assert.match(styles, /\.org-open \{[^}]*min-height: var\(--target-size\)/);
  assert.match(
    styles,
    /\.org-row\s*>\s*\.org-open\s*\{\s*grid-column:\s*1 \/ -1;\s*width:\s*100%;\s*margin-inline-start:\s*0;\s*\}/,
  );
  assert.match(
    styles,
    /\.org-list\s+\.status-positive\s+\.icon\s*\{\s*filter:\s*var\(--accent-icon-filter\);?\s*\}/,
  );
  assert.match(
    styles,
    /\.org-list\.card\s*\{\s*padding:\s*var\(--space-2\);?\s*\}/,
  );
  assert.match(
    styles,
    /\.review-row\.org-row\s*\{\s*padding:\s*var\(--space-3\);?\s*\}/,
  );
  assert.match(styles, /\[hidden\]\s*\{\s*display:\s*none !important/);
});

test("mobile membership rows retain field labels when reflowing into cards", () => {
  const members = sourceOf("views/members.js");
  for (const label of ["Email", "Role", "Status", "Actions"]) {
    assert.ok(members.includes(`data-label="${label}"`));
  }
  assert.match(
    styles,
    /@media\s*\(max-width:\s*640px\)[\s\S]*?\.simple-table tr\s*\{\s*display:\s*grid/,
  );
  assert.match(
    styles,
    /\.simple-table td::before\s*\{\s*content:\s*attr\(data-label\)/,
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
