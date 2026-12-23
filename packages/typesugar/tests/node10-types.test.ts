/**
 * `moduleResolution: node10` ignores a package's `exports`. If the runtime entry
 * the umbrella imports from didn't resolve there, every stub of `typesugar` would
 * have type `any`, and `skipLibCheck` would hide the error.
 */
import { describe, it, expect } from "vitest";
import * as path from "path";
import * as ts from "typescript";

const umbrellaTypes = path.resolve(__dirname, "../dist/index.d.ts");

describe("the umbrella's types resolve @typesugar/macros/runtime", () => {
  it.each(["Node10", "NodeNext", "Bundler"] as const)("moduleResolution %s", (resolution) => {
    const { resolvedModule } = ts.resolveModuleName(
      "@typesugar/macros/runtime",
      umbrellaTypes,
      { moduleResolution: ts.ModuleResolutionKind[resolution] },
      ts.sys,
      undefined,
      undefined,
      ts.ModuleKind.ESNext
    );
    expect(resolvedModule?.resolvedFileName).toMatch(/macros\/dist\/runtime-stubs\.d\.ts$/);
  });
});
