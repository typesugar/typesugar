/**
 * Tests for the per-Program type-rewrite index (PEP-060 D2): entries are
 * derived from declarations by providers and found by declaration identity,
 * never by type name.
 */

import { describe, it, expect, afterEach, vi } from "vitest";
import * as ts from "typescript";
import {
  registerTypeRewriteProvider,
  getProgramTypeRewrites,
  getTypeRewriteForDeclaration,
  getTypeRewriteForSymbol,
  getTypeRewriteForType,
  getTypeRewritesDeclaredIn,
  getModuleExportSymbols,
  type TypeRewriteProvider,
} from "../src/type-rewrite-registry.js";

function makeProgram(files: Record<string, string>): ts.Program {
  const options: ts.CompilerOptions = {
    target: ts.ScriptTarget.ES2022,
    module: ts.ModuleKind.ES2022,
    moduleResolution: ts.ModuleResolutionKind.Bundler,
    strict: true,
    noEmit: true,
    noLib: true,
  };
  const host: ts.CompilerHost = {
    getSourceFile: (fileName, languageVersion) =>
      files[fileName] !== undefined
        ? ts.createSourceFile(fileName, files[fileName], languageVersion, true)
        : undefined,
    getDefaultLibFileName: () => "/lib.d.ts",
    writeFile: () => {},
    getCurrentDirectory: () => "/",
    getCanonicalFileName: (f) => f,
    useCaseSensitiveFileNames: () => true,
    getNewLine: () => "\n",
    fileExists: (f) => f in files,
    readFile: (f) => files[f],
  };
  return ts.createProgram(Object.keys(files), options, host);
}

/** A provider for declarations tagged `/** @wrapped *\/` (stand-in for @opaque). */
function wrappedProvider(derive = vi.fn()): TypeRewriteProvider & { calls: typeof derive } {
  derive.mockImplementation((declaration: ts.InterfaceDeclaration | ts.TypeAliasDeclaration) =>
    ts.getJSDocTags(declaration).some((t) => t.tagName.text === "wrapped")
      ? {
          typeName: declaration.name.text,
          underlyingTypeText: "number",
          declarationFile: declaration.getSourceFile().fileName,
          methods: new Map([["get", "get"]]),
        }
      : undefined
  );
  return {
    name: "test @wrapped",
    mayDeclareIn: (sf) => sf.text.includes("@wrapped"),
    derive,
    calls: derive,
  };
}

const unregister: Array<() => void> = [];
afterEach(() => {
  while (unregister.length) unregister.pop()!();
});

function use(provider: TypeRewriteProvider): void {
  unregister.push(registerTypeRewriteProvider(provider));
}

/** The type of the exported `const name` in `file`. */
function typeOfConst(program: ts.Program, file: string, name: string): ts.Type {
  const sf = program.getSourceFile(file)!;
  let found: ts.Type | undefined;
  for (const stmt of sf.statements) {
    if (!ts.isVariableStatement(stmt)) continue;
    for (const decl of stmt.declarationList.declarations) {
      if (ts.isIdentifier(decl.name) && decl.name.text === name) {
        found = program.getTypeChecker().getTypeAtLocation(decl.name);
      }
    }
  }
  if (!found) throw new Error(`no const ${name} in ${file}`);
  return found;
}

const files = {
  "/a.ts": `/** @wrapped */\nexport interface Box { get(): number }\nexport declare function mk(): Box;`,
  "/b.ts": `/** @wrapped */\nexport interface Box { get(): number }\nexport declare function mk(): Box;`,
  "/plain.ts": `export interface Box { get(): number }\nexport declare function mk(): Box;`,
  "/use.ts": [
    `import { mk as mkA } from "./a";`,
    `import { mk as mkB } from "./b";`,
    `import { mk as mkPlain } from "./plain";`,
    `import type { Box as Renamed } from "./a";`,
    `type Alias = Renamed;`,
    `export const a = mkA();`,
    `export const b = mkB();`,
    `export const plain = mkPlain();`,
    `export declare const aliased: Alias;`,
  ].join("\n"),
};

