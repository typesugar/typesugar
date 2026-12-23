/**
 * The fluent `match()` chain under plain `tsc` (Turf case study, F20).
 *
 * Tools that type-check UNEXPANDED source — plain `tsc` (Turf's `test:types`),
 * tsup's own `.d.ts` step, typescript-eslint, typedoc — see the stub
 * declarations in `match-runtime.ts`, not the macro's output. The chain used
 * to be typed `never`, so every fluent match failed there with TS2339. These
 * tests compile snippets against the real stub declarations with no
 * transformer at all.
 */

import { describe, it, expect } from "vitest";
import * as ts from "typescript";
import * as fs from "fs";
import * as os from "os";
import * as path from "path";
import { fileURLToPath } from "url";
import { plainProgram } from "./shared-pipeline.js";

const here = path.dirname(fileURLToPath(import.meta.url));
const runtimeSource = fs.readFileSync(
  path.resolve(here, "../src/macros/match-runtime.ts"),
  "utf-8"
);

/** Plain-tsc diagnostics for `code`, which imports `match` from "./match-runtime". */
function plainTsc(code: string): { diags: ts.Diagnostic[]; typeOf: (name: string) => string } {
  // Outside the repository, so nothing is resolved from its node_modules.
  const dir = path.join(os.tmpdir(), "match-plain-tsc");
  const testFile = path.join(dir, "test.ts");
  const options: ts.CompilerOptions = {
    strict: true,
    target: ts.ScriptTarget.ES2022,
    module: ts.ModuleKind.ESNext,
    moduleResolution: ts.ModuleResolutionKind.Bundler,
    noEmit: true,
    skipLibCheck: true,
    types: [],
  };
  const program = plainProgram(
    new Map([
      [path.join(dir, "match-runtime.ts"), runtimeSource],
      [testFile, `import { match } from "./match-runtime";\n${code}`],
    ]),
    options
  );
  const sf = program.getSourceFile(testFile)!;
  const checker = program.getTypeChecker();
  const diags = [...program.getSyntacticDiagnostics(sf), ...program.getSemanticDiagnostics(sf)];
  const typeOf = (name: string): string => {
    let found: ts.Node | undefined;
    const visit = (n: ts.Node): void => {
      if (ts.isVariableDeclaration(n) && ts.isIdentifier(n.name) && n.name.text === name) found = n;
      ts.forEachChild(n, visit);
    };
    visit(sf);
    if (!found) throw new Error(`no declaration ${name}`);
    return checker.typeToString(checker.getTypeAtLocation((found as ts.VariableDeclaration).name));
  };
  return { diags, typeOf };
}

const messages = (diags: ts.Diagnostic[]) =>
  diags.map((d) => `TS${d.code}: ${ts.flattenDiagnosticMessageText(d.messageText, "\n")}`);

