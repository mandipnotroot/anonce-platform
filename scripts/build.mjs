// SPDX-License-Identifier: AGPL-3.0-only
import { build } from "esbuild";

// Bundle dependency-bearing modules locally; application/UI modules stay vanilla.
const entries = {
  crypto: "web/js/crypto/index.js",
  storage: "web/js/lib/storage.js",
};
for (const [name, entry] of Object.entries(entries))
  await build({
    entryPoints: [entry],
    outfile: `web/dist/${name}.bundle.js`,
    bundle: true,
    format: "esm",
    platform: "browser",
    target: ["es2022"],
    legalComments: "linked",
    sourcemap: false,
    minify: true,
  });
