/**
 * Typeclass identity helpers (PEP-060 item 13), from the review of wave 2:
 *
 * - a typeclass's module is read from package.json through the program's own
 *   host, cached per program (a virtual host's files are not on disk);
 * - `sameTypeclassRef` checks a `(module, name)` reference against a
 *   declaration's module, as `isSameTypeclass` does;
 * - one package's dual build (`index.d.ts` and `index.d.cts`) declares each
 *   typeclass twice, and the two declarations are one typeclass.
 */

import { describe, it, expect, afterEach } from "vitest";
import * as ts from "typescript";
import * as fs from "fs";
import * as path from "path";
import * as os from "os";
import {
  packageNameOfSpecifier,
  registerProgramHost,
  resolveModuleInProgram,
  sameTypeclassRef,
  typeclassModuleOf,
  unresolvedImportRef,
  type TypeclassRef,
} from "./typeclass-ref.js";

const cleanups: (() => void)[] = [];
afterEach(() => {
  for (const fn of cleanups) fn();
  cleanups.length = 0;
});

const options: ts.CompilerOptions = {
  target: ts.ScriptTarget.ES2022,
  module: ts.ModuleKind.ESNext,
  moduleResolution: ts.ModuleResolutionKind.Bundler,
  noEmit: true,
  types: [],
};

/** A program over in-memory files only (paths that don't exist on disk). */
function virtualProgram(files: Record<string, string>, entry: string) {
  const real = ts.createCompilerHost(options);
  const host: ts.CompilerHost = {
    ...real,
    fileExists: (f) => f in files || real.fileExists(f),
    readFile: (f) => files[f] ?? real.readFile(f),
    directoryExists: (d) =>
      Object.keys(files).some((f) => f.startsWith(`${d}/`)) || !!real.directoryExists?.(d),
    realpath: (f) => (f in files ? f : (real.realpath?.(f) ?? f)),
    getSourceFile: (f, lang) =>
      f in files ? ts.createSourceFile(f, files[f], lang, true) : real.getSourceFile(f, lang),
  };
  return { program: ts.createProgram([entry], options, host), host };
}

/** The typeclass an `import type { Name }` in `file` names, as a reference. */
function importedRef(program: ts.Program, file: string, name: string): TypeclassRef {
  const checker = program.getTypeChecker();
  const sf = program.getSourceFile(file)!;
  let found: ts.Symbol | undefined;
  sf.forEachChild(function visit(n): void {
    if (ts.isImportSpecifier(n) && n.name.text === name) {
      found = checker.getAliasedSymbol(checker.getSymbolAtLocation(n.name)!);
    }
    n.forEachChild(visit);
  });
  expect(found, `${name} in ${file}`).toBeDefined();
  return { name, symbol: found };
}

const VIRTUAL = (pkg: string) => ({
  "/virtual/lib/package.json": JSON.stringify({ name: pkg }),
  "/virtual/lib/tc.ts": "export interface Eq<A> { equals(a: A, b: A): boolean }\n",
  "/virtual/main.ts": 'import type { Eq } from "./lib/tc";\nexport type X = Eq<number>;\n',
});

describe("typeclassModuleOf reads package.json through the program's host", () => {
  it("names a virtual package, and a rebuilt program reads it again", () => {
    const first = virtualProgram(VIRTUAL("virtual-lib"), "/virtual/main.ts");
    registerProgramHost(first.program, first.host);
    const eq1 = importedRef(first.program, "/virtual/main.ts", "Eq");
    expect(typeclassModuleOf(eq1.symbol!)).toBe("virtual-lib");

    const second = virtualProgram(VIRTUAL("renamed-lib"), "/virtual/main.ts");
    registerProgramHost(second.program, second.host);
    const eq2 = importedRef(second.program, "/virtual/main.ts", "Eq");
    expect(typeclassModuleOf(eq2.symbol!)).toBe("renamed-lib");
  });
});