describe("fluent match() stub types under plain tsc", () => {
  it("type-checks Turf's flattenEach match (literal arms, last arm undefined)", () => {
    const { diags } = plainTsc(`
declare const type: "MultiPoint" | "MultiLineString" | "MultiPolygon" | "GeometryCollection";
var geomType = match(type)
  .case("MultiPoint")
  .then("Point")
  .case("MultiLineString")
  .then("LineString")
  .case("MultiPolygon")
  .then("Polygon")
  .case("GeometryCollection")
  .then(undefined);
const ok: "Point" | "LineString" | "Polygon" | undefined = geomType;
`);
    expect(messages(diags)).toEqual([]);
  });

  it("keeps a nullish arm result in the type (sound: not assignable to string)", () => {
    const { diags } = plainTsc(`
declare const k: "a" | "b";
const r = match(k).case("a").then("A").case("b").then(undefined);
const bad: string = r;
`);
    expect(diags.map((d) => d.code)).toEqual([2322]);
  });

  it("types a chain ending in .else() as the union of its results, widened like a ternary", () => {
    const { diags, typeOf } = plainTsc(`
declare const n: number;
const r = match(n).case(1).then("one").case(2).or(3).then(23).else(false);
let w = match(n).case(1).then("one").case(2).or(3).then(23).else(false);
`);
    expect(messages(diags)).toEqual([]);
    // As for the expanded \`n === 1 ? "one" : ... : false\`: literal for const, widened for let.
    expect(typeOf("r")).toBe('false | "one" | 23');
    expect(typeOf("w")).toBe("string | number | boolean");
  });

  it("accepts a match in a function with a literal-union return type", () => {
    const { diags } = plainTsc(`
declare const k: "x" | "y";
function viaElse(): "a" | "b" {
  return match(k).case("x").then("a").else("b");
}
function viaThen(): "a" | "b" {
  return match(k).case("x").then("a").case("y").then("b");
}
const n: number = match(k).case("x").then(1).else(2);
`);
    expect(messages(diags)).toEqual([]);
  });

  it("accepts .or(), .if() and .as() links", () => {
    const { diags } = plainTsc(`
declare const s: number;
const r: string = match(s).case(200).or(201).then("ok").case(500).if(s > 0).then("err").else("other");
`);
    expect(messages(diags)).toEqual([]);
  });

  it("documented limit: names bound by a pattern are still undeclared (TS2304)", () => {
    const { diags } = plainTsc(`
type Shape = { kind: "circle"; radius: number } | { kind: "square"; side: number };
declare const sh: Shape;
const a = match(sh).case({ kind: "circle", radius: r }).then(r * 2).else(0);
`);
    expect(diags.map((d) => d.code)).toEqual([2304, 2304]);
  });

  it("documented limit: continuing after a nullish arm is 'possibly null' to plain tsc", () => {
    const { diags } = plainTsc(`
declare const k: "a" | "b";
const r = match(k).case("a").then(null).case("b").then(1);
`);
    expect(diags.map((d) => d.code)).toEqual([2531]);
  });
});

