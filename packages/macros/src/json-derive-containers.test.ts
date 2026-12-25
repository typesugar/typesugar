/**
 * `@derive(Json)` and `@derive(Debug)` lost what was in a `Set` or `Map`:
 * `JSON.stringify` writes either as `{}`, which `fromJson` accepted. Each test
 * derives the instance with the real strategy, type-checks its code after the
 * source it is for, runs it, and goes through JSON text.
 */

import { beforeEach, describe, expect, it } from "vitest";
import * as ts from "typescript";
import * as path from "path";
import * as fs from "fs";
import * as os from "os";
import { createMacroContext } from "@typesugar/core";
import { clearDerivationCaches, stdTypeclass, tryDeriveViaGeneric } from "./auto-derive.js";

beforeEach(() => clearDerivationCaches());

interface Instance {
  toJson(a: unknown): unknown;
  fromJson(json: unknown): any;
  debug(a: unknown): string;
}

interface Derived {
  /** Printed code of the instance, or undefined when the derive was refused. */
  readonly code?: string;
  readonly instance: Instance;
  /** Why the derive was refused. */
  readonly refused: string;
}

/** Derive `typeclass` for the type `T` of `source`. */
function derive(source: string, typeclass = "Json", options: ts.CompilerOptions = {}): Derived {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "json-containers-"));
  const file = path.join(dir, "test.ts");
  const all: ts.CompilerOptions = {
    target: ts.ScriptTarget.ES2022,
    module: ts.ModuleKind.ESNext,
    strict: true,
    noEmit: true,
    types: [],
    ...options,
  };
  const load = (text: string): ts.Program => {
    fs.writeFileSync(file, text);
    return ts.createProgram([file], all, ts.createCompilerHost(all));
  };
  try {
    const program = load(source);
    const sf = program.getSourceFile(file)!;
    let code: string | undefined;
    let refused = "";
    ts.transform(sf, [
      (tctx) => {
        const ctx = createMacroContext(program, sf, tctx);
        const decl = sf.statements.find(
          (s): s is ts.ClassDeclaration | ts.InterfaceDeclaration | ts.TypeAliasDeclaration =>
            (ts.isClassDeclaration(s) ||
              ts.isInterfaceDeclaration(s) ||
              ts.isTypeAliasDeclaration(s)) &&
            s.name?.text === "T"
        )!;
        const result = tryDeriveViaGeneric(ctx, stdTypeclass(typeclass), "T", decl);
        refused = result.trace.map((t) => t.reason ?? "").join("\n");
        if (result.expression) {
          code = ts.createPrinter().printNode(ts.EmitHint.Expression, result.expression, sf);
        }
        return (n) => n;
      },
    ]);
    if (code === undefined) return { instance: undefined as never, refused };
    const checked = load(`${source}\nexport const instance = ${code};`);
    const errors = ts
      .getPreEmitDiagnostics(checked)
      .map((d) => ts.flattenDiagnosticMessageText(d.messageText, "\n"));
    expect(errors, code).toEqual([]);
    const js = ts.transpileModule(`exports.instance = ${code};`, {
      compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
    }).outputText;
    const exports = {} as { instance: Instance };
    new Function("exports", js)(exports);
    return { code, instance: exports.instance, refused };
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

/** `value` written, sent as text and read back. */
function sent({ instance }: Derived, value: unknown): unknown {
  return instance.fromJson(JSON.parse(JSON.stringify(instance.toJson(value))));
}

describe("Json of a type with a Set, Map or Date", () => {
  it("writes a Set as an array and a Map as its entries, and reads them back", () => {
    const json = derive(
      `export interface T { id: number; s: Set<string>; m: Map<string, number> }`
    );
    const value = { id: 1, s: new Set(["a", "b"]), m: new Map([["x", 1]]) };
    expect(json.instance.toJson(value)).toEqual({ id: 1, s: ["a", "b"], m: [["x", 1]] });
    expect(sent(json, value)).toEqual(value);
  });

  it("keeps the order and the keys of a Map that aren't strings", () => {
    const json = derive(`export interface T { m: Map<number, string> }`);
    const back = sent(json, {
      m: new Map([
        [2, "b"],
        [1, "a"],
      ]),
    }) as { m: Map<number, string> };
    expect([...back.m]).toEqual([
      [2, "b"],
      [1, "a"],
    ]);
  });

  it("refuses the `{}` that it used to write", () => {
    const { instance } = derive(
      `export interface T { s: Set<string>; m: ReadonlyMap<string, number> }`
    );
    expect(() => instance.fromJson({ s: {}, m: [] })).toThrow(
      "Field s must be Set<string>, written as an array"
    );
    expect(() => instance.fromJson({ s: [], m: {} })).toThrow(
      "Field m must be ReadonlyMap<string, number>, written as an array of [key, value] pairs"
    );
    expect(() => instance.fromJson({ s: [], m: [["a"]] })).toThrow("Field m must be");
    expect(() => instance.fromJson({ m: [] })).toThrow("Missing required field s");
    expect(() => instance.fromJson({ s: null, m: [] })).toThrow("Field s must be");
  });

  it("reads a Date from its text", () => {
    const json = derive(
      `export interface T { at: Date; past: Set<Date>; seen: Map<string, Date> }`
    );
    const day = new Date("2026-12-25T00:00:00.000Z");
    const value = { at: day, past: new Set([day]), seen: new Map([["a", day]]) };
    expect(sent(json, value)).toEqual(value);
    // What `toJson` gives, before it is text.
    expect(json.instance.fromJson(json.instance.toJson(value))).toEqual(value);
    const bad = { at: "Christmas", past: [], seen: [] };
    expect(() => json.instance.fromJson(bad)).toThrow(
      "Field at must be Date, written as an ISO string"
    );
  });

  it("finds them at any depth", () => {
    const json = derive(`
      interface Part { tags: ReadonlySet<string>; by: { at: Date } }
      export interface T {
        list: Part[];
        pair: [number, Set<number>];
        byName: Record<string, Set<string>>;
        deep: Map<string, Map<string, Set<Part>>>;
      }`);
    const part = { tags: new Set(["a"]), by: { at: new Date(5) } };
    const value = {
      list: [part, part],
      pair: [1, new Set([2])],
      byName: { a: new Set(["b"]), ["__proto__x"]: new Set() },
      deep: new Map([["a", new Map([["b", new Set([part])]])]]),
    };
    expect(sent(json, value)).toEqual(value);
    const wrong = { ...value, list: [{ tags: "a", by: { at: 0 } }], deep: [] };
    expect(() => json.instance.fromJson(wrong)).toThrow("Field list[].tags must be");
    expect(() => json.instance.fromJson({ ...wrong, list: [1] })).toThrow(
      "Field list[] must be Part"
    );
  });

  it("leaves optional fields absent, and null and undefined as they are", () => {
    const json = derive(`
      export interface T {
        a?: Set<string>; b: Set<string> | null; c?: Map<string, number> | null;
        in: { d?: Set<string>; e: Date | null };
      }`);
    const none = { b: null, c: null, in: { e: null } };
    expect(sent(json, none)).toEqual(none);
    expect(Object.keys(sent(json, none) as object).sort()).toEqual(["b", "c", "in"]);
    const all = {
      a: new Set(["a"]),
      b: new Set(["b"]),
      c: new Map([["c", 1]]),
      in: { d: new Set(["d"]), e: new Date(1) },
    };
    expect(sent(json, all)).toEqual(all);
    expect(() => json.instance.fromJson({ ...none, a: null })).toThrow(
      "Field a must be Set<string>"
    );
  });

  it("takes a value that can be a primitive as well", () => {
    const json = derive(`
      enum Level { Low, High }
      export interface T {
        a: Set<string> | "all" | 3; b: string | Date; c: Date | number | boolean;
        d: Map<string, Level> | Level;
      }`);
    for (const value of [
      { a: "all", b: "x", c: 5, d: 1 },
      { a: 3, b: "x", c: true, d: new Map([["a", 0]]) },
      { a: new Set(["q"]), b: "x", c: new Date(7), d: 0 },
    ]) {
      expect(sent(json, value)).toEqual(value);
    }
    expect(() => json.instance.fromJson({ a: "none", b: "", c: 1, d: 1 })).toThrow(
      "Field a must be"
    );
  });

  it("tells the members of a union apart by a literal field", () => {
    const json = derive(`
      type Found = { ok: true; tags: Set<string> } | { ok: false; at: Date } | { ok: "later" };
      export interface T { found: Found }`);
    for (const found of [
      { ok: true, tags: new Set(["a"]) },
      { ok: false, at: new Date(3) },
      { ok: "later" },
    ]) {
      expect(sent(json, { found })).toEqual({ found });
    }
    expect(() => json.instance.fromJson({ found: { ok: 1 } })).toThrow("Field found must be Found");
    expect(() => json.instance.fromJson({ found: null })).toThrow("Field found must be Found");
  });

  it("does the same for the members of a union that is derived itself", () => {
    const json = derive(`
      export type T =
        | { kind: "tags"; tags: Set<string> }
        | { kind: "text"; text: string }
        | { kind: "all"; "of-it": T[]; m?: Map<string, T> };`);
    const tags = { kind: "tags", tags: new Set(["a"]) };
    const text = { kind: "text", text: "a" };
    for (const value of [
      tags,
      text,
      { kind: "all", "of-it": [tags, text] },
      { kind: "all", "of-it": [], m: new Map([["x", { kind: "all", "of-it": [tags] }]]) },
    ]) {
      expect(sent(json, value)).toEqual(value);
    }
    expect(json.instance.toJson(text)).not.toBe(text);
    expect(() => json.instance.fromJson({ kind: "none" })).toThrow("Invalid tag");
  });

  it("follows types that contain themselves", () => {
    const json = derive(`
      interface Group { members: Set<T>; parent?: Group }
      export interface T { tags: Set<string>; next?: T; kids: T[]; group: Group | null }`);
    const leaf = { tags: new Set(["leaf"]), kids: [], group: null };
    const group = { members: new Set([leaf]), parent: { members: new Set() } };
    const value = { tags: new Set(["a"]), next: leaf, kids: [leaf, leaf], group };
    expect(sent(json, value)).toEqual(value);
    const wrong = { tags: [], kids: [{ tags: 1, kids: [] }], group: null };
    expect(() => json.instance.fromJson(wrong)).toThrow("Field T.tags must be Set<string>");
    const nested = derive(`export interface T { m: Nested } type Nested = Map<string, Nested>;`);
    const deep = { m: new Map([["a", new Map([["b", new Map()]])]]) };
    expect(sent(nested, deep)).toEqual(deep);
  });

  it("knows a Set by its declaration, not its name", () => {
    const own = derive(`
      interface Set<A> { readonly size: A }
      export interface T { s: Set<number> }
      export {};`);
    expect(own.instance.toJson({ s: { size: 1 } })).toEqual({ s: { size: 1 } });
    const others = derive(`
      type Tags = Set<string> & { readonly __brand: "Tags" };
      type Alias = Set<string>;
      export interface T { a: Tags; b: Alias; c: Readonly<Map<string, number>> }`);
    const value = { a: new Set(["a"]), b: new Set(["b"]), c: new Map([["c", 1]]) };
    expect(sent(others, value)).toEqual(value);
  });

  it("converts the declared fields and the others of an index signature apart", () => {
    const json = derive(`
      interface Votes { total: number; by?: Set<number>; [name: string]: Set<string> | Set<number> | number | undefined }
      interface Days { [name: string]: Date | number; count: number }
      export interface T { votes: Votes; days: Days }`);
    const votes = { total: 1, by: new Set([1]), a: new Set(["x"]), b: 2 };
    const value = { votes, days: { count: 1, a: new Date(2) } };
    expect(sent(json, value)).toEqual(value);
  });

  it("leaves a value that writes itself alone", () => {
    const json = derive(`
      declare class Money { cents: Set<number>; toJSON(): string }
      export interface T { price: Money }`);
    const price = { toJSON: () => "5.00" };
    expect(json.instance.toJson({ price })).toEqual({ price });
  });

  it("refuses a type whose JSON doesn't say what to read back", () => {
    const why = (type: string): string => {
      const { code, refused } = derive(`
        class Tags extends Set<string> { extra = 1 }
        export interface T { f: ${type} }`);
      expect(code).toBeUndefined();
      return refused;
    };
    expect(why("Set<string> | string[]")).toContain(
      "`f` has the type Set<string> | string[], and no field with a literal type tells its members apart"
    );
    expect(why("{ a: Set<string> } | { b: string }")).toContain("tells its members apart");
    expect(why("Tags")).toContain("it extends the built-in Set, which JSON can't read back as one");
    expect(why("[number, ...Set<string>[]]")).toContain("a tuple of varying length");
    expect(why("Set<string> | string[]")).toContain("/** @impl Json<T> */");
  });

  it("accepts null without strictNullChecks where a type can't say it", () => {
    const json = derive(
      `export interface T { s: Set<string>; in: { m: Map<string, number> } }`,
      "Json",
      {
        strict: false,
      }
    );
    expect(json.instance.toJson({ s: null, in: { m: null } })).toEqual({
      s: null,
      in: { m: null },
    });
    expect(sent(json, { s: new Set(["a"]), in: { m: null } })).toEqual({
      s: new Set(["a"]),
      in: { m: null },
    });
  });

  it("has the code it had for a type without any", () => {
    const { code } = derive(`
      interface Part { a: string[] }
      export interface T { id: number; part: Part; list?: Part[] }`);
    expect(code).toContain("toJson: (a: T): unknown => ({ id: a.id, part: a.part, list: a.list })");
    expect(code).toContain("return obj as unknown as T");
    expect(code).not.toContain("fail");
  });
});

describe("Debug of a type with a Set or Map", () => {
  it("prints what is in it, at any depth", () => {
    const { instance } = derive(
      `export interface T { id: number; s: Set<string>; in: { m: Map<string, Set<number>> }[] }`,
      "Debug"
    );
    const value = { id: 1, s: new Set(["a"]), in: [{ m: new Map([["k", new Set([1, 2])]]) }] };
    expect(instance.debug(value)).toBe(`T { id: 1, s: ["a"], in: [{"m":[["k",[1,2]]]}] }`);
  });

  it("prints it in the member of a union that has one", () => {
    const { code, instance } = derive(
      `interface A { kind: "a"; s: Set<string> } interface B { kind: "b"; n: number }
       export type T = A | B;`,
      "Debug"
    );
    expect(instance.debug({ kind: "a", s: new Set(["x"]) })).toBe(`A({"kind":"a","s":["x"]})`);
    expect(code).toContain("B(${JSON.stringify(a)})");
  });

  it("has the code it had for a type without any", () => {
    const { code } = derive(`export interface T { id: number; at: Date }`, "Debug");
    expect(code).toBe(
      "({ debug: (a: T): string => `T { id: ${JSON.stringify(a.id)}, at: ${JSON.stringify(a.at)} }` })"
    );
  });
});