describe("sameTypeclassRef with a (module, name) reference", () => {
  it("compares the declaration's module, as isSameTypeclass does", () => {
    const { program, host } = virtualProgram(VIRTUAL("virtual-lib"), "/virtual/main.ts");
    registerProgramHost(program, host);
    const eq = importedRef(program, "/virtual/main.ts", "Eq");
    expect(sameTypeclassRef({ module: "virtual-lib", name: "Eq" }, eq)).toBe(true);
    expect(sameTypeclassRef(eq, { module: "virtual-lib", name: "Eq" })).toBe(true);
    expect(sameTypeclassRef({ module: "@typesugar/std", name: "Eq" }, eq)).toBe(false);
    expect(sameTypeclassRef(eq, { module: "@typesugar/std", name: "Eq" })).toBe(false);
  });
});

describe("one package's dual build is one typeclass", () => {
  /** A package with ESM and CommonJS types, imported from an .mts and a .cts file. */
  function dualProject(extra: Record<string, string> = {}) {
    const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "dual-build-")));
    cleanups.push(() => fs.rmSync(dir, { recursive: true, force: true }));
    const eq = "export interface Eq<A> { equals(a: A, b: A): boolean }\n";
    const files: Record<string, string> = {
      "node_modules/dual-pkg/package.json": JSON.stringify({
        name: "dual-pkg",
        exports: {
          ".": {
            import: { types: "./index.d.ts" },
            require: { types: "./index.d.cts" },
          },
          "./other": { types: "./other.d.ts" },
        },
      }),
      "node_modules/dual-pkg/index.d.ts": eq,
      "node_modules/dual-pkg/index.d.cts": eq,
      "node_modules/dual-pkg/other.d.ts": eq,
      "node_modules/other-pkg/package.json": JSON.stringify({
        name: "other-pkg",
        types: "./index.d.cts",
      }),
      "node_modules/other-pkg/index.d.cts": eq,
      "package.json": JSON.stringify({ name: "consumer", type: "module" }),
      "esm.mts": 'import type { Eq } from "dual-pkg";\nexport type A = Eq<number>;\n',
      "cjs.cts": 'import type { Eq } from "dual-pkg";\nexport type B = Eq<number>;\n',
      ...extra,
    };
    for (const [rel, text] of Object.entries(files)) {
      fs.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true });
      fs.writeFileSync(path.join(dir, rel), text);
    }
    const roots = Object.keys(files)
      .filter((f) => /\.(m|c)?ts$/.test(f) && !f.includes("node_modules"))
      .map((f) => path.join(dir, f));
    const opts: ts.CompilerOptions = {
      module: ts.ModuleKind.NodeNext,
      moduleResolution: ts.ModuleResolutionKind.NodeNext,
      noEmit: true,
      types: [],
    };
    const host = ts.createCompilerHost(opts);
    const program = ts.createProgram(roots, opts, host);
    registerProgramHost(program, host);
    return { program, file: (rel: string) => path.join(dir, rel) };
  }

  it("matches index.d.ts's and index.d.cts's Eq of the same package", () => {
    const { program, file } = dualProject();
    const esm = importedRef(program, file("esm.mts"), "Eq");
    const cjs = importedRef(program, file("cjs.cts"), "Eq");
    expect(esm.symbol).not.toBe(cjs.symbol);
    expect(sameTypeclassRef(esm, cjs)).toBe(true);
  });

  it("keeps another package's Eq, and a same-format Eq of the same package, apart", () => {
    const { program, file } = dualProject({
      "other.mts": 'import type { Eq } from "dual-pkg/other";\nexport type C = Eq<number>;\n',
      "foreign.cts": 'import type { Eq } from "other-pkg";\nexport type D = Eq<number>;\n',
    });
    const esm = importedRef(program, file("esm.mts"), "Eq");
    const sameFormat = importedRef(program, file("other.mts"), "Eq");
    const foreign = importedRef(program, file("foreign.cts"), "Eq");
    expect(sameTypeclassRef(esm, sameFormat)).toBe(false);
    expect(sameTypeclassRef(esm, foreign)).toBe(false);
  });
});