describe("match(value, handlers) types under plain tsc", () => {
  const TYPES = `
type Shape = { kind: "circle"; r: number } | { kind: "rect"; w: number };
type Msg = { type: "a"; x: number } | { type: "b"; y: string };
declare const s: Shape;
declare const m: Msg;
`;

  it("gives each handler its variant, and the call the handlers' result", () => {
    const { diags, typeOf } = plainTsc(`${TYPES}
const all = match(s, { circle: (c) => c.r, rect: (q) => q.w });
const mixed = match(s, { circle: (c) => c.r, rect: () => "rect" });
const rest = match(s, { circle: (c) => c.r, _: (other) => other.kind.length });
const literal: "round" | "square" = match(s, { circle: () => "round", rect: () => "square" });
const written = match<Shape, number>(s, { circle: (c) => c.r, rect: (q) => q.w });
`);
    expect(messages(diags)).toEqual([]);
    expect(typeOf("all")).toBe("number");
    expect(["string | number", "number | string"]).toContain(typeOf("mixed"));
    expect(typeOf("rest")).toBe("number");
    expect(typeOf("written")).toBe("number");
  });

  it("types nullable values, optional tags, OR keys and tags that are numbers", () => {
    const { diags } = plainTsc(`${TYPES}
declare const sn: Shape | null;
declare const o: { kind?: "a"; n: number };
declare const v: { kind: 1; one: number } | { kind: 2; two: number };
const a: number = match(sn, { circle: (c) => c.r, rect: (q) => q.w, null: () => 0 });
const b: number = match(o, { a: (x) => x.n, undefined: (x) => x.n }, "kind");
const c: string = match(s, { "circle|rect": (x) => x.kind });
const d: number = match(v, { 1: (x) => x.one, 2: (x) => x.two });
`);
    expect(messages(diags)).toEqual([]);
  });

  it("types literal values of every primitive type", () => {
    const { diags } = plainTsc(`
declare const n: 1 | 2;
declare const b: boolean;
declare const big: 1n | 2n;
declare const q: "a|b" | "c" | null;
const r1: number = match(n, { 1: (x) => x, 2: (x) => x });
const r2: boolean = match(b, { true: (x) => x, false: (x) => x });
const r3: bigint = match(big, { 1: (x) => x, 2: (x) => x });
const r4: string = match(q, { "a|b": () => "ab", c: (x) => x, null: () => "none" });
`);
    expect(messages(diags)).toEqual([]);
  });

  it("narrows by a discriminant given as the third argument", () => {
    const { diags } = plainTsc(`${TYPES}
declare const table: Record<string, (value: Msg) => number>;
const a: number = match(m, { a: (v) => v.x, b: (v) => v.y.length }, "type");
const b: number = match(m, table, "type");
`);
    expect(messages(diags)).toEqual([]);
  });

  // `match` looks for each value's tag in a list of properties, and so do the types.
  it("narrows by the property that `match` finds for each value", () => {
    const { diags } = plainTsc(`${TYPES}
declare const two: { kind: "a"; type: "x"; n: 1 } | { kind: "b"; type: "y"; m: 2 };
declare const opt: { kind?: "a"; type: "b" | "c" };
declare const done: { done: boolean; n: number };
declare const res: { ok: true; v: number } | { ok: false; e: string };
declare const valid: { valid: true; v: number } | { valid: false; e: string };
declare const wide: { kind: string; n: number };
declare const open: { kind: unknown; n: number };
declare const node: { name: string; nodeType: "p" | "q"; n: number };
const a: number = match(m, { a: (v) => v.x, b: (v) => v.y.length });
const b: number = match(two, { a: (v) => v.n, y: (v) => v.m });
const c: string = match(opt, { a: () => "1", b: (v) => v.type, c: () => "3" });
const d: number = match(done, { true: (v) => v.n, false: (v) => v.n });
const e: number = match(res, { true: (r) => r.v, false: (r) => r.e.length });
const e2: number = match(valid, { true: (r) => r.v, false: (r) => r.e.length });
const f: number = match(wide, { x: (v) => v.n, _: (v) => v.n });
const g: number = match(open, { x: (v) => v.n, _: (v) => v.n });
const h: number = match(node, { p: (v) => v.n, q: (v) => v.n });
const i: string = match(1 as number, { NaN: () => "none", 0: () => "zero", _: (v) => v.toFixed() });
`);
    expect(messages(diags)).toEqual([]);
  });

  // A property of type T must not leave the keys open.
  it("accepts a value with a type parameter in it", () => {
    const { diags } = plainTsc(`
type Result<T, E> = { kind: "Ok"; value: T } | { kind: "Err"; error: E };
const a = <T, E>(r: Result<T, E>): T | E => match(r, { Ok: (x) => x.value, Err: (x) => x.error });
const b = <T, E>(r: Result<T, E>, d: T): T => match(r, { Ok: (x) => x.value, _: () => d });
const c = <T,>(r: { done: boolean; value: T }): T | null =>
  match(r, { true: () => null, false: (x) => x.value });
const d = <T,>(r: { done: true; value: T } | { done: false }): T | null =>
  match(r, { true: (x) => x.value, false: () => null });
const e = <T extends boolean>(r: { done: T }) => match(r, { true: () => 1, false: () => 2 });
// \`name\` is a property \`match\` looks for, and T could be any tag: say which one is.
const f = <T,>(r: { kind: "n"; name: T } | { kind: "m" }, d: T): T =>
  match(r, { n: (x) => x.name, _: () => d }, "kind");
`);
    expect(messages(diags)).toEqual([]);
  });

  // The runtime can't find these tags without the third argument.
  it("rejects handlers for a property that `match` doesn't look for, or for a missing tag", () => {
    const { diags } = plainTsc(`
declare const op: { op: "add"; x: number } | { op: "sub"; y: number };
declare const o: { kind?: "a" };
match(op, { add: () => 1, sub: () => 2 });
match(o, { a: () => 1, undefined: () => 2 });
const ok: number = match(op, { add: (v) => v.x, sub: (v) => v.y }, "op");
`);
    expect(diags.map((d) => d.code)).toEqual([2769, 2769]);
  });

  it("rejects a handler that no value has", () => {
    const { diags } = plainTsc(`${TYPES}
match(s, { circle: () => 1, sqare: () => 2 });
match("a" as "a" | "b", { a: () => 1, c: () => 2 });
match(m, { a: () => 1 }, "typ");
match(m, { typo: () => 1 });
`);
    expect(diags.map((d) => d.code)).toEqual([2769, 2769, 2769, 2769]);
  });
});
