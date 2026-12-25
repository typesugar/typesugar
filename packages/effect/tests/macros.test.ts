/**
 * The per-program layer index (service-layer-index.ts): what a program's
 * `layer<…>(…)` consts provide and require, derived from their declarations.
 *
 * The end-to-end behaviour (generated code executed against `effect`, several
 * modules, transform orders) is in service-layer-identity.test.ts and
 * generated-code.e2e.test.ts; these cover the derivation itself.
 */
import { describe, it, expect } from "vitest";
import * as ts from "typescript";
import {
  getLayerDeclaration,
  getProgramLayers,
  serviceKey,
} from "../src/macros/service-layer-index.js";

/** A one-or-more-file in-memory program. */
function programOf(files: Record<string, string>): ts.Program {
  const options: ts.CompilerOptions = {
    target: ts.ScriptTarget.ES2022,
    module: ts.ModuleKind.ESNext,
    moduleResolution: ts.ModuleResolutionKind.Bundler,
    noLib: true,
    types: [],
  };
  const host = ts.createCompilerHost(options);
  host.getSourceFile = (fileName, lang) =>
    files[fileName] !== undefined
      ? ts.createSourceFile(fileName, files[fileName], lang, true)
      : undefined;
  host.fileExists = (fileName) => files[fileName] !== undefined;
  host.readFile = (fileName) => files[fileName];
  return ts.createProgram(Object.keys(files), options, host);
}

function constNamed(program: ts.Program, file: string, name: string): ts.VariableDeclaration {
  for (const stmt of program.getSourceFile(file)!.statements) {
    if (!ts.isVariableStatement(stmt)) continue;
    const d = stmt.declarationList.declarations[0];
    if (ts.isIdentifier(d.name) && d.name.text === name) return d;
  }
  throw new Error(`no const ${name} in ${file}`);
}

const SERVICES = `import { service, layer } from "@typesugar/effect";
/** @service */
export interface Database { query(sql: string): unknown }
/** @service */
export interface UserRepo { find(id: string): unknown }
export const databaseLive = layer<Database>({ query: (sql: string) => sql });
export const userRepoLive = layer<UserRepo, [Database]>(Effect.gen(function* () {}));
`;

describe("layer index", () => {
  it("derives what each layer const provides and requires", () => {
    const program = programOf({ "/s.ts": SERVICES });
    const layers = getProgramLayers(program);
    expect(
      layers.map((l) => [l.name, l.service.symbol?.name, l.requires.map((r) => r.symbol?.name)])
    ).toEqual([
      ["databaseLive", "Database", []],
      ["userRepoLive", "UserRepo", ["Database"]],
    ]);
    expect(layers.map((l) => l.layerType)).toEqual(["succeed", "scoped"]);
    // The required Database is the same declaration the other layer provides.
    expect(serviceKey(layers[1].requires[0].symbol!)).toBe(serviceKey(layers[0].service.symbol!));
  });

  it("resolves a service through a renamed import to its declaration", () => {
    const program = programOf({
      "/s.ts": SERVICES,
      "/other.ts": `import { layer as provide } from "@typesugar/effect";
import { Database as Db } from "./s.js";
export const testDb = provide<Db>({ query: (sql: string) => "test" });
`,
    });
    const testDb = getLayerDeclaration(program, constNamed(program, "/other.ts", "testDb"))!;
    const live = getLayerDeclaration(program, constNamed(program, "/s.ts", "databaseLive"))!;
    expect(testDb.service.text).toBe("Db");
    expect(serviceKey(testDb.service.symbol!)).toBe(serviceKey(live.service.symbol!));
  });

  it("derives a layer<…>(…) const from its type arguments, layer renamed", () => {
    const program = programOf({
      "/s.ts": SERVICES,
      "/other.ts": `import { layer as make } from "@typesugar/effect";
import { Database as Db, UserRepo } from "./s.js";
const notALayer = other<Db>({}), noService = make({});
export const repo = make<UserRepo, [Db]>(Effect.gen(function* () {})) as unknown;
`,
    });
    const layers = getProgramLayers(program).filter((l) => l.name === "repo");
    expect(getProgramLayers(program)).toHaveLength(3);
    expect(
      layers.map((l) => [l.service.symbol?.name, l.requires.map((r) => r.symbol?.name)])
    ).toEqual([["UserRepo", ["Database"]]]);
    const live = getLayerDeclaration(program, constNamed(program, "/s.ts", "databaseLive"))!;
    expect(serviceKey(layers[0].requires[0].symbol!)).toBe(serviceKey(live.service.symbol!));
  });

  it("keeps two same-named services in different modules apart", () => {
    const program = programOf({
      "/a.ts": SERVICES,
      "/b.ts": SERVICES,
    });
    const a = getLayerDeclaration(program, constNamed(program, "/a.ts", "databaseLive"))!;
    const b = getLayerDeclaration(program, constNamed(program, "/b.ts", "databaseLive"))!;
    expect(a.service.symbol!.name).toBe(b.service.symbol!.name);
    expect(serviceKey(a.service.symbol!)).not.toBe(serviceKey(b.service.symbol!));
  });

  it("ignores a function named layer that is not this package's", () => {
    const program = programOf({
      "/own.ts": `import { service } from "@typesugar/effect";
function layer<T>(impl: unknown) { return impl; }
/** @service */
export interface Database { query(sql: string): unknown }
export const notALayer = layer<Database>({});
`,
      "/other.ts": `import { layer } from "some-other-package";
import { Database } from "./own.js";
export const alsoNot = layer<Database>({});
`,
    });
    expect(getProgramLayers(program)).toEqual([]);
  });

  it("reads each program afresh: an edited file's old layer is gone", () => {
    const before = programOf({ "/s.ts": SERVICES });
    expect(getProgramLayers(before)).toHaveLength(2);
    const after = programOf({ "/s.ts": SERVICES.replace("layer<Database>(", "other(") });
    expect(getProgramLayers(after).map((l) => l.name)).toEqual(["userRepoLive"]);
  });
});