describe("resolveModuleInProgram resolves through the program's host (PEP-060 item 13, wave 3)", () => {
  const files = {
    "/virtual/node_modules/virtual-pkg/package.json": JSON.stringify({
      name: "virtual-pkg",
      types: "index.d.ts",
    }),
    "/virtual/node_modules/virtual-pkg/index.d.ts":
      "export interface Eq<A> { equals(a: A, b: A): boolean }\n",
    "/virtual/main.ts": 'import type { Eq } from "virtual-pkg";\nexport type X = Eq<number>;\n',
  };

  it("finds a package that exists only in a registered virtual host", () => {
    const { program, host } = virtualProgram(files, "/virtual/main.ts");
    registerProgramHost(program, host);
    const main = program.getSourceFile("/virtual/main.ts")!;
    expect(resolveModuleInProgram(program, "virtual-pkg", main)?.fileName).toBe(
      "/virtual/node_modules/virtual-pkg/index.d.ts"
    );
    expect(resolveModuleInProgram(program, "no-such-pkg", main)).toBeUndefined();
  });

  it("uses the host's own resolveModuleNames when it has one", () => {
    const { program, host } = virtualProgram(files, "/virtual/main.ts");
    const asked: string[] = [];
    registerProgramHost(program, {
      ...host,
      resolveModuleNames: (names: string[]) =>
        names.map((n) => {
          asked.push(n);
          return { resolvedFileName: "/virtual/node_modules/virtual-pkg/index.d.ts" };
        }),
    } as ts.CompilerHost);
    const main = program.getSourceFile("/virtual/main.ts")!;
    expect(resolveModuleInProgram(program, "any-name", main)?.fileName).toBe(
      "/virtual/node_modules/virtual-pkg/index.d.ts"
    );
    expect(asked).toEqual(["any-name"]);
  });
});

describe("unresolvedImportRef: an import from a module the host can't resolve", () => {
  it("names (package, name) from the import, following a rename", () => {
    const { program } = virtualProgram(
      {
        "/virtual/main.ts":
          'import type { Eq as Equal } from "@missing/pkg/sub";\nexport type X = Equal<number>;\n',
      },
      "/virtual/main.ts"
    );
    const checker = program.getTypeChecker();
    const sf = program.getSourceFile("/virtual/main.ts")!;
    const spec = (sf.statements[0] as ts.ImportDeclaration).importClause!
      .namedBindings as ts.NamedImports;
    const local = checker.getSymbolAtLocation(spec.elements[0].name);
    expect(unresolvedImportRef(checker, local)).toEqual({ name: "Eq", module: "@missing/pkg" });
  });

  it("is undefined for a resolved import and for a relative specifier", () => {
    const { program } = virtualProgram(
      {
        ...VIRTUAL("virtual-lib"),
        "/virtual/rel.ts": 'import type { Eq } from "./missing";\nexport type X = Eq<number>;\n',
      },
      "/virtual/main.ts"
    );
    const checker = program.getTypeChecker();
    const sf = program.getSourceFile("/virtual/main.ts")!;
    const spec = (sf.statements[0] as ts.ImportDeclaration).importClause!
      .namedBindings as ts.NamedImports;
    expect(
      unresolvedImportRef(checker, checker.getSymbolAtLocation(spec.elements[0].name))
    ).toBeUndefined();
    const rel = ts.createProgram(
      ["/virtual/rel.ts"],
      options,
      virtualProgram(
        {
          "/virtual/rel.ts": 'import type { Eq } from "./missing";\nexport type X = Eq<number>;\n',
        },
        "/virtual/rel.ts"
      ).host
    );
    const relSpec = (rel.getSourceFile("/virtual/rel.ts")!.statements[0] as ts.ImportDeclaration)
      .importClause!.namedBindings as ts.NamedImports;
    const relChecker = rel.getTypeChecker();
    expect(
      unresolvedImportRef(relChecker, relChecker.getSymbolAtLocation(relSpec.elements[0].name))
    ).toBeUndefined();
    expect(packageNameOfSpecifier("./missing")).toBeUndefined();
    expect(packageNameOfSpecifier("@typesugar/std/typeclasses")).toBe("@typesugar/std");
    expect(packageNameOfSpecifier("typesugar")).toBe("typesugar");
  });
});
