import * as path from "node:path";
import { fileURLToPath } from "node:url";
import * as ts from "typescript";
import { describe, expect, it } from "vitest";
import type { MacroContext } from "@typesugar/core";
import { typeclassOfKey } from "./typeclass-identity.js";

const packages = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const EQ = { module: "@typesugar/std", name: "Eq" };

/** What a strategy's `(module, name)` means in a file of the package in `folder`. */
function inPackage(folder: string, key: typeof EQ) {
  const file = path.join(packages, folder, "src", "__typeclass_key__.ts");
  const options: ts.CompilerOptions = {
    moduleResolution: ts.ModuleResolutionKind.Bundler,
    module: ts.ModuleKind.ESNext,
    types: [],
  };
  const host = ts.createCompilerHost(options);
  const { getSourceFile, fileExists } = host;
  const text = `import type { Eq } from "@typesugar/std"; export type E = Eq<string>;`;
  host.getSourceFile = (f, target, ...rest) =>
    f === file ? ts.createSourceFile(f, text, target, true) : getSourceFile(f, target, ...rest);
  host.fileExists = (f) => f === file || fileExists(f);
  const program = ts.createProgram([file], options, host);
  const sourceFile = program.getSourceFile(file)!;
  const ctx = { program, sourceFile, typeChecker: program.getTypeChecker() } as MacroContext;
  return typeclassOfKey(ctx, key);
}

describe("typeclassOfKey", () => {
  it("has the declaration, where the file can import the package", () => {
    const { name, symbol } = inPackage("fp", EQ);
    expect(name).toBe("Eq");
    expect(symbol?.declarations?.some(ts.isInterfaceDeclaration)).toBe(true);
  });

  it("is the key for a name that the package doesn't export, or a package that isn't there", () => {
    for (const key of [
      { ...EQ, name: "Nothing" },
      { ...EQ, module: "not-there" },
    ]) {
      expect(inPackage("fp", key)).toBe(key);
    }
  });

  it("is the key in the package itself, whose name leads to its built files", () => {
    expect(inPackage("std", EQ)).toBe(EQ);
  });
});
