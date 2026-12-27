/**
 * Tests for the `.d.ts` `@opaque` type-rewrite provider (PEP-060 D2).
 *
 * Given a published .d.ts with `@opaque` types and companion functions, the
 * per-Program type-rewrite index derives each type's entry from its
 * declaration, and a file that calls a method imports the companion from a
 * module that exports it.
 */

import { describe, it, expect } from "vitest";
import * as ts from "typescript";
import * as path from "path";
import { getProgramTypeRewrites, type TypeRewriteEntry } from "@typesugar/core";
import { moduleSpecifierFor } from "../src/module-specifier.js";
import { ensureTypeRewriteProviders } from "../src/type-rewrite-providers.js";

/** What the program's source file imports the companion `name` of `entry` by. */
const importOf = (program: ts.Program, entry: TypeRewriteEntry, name: string) =>
  moduleSpecifierFor(
    program,
    program.getSourceFile("/test/source.ts")!,
    program.getSourceFile(entry.declarationFile)!,
    name,
    entry.sourceModule
  );

/** The program's entries for declarations named `typeName` (test inspection only). */
function entriesNamed(program: ts.Program, typeName: string): TypeRewriteEntry[] {
  ensureTypeRewriteProviders();
  return getProgramTypeRewrites(program).filter((e) => e.typeName === typeName);
}

function entryNamed(program: ts.Program, typeName: string): TypeRewriteEntry | undefined {
  const entries = entriesNamed(program, typeName);
  expect(entries.length).toBeLessThanOrEqual(1);
  return entries[0];
}

/**
 * Helper: create a minimal ts.Program with a source file that imports
 * from a virtual module backed by a .d.ts string.
 */
function createTestProgram(
  sourceCode: string,
  dtsContent: string,
  dtsModuleName: string = "my-lib",
  extraFiles: Record<string, string> = {}
): ts.Program {
  const sourceFileName = "/test/source.ts";
  const dtsFileName = `/test/node_modules/${dtsModuleName}/index.d.ts`;

  const files: Record<string, string> = {
    [sourceFileName]: sourceCode,
    [dtsFileName]: dtsContent,
    ...extraFiles,
  };

  const compilerHost: ts.CompilerHost = {
    getSourceFile(fileName, languageVersion) {
      const content = files[fileName];
      if (content !== undefined) {
        return ts.createSourceFile(fileName, content, languageVersion, true);
      }
      return undefined;
    },
    getDefaultLibFileName: () => "/lib.d.ts",
    writeFile: () => {},
    getCurrentDirectory: () => "/test",
    getCanonicalFileName: (f: string) => f,
    useCaseSensitiveFileNames: () => true,
    getNewLine: () => "\n",
    fileExists: (f: string) => f in files,
    readFile: (f: string) => files[f],
    resolveModuleNames(moduleNames, containingFile) {
      return moduleNames.map((name) => {
        if (name === dtsModuleName) {
          return {
            resolvedFileName: dtsFileName,
            isExternalLibraryImport: true,
            extension: ts.Extension.Dts,
          };
        }
        if (name.startsWith(".")) {
          const dir = containingFile.slice(0, containingFile.lastIndexOf("/"));
          const base = path.posix.join(dir, name.replace(/\.js$/, ""));
          for (const candidate of [`${base}.d.ts`, `${base}.ts`]) {
            if (candidate in files) {
              return {
                resolvedFileName: candidate,
                isExternalLibraryImport: candidate.includes("/node_modules/"),
                extension: candidate.endsWith(".d.ts") ? ts.Extension.Dts : ts.Extension.Ts,
              };
            }
          }
        }
        return undefined;
      });
    },
  };

  const options: ts.CompilerOptions = {
    target: ts.ScriptTarget.ES2022,
    module: ts.ModuleKind.ES2022,
    moduleResolution: ts.ModuleResolutionKind.Bundler,
    strict: true,
    noEmit: true,
  };

  return ts.createProgram([sourceFileName], options, compilerHost);
}

