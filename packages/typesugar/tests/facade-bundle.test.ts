/**
 * The import of a stub can survive compilation (an `= implicit()` parameter
 * keeps it), so it ends up in application bundles. Bundles one-line apps with
 * esbuild (platform: browser) against the BUILT packages and checks that the
 * TypeScript compiler isn't in them. Each app is resolved from the folder of the
 * package it imports, because `typesugar` need not depend on that package.
 */
import { describe, it, expect } from "vitest";
import * as path from "path";
import * as esbuild from "esbuild";

const packagesDir = path.resolve(__dirname, "../..");

const apps = {
  typeclass: `import { implicit } from "./dist/index.js"; console.log((x = implicit()) => x);`,
  derive: `import { Eq } from "./dist/index.js"; console.log(Eq);`,
  reflect: `import { reflect } from "./dist/index.js"; console.log(reflect);`,
};

describe("a one-line browser app does not bundle the TypeScript compiler", () => {
  it.each(Object.entries(apps))("@typesugar/%s", async (name, source) => {
    const result = await esbuild.build({
      stdin: { contents: source, resolveDir: path.join(packagesDir, name), loader: "ts" },
      bundle: true,
      write: false,
      platform: "browser",
      format: "esm",
      metafile: true,
      logLevel: "silent",
      // Unresolved Node built-ins are not the failure this test reports.
      external: ["vm", "fs", "path", "crypto", "module", "os", "url", "node:*"],
    });
    const inputs = Object.keys(result.metafile!.inputs);
    expect(inputs.some((f) => f.endsWith(`${name}/dist/index.js`))).toBe(true);
    expect(
      inputs.filter((f) => /node_modules[\\/](?:@typescript|typescript)[\\/]/.test(f))
    ).toEqual([]);
    expect(result.outputFiles[0].contents.length).toBeLessThan(200_000);
  });
});
