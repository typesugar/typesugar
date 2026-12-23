/**
 * VirtualCompilerHost module resolution (the `.js` rule: PEP-050).
 *
 * A NodeNext-style specifier carries a `.js` extension (e.g. `./data/option.js`).
 * For type resolution the corresponding `.d.ts` must win over the emitted `.js`,
 * otherwise the typeless JavaScript is loaded and imported types collapse to `any`
 * — which broke fp's de-bundled Option (PEP-033 N3b / PEP-050).
 */

import { describe, it, expect } from "vitest";
import * as ts from "typescript";
import { VirtualCompilerHost } from "../src/virtual-host.js";
import { TransformationPipeline } from "../src/pipeline.js";
import "@typesugar/macros";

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

describe("imports resolve as TypeScript resolves them", () => {
  const nodeNext: ts.CompilerOptions = {
    target: ts.ScriptTarget.ES2022,
    module: ts.ModuleKind.NodeNext,
    moduleResolution: ts.ModuleResolutionKind.NodeNext,
    strict: true,
    skipLibCheck: true,
    types: [],
  };
  const bundler: ts.CompilerOptions = {
    ...nodeNext,
    module: ts.ModuleKind.ESNext,
    moduleResolution: ts.ModuleResolutionKind.Bundler,
  };
  const right = "export interface User { right: number }\n";
  const wrong = "export interface User { wrong: number }\n";
  // Inside this package, so `@typesugar/macros` resolves to the workspace's.
  const root = `${import.meta.dirname}/__virtual_resolution__`;

  /** `fieldNames<User>()` in `src/main.ts`, with `User` imported from `specifier`. */
  function namesOfUser(
    specifier: string,
    files: Record<string, string>,
    options: ts.CompilerOptions,
    firstLine = ""
  ): string {
    const all: Record<string, string> = {
      [`${root}/package.json`]: `{"name":"app","type":"module"}`,
      [`${root}/src/main.ts`]:
        `${firstLine}import { fieldNames } from "@typesugar/macros";\n` +
        `import type { User } from "${specifier}";\n` +
        `export const names = fieldNames<User>();\n`,
    };
    for (const [name, text] of Object.entries(files)) all[`${root}/${name}`] = text;
    const main = `${root}/src/main.ts`;
    const { code, diagnostics } = new TransformationPipeline(options, [main], {
      cacheDir: false,
      readFile: (f) => all[f] ?? ts.sys.readFile(f),
      fileExists: (f) => all[f] !== undefined || ts.sys.fileExists(f),
    }).transform(main);
    expect(diagnostics.filter((d) => d.severity === "error").map((d) => d.message)).toEqual([]);
    return /names = (.*);/.exec(code)?.[1] ?? code;
  }

  it("the source wins over the .d.ts and .js a build left beside it", () => {
    const files = { "src/user.ts": right, "src/user.d.ts": wrong, "src/user.js": "export {}" };
    expect(namesOfUser("./user.js", files, nodeNext)).toBe('["right"]');
  });

  it("a .mjs specifier means the .mts file", () => {
    const files = { "src/user.mts": right, "src/user.ts": wrong };
    expect(namesOfUser("./user.mjs", files, nodeNext)).toBe('["right"]');
  });

  it("an ES module import uses a package's `import` condition", () => {
    const pkg = {
      "node_modules/dual/package.json": JSON.stringify({
        name: "dual",
        type: "module",
        exports: { ".": { import: { types: "./i.d.ts" }, require: { types: "./r.d.cts" } } },
      }),
      "node_modules/dual/i.d.ts": right,
      "node_modules/dual/r.d.cts": wrong,
    };
    expect(namesOfUser("dual", pkg, nodeNext)).toBe('["right"]');
  });

  it("a package with only an `import` condition resolves", () => {
    const pkg = {
      "node_modules/esm/package.json": JSON.stringify({
        name: "esm",
        type: "module",
        exports: { ".": { import: { types: "./i.d.ts" } } },
      }),
      "node_modules/esm/i.d.ts": right,
    };
    expect(namesOfUser("esm", pkg, nodeNext)).toBe('["right"]');
  });

  it.each([
    ["./user", "src/user.ts"],
    ["./user", "src/user/index.ts"],
    ["@/user", "src/user.ts"],
    ["src/user", "src/user.ts"],
  ])("a macro still reads a type from %s (%s), which only a bundler resolves", (name, file) => {
    const options = { ...nodeNext, baseUrl: root, paths: { "@/*": ["./src/*"] } };
    expect(namesOfUser(name, { [file]: right }, options)).toBe('["right"]');
  });

  it.each(["styles.css", "logo.svg"])("importing ./%s is not a crash", (asset) => {
    const files = { "src/user.ts": right, [`src/${asset}`]: "x" };
    expect(namesOfUser("./user", files, bundler, `import "./${asset}";\n`)).toBe('["right"]');
  });

  it("strict reports an import that ends in .ts, unless the option allows it", () => {
    const main = `${root}/src/main.ts`;
    const files: Record<string, string> = {
      [main]: `import { user } from "./user.ts";\nexport const id = user;\n`,
      [`${root}/src/user.ts`]: "export const user = 1;\n",
    };
    const strictErrors = (options: ts.CompilerOptions) =>
      new TransformationPipeline(options, [main], {
        cacheDir: false,
        strict: true,
        readFile: (f) => files[f] ?? ts.sys.readFile(f),
        fileExists: (f) => files[f] !== undefined || ts.sys.fileExists(f),
      })
        .strictTypecheck()
        .map((diagnostic) => diagnostic.code);
    expect(strictErrors(bundler)).toEqual([5097]);
    expect(strictErrors({ ...bundler, noEmit: true, allowImportingTsExtensions: true })).toEqual(
      []
    );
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