describe("type-rewrite index", () => {
  it("is empty without providers", () => {
    const program = makeProgram(files);
    expect(getProgramTypeRewrites(program)).toEqual([]);
    expect(getTypeRewriteForType(program, typeOfConst(program, "/use.ts", "a"))).toBeUndefined();
  });

  it("finds each value's own declaration: same-named types never collide", () => {
    use(wrappedProvider());
    const program = makeProgram(files);
    const a = getTypeRewriteForType(program, typeOfConst(program, "/use.ts", "a"));
    const b = getTypeRewriteForType(program, typeOfConst(program, "/use.ts", "b"));
    expect(a?.entry.declarationFile).toBe("/a.ts");
    expect(b?.entry.declarationFile).toBe("/b.ts");
    // Same name, untagged declaration: no rewrite.
    expect(
      getTypeRewriteForType(program, typeOfConst(program, "/use.ts", "plain"))
    ).toBeUndefined();
    expect(getProgramTypeRewrites(program)).toHaveLength(2);
  });

  it("follows a renamed import and a type alias to the declaration", () => {
    use(wrappedProvider());
    const program = makeProgram(files);
    const found = getTypeRewriteForType(program, typeOfConst(program, "/use.ts", "aliased"));
    expect(found?.entry.declarationFile).toBe("/a.ts");
  });

  it("resolves an import alias symbol through to the declaration", () => {
    use(wrappedProvider());
    const program = makeProgram(files);
    const checker = program.getTypeChecker();
    const use_ = program.getSourceFile("/use.ts")!;
    const importDecl = use_.statements[3] as ts.ImportDeclaration;
    const spec = (importDecl.importClause!.namedBindings as ts.NamedImports).elements[0];
    const aliasSymbol = checker.getSymbolAtLocation(spec.name)!;
    expect(aliasSymbol.flags & ts.SymbolFlags.Alias).toBeTruthy();
    expect(getTypeRewriteForSymbol(program, aliasSymbol)?.declarationFile).toBe("/a.ts");
  });

  it("indexes by file and by declaration node", () => {
    use(wrappedProvider());
    const program = makeProgram(files);
    const a = program.getSourceFile("/a.ts")!;
    expect(getTypeRewritesDeclaredIn(program, a).map((e) => e.typeName)).toEqual(["Box"]);
    expect(getTypeRewritesDeclaredIn(program, program.getSourceFile("/plain.ts")!)).toEqual([]);
    expect(getTypeRewriteForDeclaration(program, a.statements[0])?.declarationFile).toBe("/a.ts");
  });

  it("derives once per declaration per program, and again for a new program", () => {
    const provider = wrappedProvider();
    use(provider);
    const program = makeProgram(files);
    getTypeRewriteForType(program, typeOfConst(program, "/use.ts", "a"));
    getTypeRewriteForType(program, typeOfConst(program, "/use.ts", "b"));
    const callsAfterFirst = provider.calls.mock.calls.length;
    // a.ts and b.ts declare one interface each; plain.ts/use.ts fail mayDeclareIn.
    expect(callsAfterFirst).toBe(2);
    getProgramTypeRewrites(program);
    expect(provider.calls.mock.calls.length).toBe(callsAfterFirst);
    const next = makeProgram(files);
    getProgramTypeRewrites(next);
    expect(provider.calls.mock.calls.length).toBe(callsAfterFirst + 2);
  });

  it("rebuilds a program's index when providers change", () => {
    const program = makeProgram(files);
    expect(getProgramTypeRewrites(program)).toHaveLength(0);
    use(wrappedProvider());
    expect(getProgramTypeRewrites(program)).toHaveLength(2);
    unregister.pop()!();
    expect(getProgramTypeRewrites(program)).toHaveLength(0);
  });

  it("registering the same provider twice is a no-op", () => {
    const provider = wrappedProvider();
    use(provider);
    use(provider);
    const program = makeProgram(files);
    expect(getProgramTypeRewrites(program)).toHaveLength(2);
  });

  it("a throwing provider is reported and skipped; later providers still run", () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    try {
      use({
        name: "broken",
        derive: () => {
          throw new Error("boom");
        },
      });
      use(wrappedProvider());
      const program = makeProgram(files);
      expect(getProgramTypeRewrites(program)).toHaveLength(2);
      expect(warn).toHaveBeenCalled();
      expect(String(warn.mock.calls[0][0])).toContain("boom");
    } finally {
      warn.mockRestore();
    }
  });

  it("a non-fallback provider overrides a fallback one, whatever the registration order", () => {
    const fallback = wrappedProvider();
    use({ ...fallback, fallback: true });
    use({
      name: "override",
      derive: (declaration) =>
        declaration.getSourceFile().fileName === "/a.ts"
          ? {
              typeName: declaration.name.text,
              underlyingTypeText: "override",
              declarationFile: "/a.ts",
            }
          : undefined,
    });
    const program = makeProgram(files);
    const a = getTypeRewriteForType(program, typeOfConst(program, "/use.ts", "a"));
    const b = getTypeRewriteForType(program, typeOfConst(program, "/use.ts", "b"));
    expect(a?.entry.underlyingTypeText).toBe("override");
    expect(b?.entry.underlyingTypeText).toBe("number");
  });

  it("indexes declarations in namespaces of every nesting shape (PR #116 review)", () => {
    use(wrappedProvider());
    const program = makeProgram({
      "/ns.ts": [
        `export namespace Dotted.Inner {`,
        `  /** @wrapped */ export interface D { get(): number }`,
        `}`,
        `export namespace Outer {`,
        `  export namespace Inner {`,
        `    /** @wrapped */ export interface N { get(): number }`,
        `  }`,
        `}`,
        `declare global {`,
        `  /** @wrapped */ interface G { get(): number }`,
        `}`,
        `export function f() {`,
        `  /** @wrapped */ interface Local { get(): number }`,
        `  return null as unknown as Local;`,
        `}`,
      ].join("\n"),
    });
    expect(
      getProgramTypeRewrites(program)
        .map((e) => e.typeName)
        .sort()
    ).toEqual(["D", "G", "Local", "N"]);
  });

  it("a build that throws is not cached: the next lookup retries (PR #116 review)", () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    try {
      let failures = 1;
      const inner = wrappedProvider();
      use({
        ...inner,
        derive: (declaration, program) => {
          if (failures > 0) {
            failures--;
            throw new Error("not ready yet");
          }
          return inner.derive(declaration, program);
        },
      });
      const program = makeProgram(files);
      // First build: one declaration failed, so the result is partial ...
      expect(getProgramTypeRewrites(program)).toHaveLength(1);
      expect(String(warn.mock.calls[0][0])).toMatch(/not ready yet.*not cached/);
      // ... and the next lookup builds again, complete this time.
      expect(getProgramTypeRewrites(program)).toHaveLength(2);
      expect(getProgramTypeRewrites(program)).toBe(getProgramTypeRewrites(program));
    } finally {
      warn.mockRestore();
    }
  });

  it("a build that keeps throwing is cached after a few attempts", () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    try {
      const derive = vi.fn(() => {
        throw new Error("always");
      });
      use({ name: "always broken", mayDeclareIn: (sf) => sf.fileName === "/a.ts", derive });
      const program = makeProgram(files);
      for (let i = 0; i < 6; i++) getProgramTypeRewrites(program);
      expect(derive).toHaveBeenCalledTimes(3);
      expect(String(warn.mock.calls.at(-1)?.[0])).toMatch(/keeping the partial index/);
    } finally {
      warn.mockRestore();
    }
  });
});

describe("getModuleExportSymbols", () => {
  it("reads export lists and renames through the checker", () => {
    const program = makeProgram({
      "/bundle.d.ts": [
        `interface Opt<T> { t: T }`,
        `declare function mapImpl<T>(o: Opt<T>): Opt<T>;`,
        `declare function Some<T>(t: T): Opt<T>;`,
        `declare function hidden(): void;`,
        `export { type Opt, Some, mapImpl as map };`,
      ].join("\n"),
    });
    const exports = getModuleExportSymbols(
      program.getTypeChecker(),
      program.getSourceFile("/bundle.d.ts")!
    );
    expect([...exports.keys()].sort()).toEqual(["Opt", "Some", "map"]);
    expect(exports.get("map")!.getName()).toBe("mapImpl");
  });
});
