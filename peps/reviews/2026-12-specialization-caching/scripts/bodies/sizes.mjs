// Bundle size of a file's expansion: node sizes.mjs <built checkout> <file.ts>...   (PROTO picks the prototype)
import { createRequire } from "node:module";
import { gzipSync } from "node:zlib";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
const repo = process.argv[2],
  esbuild = createRequire(`${repo}/package.json`)("esbuild");
for (const f of process.argv.slice(3)) {
  const full = execFileSync(
    "node",
    [`${repo}/packages/transformer/dist/cli.js`, "expand", "--full", f],
    { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }
  );
  const min = esbuild.transformSync(full, { loader: "ts", minify: true, format: "esm" }).code;
  console.log(
    `PROTO=${process.env.PROTO ?? ""} ${f.split("/").pop()}: ${min.length} B minified, ${gzipSync(min).length} B gzipped, ${(full.match(/__typesugar___\w+ = /g) ?? []).length} copies`
  );
}
