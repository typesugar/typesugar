/**
 * The import of a stub can survive compilation (an `= implicit()` parameter
 * keeps it), so it ends up in application bundles. Bundles one-line apps with
 * esbuild (platform: browser) against the BUILT packages and checks that the
 * TypeScript compiler isn't in them.
 */
import { describe, it, expect } from "vitest";
import * as path from "path";
import * as esbuild from "esbuild";

const pkgRoot = path.resolve(__dirname, "..");

const apps = {
  "@typesugar/typeclass": `import { implicit } from "@typesugar/typeclass"; console.log((x = implicit()) => x);`,
  "@typesugar/derive": `import { Eq } from "@typesugar/derive"; console.log(Eq);`,
  "@typesugar/reflect": `import { reflect } from "@typesugar/reflect"; console.log(reflect);`,
};

describe("a one-line browser app does not bundle the TypeScript compiler", () => {
  it.each(Object.entries(apps))("%s", async (name, source) => {
    const result = await esbuild.build({
      stdin: { contents: source, resolveDir: pkgRoot, loader: "ts" },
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
    const entry = name.replace("@typesugar/", "") + "/dist/index.js";
    expect(inputs.some((f) => f.endsWith(entry))).toBe(true);
    expect(inputs.filter((f) => /node_modules[\\/]typescript[\\/]/.test(f))).toEqual([]);
    expect(result.outputFiles[0].contents.length).toBeLessThan(200_000);
  });
});