describe(".d.ts @opaque provider", () => {
  it("derives the TypeRewriteEntry of an @opaque type alias", () => {
    const dts = `
/** @opaque A | null */
export type Option<A> = A | null;
/** @opaque-identity */
export function Some<A>(value: A): Option<A>;
export const None: Option<never>;
export function map<A, B>(opt: Option<A>, f: (a: A) => B): Option<B>;
export function flatMap<A, B>(opt: Option<A>, f: (a: A) => Option<B>): Option<B>;
export function getOrElse<A>(opt: Option<A>, defaultValue: () => A): A;
`;

    const source = `import { Option, Some, None, map } from "my-lib";`;
    const program = createTestProgram(source, dts);

    const entry = entryNamed(program, "Option");
    expect(entry).toBeDefined();
    expect(entry!.typeName).toBe("Option");
    expect(entry!.underlyingTypeText).toBe("A | null");
    expect(importOf(program, entry!, "map")).toBe("my-lib");
    expect(entry!.transparent).toBe(false);

    // Methods: functions whose first param is Option<A>
    expect(entry!.methods?.get("map")).toBe("map");
    expect(entry!.methods?.get("flatMap")).toBe("flatMap");
    expect(entry!.methods?.get("getOrElse")).toBe("getOrElse");

    // Constructors
    expect(entry!.constructors?.get("Some")).toEqual({ kind: "identity" });
    expect(entry!.constructors?.get("None")).toEqual({ kind: "constant", value: "null" });
  });

  it("ignores '@opaque' in prose (typesugar's own .d.ts has one)", () => {
    const dts = `
/**
 * Describes how a method call on an @opaque type can be inlined.
 */
export interface MethodInlinePattern {
  readonly kind: "fold";
}
export function inline(p: MethodInlinePattern): MethodInlinePattern;
`;
    const source = `import { inline } from "my-lib";`;
    const program = createTestProgram(source, dts);
    expect(entryNamed(program, "MethodInlinePattern")).toBeUndefined();
  });

  it("discovers @opaque on an interface (e.g. @typesugar/fp Option) — PEP-033 N3b", () => {
    // fp publishes Option as an `@opaque interface` (so it can declare its
    // dot-syntax method surface for type-checking) rather than a type alias.
    const dts = `
/** @opaque A | null */
export interface Option<A> {
  map<B>(f: (a: A) => B): Option<B>;
  flatMap<B>(f: (a: A) => Option<B>): Option<B>;
}
/** @opaque-identity */
export function Some<A>(value: A): Option<A>;
export const None: Option<never>;
export function map<A, B>(opt: Option<A>, f: (a: A) => B): Option<B>;
export function flatMap<A, B>(opt: Option<A>, f: (a: A) => Option<B>): Option<B>;
`;

    const source = `import { Option, Some, None, map } from "my-lib";`;
    const program = createTestProgram(source, dts);

    const entry = entryNamed(program, "Option");
    expect(entry).toBeDefined();
    expect(entry!.underlyingTypeText).toBe("A | null");
    expect(entry!.transparent).toBe(false);
    expect(entry!.methods?.get("map")).toBe("map");
    expect(entry!.methods?.get("flatMap")).toBe("flatMap");
    expect(entry!.constructors?.get("Some")).toEqual({ kind: "identity" });
    expect(entry!.constructors?.get("None")).toEqual({ kind: "constant", value: "null" });
  });

  it("skips relative imports", () => {
    const source = `import { Foo } from "./local";`;
    const program = createTestProgram(source, "");

    expect(entryNamed(program, "Foo")).toBeUndefined();
  });

  it("discovers multiple @opaque types from one module", () => {
    const dts = `
/** @opaque A | null */
export type Option<A> = A | null;
/** @opaque-identity */
export function Some<A>(value: A): Option<A>;

/** @opaque { _tag: 'Left'; left: E } | { _tag: 'Right'; right: A } */
export type Either<E, A> = { _tag: 'Left'; left: E } | { _tag: 'Right'; right: A };
export function Right<E, A>(value: A): Either<E, A>;
export function Left<E, A>(error: E): Either<E, A>;
export function mapEither<E, A, B>(e: Either<E, A>, f: (a: A) => B): Either<E, B>;
`;

    const source = `import { Option, Either } from "my-lib";`;
    const program = createTestProgram(source, dts);

    expect(entryNamed(program, "Option")).toBeDefined();
    expect(entryNamed(program, "Either")).toBeDefined();
    expect(entryNamed(program, "Option")!.constructors?.get("Some")).toEqual({ kind: "identity" });
    // `Right(value: A)` has to build the tagged object: replacing the call by
    // its argument would lose the tag.
    expect(entryNamed(program, "Either")!.constructors).toBeUndefined();
    expect(entryNamed(program, "Either")!.methods?.get("mapEither")).toBe("mapEither");
  });

  it("ignores .d.ts files without @opaque types", () => {
    const dts = `
export type Foo = string;
export interface Bar { x: number; }
export function baz(): void;
`;

    const source = `import { Foo } from "my-lib";`;
    const program = createTestProgram(source, dts);

    expect(entryNamed(program, "Foo")).toBeUndefined();
  });

  it("a re-exported sub-module with no resolvable subpath uses the entry that re-exports it", () => {
    // This program's files are virtual, so no subpath can be confirmed by
    // module resolution: the companions come from the entry the project
    // imports, which re-exports them. (A subpath is used when resolution
    // confirms it: opaque-declaration-resolution.test.ts, on disk.)
    const program = createTestProgram(
      `import { Option } from "my-lib";`,
      `export type { Option } from "./data/option.js";\nexport { Some, map } from "./data/option.js";`,
      "my-lib",
      {
        "/test/node_modules/my-lib/data/option.d.ts": `
/** @opaque A | null */
export type Option<A> = A | null;
/** @opaque-identity */
export function Some<A>(value: A): Option<A>;
export function map<A, B>(opt: Option<A>, f: (a: A) => B): Option<B>;
`,
      }
    );
    const entry = entryNamed(program, "Option");
    expect(importOf(program, entry!, "map")).toBe("my-lib");
    expect(entry!.declarationFile).toBe("/test/node_modules/my-lib/data/option.d.ts");
    expect(entry!.methods?.get("map")).toBe("map");
  });

  it("a .d.ts of the project gives the companions, to import by its path", () => {
    const program = createTestProgram(`import { Option } from "./types";`, ``, "my-lib", {
      "/test/types.d.ts": `
/** @opaque A | null */
export type Option<A> = A | null;
export function map<A, B>(opt: Option<A>, f: (a: A) => B): Option<B>;
`,
    });
    const entry = entryNamed(program, "Option");
    expect(entry!.underlyingTypeText).toBe("A | null");
    expect(importOf(program, entry!, "map")).toBe("./types");
    expect([...entry!.methods!.keys()]).toEqual(["map"]);
  });

  it("companions are recognised by type identity, not by name", () => {
    // `other.Option` is a different type that happens to share the name.
    const program = createTestProgram(
      `import { Option } from "my-lib";`,
      `
import type { Option as OtherOption } from "./other.js";
/** @opaque A | null */
export type Option<A> = A | null;
export function map<A, B>(opt: Option<A>, f: (a: A) => B): Option<B>;
export function notMine<A>(opt: OtherOption<A>): void;
export function Wrap<A>(a: A): OtherOption<A>;
`,
      "my-lib",
      { "/test/node_modules/my-lib/other.d.ts": `export interface Option<A> { a: A }` }
    );
    const entry = entryNamed(program, "Option");
    expect(entry!.methods?.has("map")).toBe(true);
    expect(entry!.methods?.has("notMine")).toBe(false);
    expect(entry!.constructors?.has("Wrap")).toBeFalsy();
  });
});
