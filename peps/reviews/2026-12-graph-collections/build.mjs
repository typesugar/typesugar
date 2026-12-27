// Usage: node build.mjs <repo checkout with the new sources and installed node_modules>
// Bundles the old sources (bench/old, from git archive of a292f5226) and the new ones to out/{old,new}.mjs.
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";
const repo = path.resolve(process.argv[2]);
const here = path.dirname(fileURLToPath(import.meta.url));
const req = createRequire(path.join(repo, "packages/graph/package.json"));
let esbuild;
try {
  esbuild = req("esbuild");
} catch {
  esbuild = createRequire(req.resolve("tsup"))("esbuild");
}
for (const [name, root] of [
  ["old", path.join(here, "old")],
  ["new", repo],
])
  await esbuild.build({
    stdin: {
      contents: `export * as graph from "${root}/packages/graph/src/index.ts"; export * as coll from "${root}/packages/collections/src/index.ts"; export * as std from "@typesugar/std";`,
      resolveDir: path.join(repo, "packages/graph"),
      loader: "ts",
    },
    alias: { "@typesugar/collections": `${root}/packages/collections/src/index.ts` },
    nodePaths: [path.join(repo, "packages/graph/node_modules")],
    bundle: true,
    format: "esm",
    platform: "node",
    outfile: path.join(here, "out", name + ".mjs"),
    logLevel: "error",
  });
