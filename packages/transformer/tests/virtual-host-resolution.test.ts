/**
 * VirtualCompilerHost relative module resolution (PEP-050).
 *
 * A NodeNext-style specifier carries a `.js` extension (e.g. `./data/option.js`).
 * For type resolution the corresponding `.d.ts` must win over the emitted `.js`,
 * otherwise the typeless JavaScript is loaded and imported types collapse to `any`
 * — which broke fp's de-bundled Option (PEP-033 N3b / PEP-050).
 */

import { describe, it, expect } from "vitest";
import * as ts from "typescript";
import { VirtualCompilerHost } from "../src/virtual-host.js";

function resolve(present: string[], specifier: string, containingFile: string) {
  const set = new Set(present);
  const host = new VirtualCompilerHost({
    compilerOptions: { moduleResolution: ts.ModuleResolutionKind.NodeNext },
    fileExists: (f) => set.has(f),
    readFile: () => "",
  });
  const [resolved] = host.resolveModuleNames([specifier], containingFile, undefined, undefined, {});
  return resolved?.resolvedFileName;
}

describe("VirtualCompilerHost — relative `.js` → `.d.ts` resolution", () => {
  it("prefers the .d.ts over the emitted .js for a `.js` specifier", () => {
    const resolved = resolve(
      ["/pkg/data/option.js", "/pkg/data/option.d.ts"],
      "./data/option.js",
      "/pkg/index.d.ts"
    );
    expect(resolved).toBe("/pkg/data/option.d.ts");
  });

  it("falls back to the .js file when no declaration exists", () => {
    const resolved = resolve(["/pkg/data/plain.js"], "./data/plain.js", "/pkg/index.d.ts");
    expect(resolved).toBe("/pkg/data/plain.js");
  });

  it("still resolves an extensionless specifier to its .ts/.d.ts", () => {
    const resolved = resolve(["/pkg/data/option.d.ts"], "./data/option", "/pkg/index.d.ts");
    expect(resolved).toBe("/pkg/data/option.d.ts");
  });
});

describe("VirtualCompilerHost — module format of served files", () => {
  // TypeScript passes each file's module format (impliedNodeFormat) to
  // getSourceFile. A host that kept only the languageVersion made an ESM file
  // resolve its package imports with CommonJS conditions under node16, so
  // `@typesugar/fp/data/option` resolved to option.d.cts and an @opaque
  // rewrite imported `map` from the package root instead.
  it("keeps the impliedNodeFormat TypeScript asks for", () => {
    const host = new VirtualCompilerHost({
      compilerOptions: { moduleResolution: ts.ModuleResolutionKind.Node16 },
      fileExists: () => true,
      readFile: () => "export const x = 1;",
    });
    const esm = host.getSourceFile("/app/src/main.ts", {
      languageVersion: ts.ScriptTarget.ES2022,
      impliedNodeFormat: ts.ModuleKind.ESNext,
    });
    expect(esm?.impliedNodeFormat).toBe(ts.ModuleKind.ESNext);

    // Same file and text in the other format is a different SourceFile, not a cache hit.
    const cjs = host.getSourceFile("/app/src/main.ts", {
      languageVersion: ts.ScriptTarget.ES2022,
      impliedNodeFormat: ts.ModuleKind.CommonJS,
    });
    expect(cjs?.impliedNodeFormat).toBe(ts.ModuleKind.CommonJS);
    expect(cjs).not.toBe(esm);
  });
});
