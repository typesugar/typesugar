/**
 * The umbrella's root entry ends up in application
 * bundles, so it must not pull in the TypeScript compiler or Node
 * built-ins. Bundles a typical app entry with esbuild (platform: browser)
 * against the BUILT package and checks what got in.
 */
import { describe, it, expect } from "vitest";
import * as path from "path";
import * as esbuild from "esbuild";

const pkgRoot = path.resolve(__dirname, "..");

async function bundle(source: string) {
  const result = await esbuild.build({
    stdin: { contents: source, resolveDir: pkgRoot, loader: "ts" },
    bundle: true,
    write: false,
    platform: "browser",
    format: "esm",
    metafile: true,
    logLevel: "silent",
    alias: { typesugar: path.join(pkgRoot, "dist/index.js") },
  });
  const inputs = Object.keys(result.metafile!.inputs);
  const { text, contents } = result.outputFiles[0];
  return { inputs, text, size: contents.length };
}

describe("typesugar root entry is runtime-safe", () => {
  it("bundling runtime stubs for the browser does not include typescript", async () => {
    const { inputs, size } = await bundle(
      `import { pipe, comptime, summon, includeBytes, cfgAttr, compileError } from "typesugar";\nconsole.log(pipe, comptime, summon, includeBytes, cfgAttr, compileError);\n`
    );
    expect(inputs.some((f) => /node_modules[\\/](?:@typescript|typescript)[\\/]/.test(f))).toBe(
      false
    );
    expect(inputs.some((f) => /packages[\\/]macros[\\/]dist[\\/]index\.js$/.test(f))).toBe(false);
    expect(size).toBeLessThan(200_000);
  });

  // Every published function with an `= implicit()` parameter imports it.
  it("a program with `implicit` doesn't get the primitive instances", async () => {
    const { text, size } = await bundle(
      `import { implicit } from "@typesugar/macros/runtime";\nexport const f = (x = implicit()) => x;\n`
    );
    expect(text).not.toContain("notEquals");
    expect(size).toBeLessThan(1_000);
  });
});

describe("derive markers from the umbrella", () => {
  it("Show, Semigroup and Monoid are exported from typesugar, TS-free, same identity as @typesugar/macros", async () => {
    const { inputs } = await bundle(
      `import { derive, Eq, Show, Semigroup, Monoid } from "typesugar";\nconsole.log(derive, Eq, Show, Semigroup, Monoid);\n`
    );
    expect(inputs.some((f) => /node_modules[\\/](?:@typescript|typescript)[\\/]/.test(f))).toBe(
      false
    );
    const umbrella = (await import(path.join(pkgRoot, "dist/index.js"))) as Record<string, unknown>;
    const macros = (await import("@typesugar/macros/runtime")) as Record<string, unknown>;
    for (const name of ["Show", "Semigroup", "Monoid"]) {
      expect(umbrella[name], name).toBeDefined();
      expect(umbrella[name], name).toBe(macros[name]);
    }
  });
});
