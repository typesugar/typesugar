import * as ts from "typescript";
import { describe, expect, it } from "vitest";
import { importModeOf, isNode10Resolution } from "./import-mode.js";

const { ModuleKind, ModuleResolutionKind: Resolution } = ts;

describe("importModeOf", () => {
  it.each([
    [ModuleKind.CommonJS, Resolution.Node10],
    [ModuleKind.CommonJS, Resolution.Bundler],
    [ModuleKind.ESNext, Resolution.Node10],
    [ModuleKind.ESNext, Resolution.Bundler],
    [ModuleKind.Preserve, Resolution.Bundler],
    [ModuleKind.Node16, Resolution.Node16],
    [ModuleKind.NodeNext, Resolution.NodeNext],
  ])(
    "is the mode the program has for an import: module %i, resolution %i",
    (module, resolution) => {
      const options = { module, moduleResolution: resolution, noLib: true, types: [] };
      for (const name of ["/a.ts", "/a.mts", "/a.cts"]) {
        const host = ts.createCompilerHost(options);
        const text = 'import { b } from "b"; export const a = b;';
        host.fileExists = (file) => file === name;
        host.readFile = (file) => (file === name ? text : undefined);
        const program = ts.createProgram([name], options, host);
        const file = program.getSourceFile(name)!;
        const { moduleSpecifier } = file.statements[0] as ts.ImportDeclaration;
        const mode = program.getModeForUsageLocation(file, moduleSpecifier as ts.StringLiteral);
        expect(importModeOf(file, options), name).toBe(mode);
      }
    }
  );
});

describe("isNode10Resolution", () => {
  it("asks for the resolution in force, which can be a default", () => {
    expect(isNode10Resolution({ moduleResolution: Resolution.Node10 })).toBe(true);
    for (const moduleResolution of [Resolution.Bundler, Resolution.Node16, Resolution.NodeNext]) {
      expect(isNode10Resolution({ moduleResolution })).toBe(false);
    }
    expect(isNode10Resolution({ module: ModuleKind.CommonJS })).toBe(false);
  });
});
