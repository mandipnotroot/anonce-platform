// SPDX-License-Identifier: AGPL-3.0-only
import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { allSource, loadModule, read, sourceOf } from "./helpers.mjs";

const sprite = read("assets/icons.svg");
const symbols = new Map(
  [...sprite.matchAll(/<symbol id="([^"]+)"[^>]*>([\s\S]*?)<\/symbol>/g)].map(
    (match) => [match[1], match[2]],
  ),
);
const lucide = (id) =>
  readFileSync(
    fileURLToPath(
      new URL(
        `../../../node_modules/lucide-static/icons/${id}.svg`,
        import.meta.url,
      ),
    ),
    "utf8",
  );
const icons = await loadModule("components/icons.js", { real: ["format.js"] });
const ICONS = JSON.parse(JSON.stringify(icons.ICONS));

test("one meaning, one icon: no drawing is shared between meanings", () => {
  const drawings = Object.values(ICONS);
  assert.equal(
    new Set(drawings).size,
    drawings.length,
    "two meanings use the same icon",
  );
  assert.match(sourceOf("components/icons.js"), /One meaning, one icon/);
});

test("every named icon exists in the sprite and the sprite holds nothing else", () => {
  for (const [meaning, id] of Object.entries(ICONS))
    assert.ok(symbols.has(id), `${meaning} → ${id} is missing from the sprite`);
  assert.deepEqual(
    [...symbols.keys()].sort(),
    Object.values(ICONS).sort(),
    "unused symbols stay out of the sprite",
  );
});

test("sprite symbols are the pinned lucide-static drawings in currentColor", () => {
  const version = JSON.parse(
    readFileSync(
      fileURLToPath(
        new URL(
          "../../../node_modules/lucide-static/package.json",
          import.meta.url,
        ),
      ),
      "utf8",
    ),
  ).version;
  assert.ok(
    sprite.includes(`lucide-static v${version} (ISC)`),
    `sprite header must name lucide-static v${version}`,
  );
  assert.match(sprite, /licenses\/LUCIDE-LICENSE\.txt/);
  const normalize = (markup) =>
    markup
      .split("\n")
      .map((line) => line.trim())
      .filter(Boolean)
      .join("\n");
  for (const [id, body] of symbols) {
    const source = lucide(id);
    const inner = source.slice(
      source.indexOf(">", source.indexOf("<svg")) + 1,
      source.lastIndexOf("</svg>"),
    );
    assert.equal(
      normalize(body),
      normalize(inner),
      `${id} differs from lucide-static`,
    );
  }
  assert.ok(
    existsSync(
      fileURLToPath(
        new URL(
          "../../../web/assets/licenses/LUCIDE-LICENSE.txt",
          import.meta.url,
        ),
      ),
    ),
  );
  // Strokes follow the text color; nothing is recolored by a filter.
  assert.equal(
    (sprite.match(/stroke="currentColor"/g) || []).length,
    symbols.size,
  );
});

test("icons render as sprite references, not recolored images", () => {
  const markup = icons.icon("success");
  assert.equal(
    markup,
    '<svg class="icon" aria-hidden="true" focusable="false"><use href="./assets/icons.svg#circle-check"></use></svg>',
  );
  assert.match(
    icons.icon("expand", "disclosure-chevron"),
    /class="icon disclosure-chevron"/,
  );
  assert.doesNotMatch(
    allSource,
    /<img class="icon"|assets\/icons\/|\bdata-icon\b|hideBrokenIcon|renderButtonIcons/,
  );
  // No inline styles: the page is served with style-src 'self'.
  assert.doesNotMatch(allSource, /\sstyle="|\.style\.|setAttribute\("style"/);
});

test("every icon the screens ask for is a named meaning", () => {
  const used = new Set();
  const patterns = [
    /\bicon\("(\w+)"/g,
    /\b(?:actionButton|submitButton|linkButton|iconButton)\(\s*"(\w+)"/g,
    /confirmIcon: "(\w+)"/g,
    /\bmeaning: "(\w+)"/g,
    /\bstatCard\([^;]*?, "(\w+)"\)/g,
  ];
  for (const pattern of patterns)
    for (const match of allSource.matchAll(pattern)) used.add(match[1]);
  // Statuses name their icon as the last entry of each row.
  for (const match of sourceOf("components/cards.js").matchAll(
    /\["[^"]*", "\w+", "(\w+)"\]/g,
  ))
    used.add(match[1]);
  assert.ok(used.size > 20, "the scan found the icons in use");
  for (const meaning of used)
    assert.ok(meaning in ICONS, `"${meaning}" is not a named icon meaning`);
});

test("every labelled button has an icon and icon-only controls have names", () => {
  const buttons = sourceOf("components/icons.js");
  assert.match(buttons, /function labelled\(meaning, label\)/);
  // iconButton always writes aria-label and title from the one name.
  assert.match(
    buttons,
    /aria-label="\$\{esc\(name\)\}" title="\$\{esc\(name\)\}"/,
  );
  // No view writes its own <button class="button"> without the helpers.
  assert.doesNotMatch(
    allSource
      .replace(sourceOf("components/dialog.js"), "")
      .replace(sourceOf("components/icons.js"), ""),
    /<(button|a) class="button/,
    "buttons come from actionButton, submitButton or linkButton",
  );
});
