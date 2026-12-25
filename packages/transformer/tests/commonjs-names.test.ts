/**
 * Names in macro-generated code, in a CommonJS emit through TypeScript
 * (bind-names.ts): an import or an exported variable has no variable of its
 * own there. Each case runs the emitted JavaScript.
 */

import { describe, it, expect, beforeAll, afterAll } from "vitest";
import * as fs from "fs";
import { createRequire } from "module";
import * as os from "os";
import * as path from "path";
import * as ts from "typescript";
import typesugar from "../src/index.js";

const requireHere = createRequire(__filename);
const repoRoot = path.resolve(__dirname, "..", "..", "..");
let dir: string;
const at = (name: string) => path.join(dir, name);

beforeAll(() => {
  dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "typesugar-names-")));
  fs.symlinkSync(path.join(repoRoot, "node_modules"), at("node_modules"), "dir");
});
afterAll(() => fs.rmSync(dir, { recursive: true, force: true }));

// A method with a block body isn't inlined, so the instance stays in the output.
const LIB = `import type { Eq } from "@typesugar/std";
export interface Big { a: number; tags: string[] }
/** @impl Eq<Big> */
export const eqBig: Eq<Big> = {
  equals: (x, y) => { const s = x.tags.join(); return x.a === y.a && s === y.tags.join(); },
  notEquals: (x, y) => { return !eqBig.equals(x, y); },
} as Eq<Big>;
export const price = { value: 1000 };
export const v = "v", _m = "_m";
export interface Only { n: number }
export interface Response { body: string }
/** @extension */
export const triple = (n: number): number => { const m = n * 3; return m; };
/** @derive(Eq) */
export interface Point { x: number; y: number }
export interface Q { a: number }
/** @impl Eq<Q> */
const eqQ: Eq<Q> = {
  equals: (x, y) => { const a = x.a; return a === y.a; },
  notEquals: (x, y) => { const a = x.a; return a !== y.a; },
} as Eq<Q>;
export default eqQ;
`;

/** The JavaScript of `main.ts` and `lib.ts`, emitted as ts-patch does. */
function emit(main: string, module: ts.ModuleKind): Record<string, string> {
  const files = { "lib.ts": LIB, "main.ts": main };
  for (const [name, text] of Object.entries(files)) fs.writeFileSync(at(name), text);
  const program = ts.createProgram(Object.keys(files).map(at), {
    strict: true,
    skipLibCheck: true,
    target: ts.ScriptTarget.ES2022,
    module,
    moduleResolution: ts.ModuleResolutionKind.Bundler,
    types: [],
  });
  const out: Record<string, string> = {};
  program.emit(undefined, (f, text) => (out[path.basename(f)] = text), undefined, false, {
    before: [typesugar(program)],
  });
  return out;
}

/** What `name`, a CommonJS module of `out`, exports. */
function load(out: Record<string, string>, name: string): Record<string, unknown> {
  const exports: Record<string, unknown> = {};
  const require = (id: string) =>
    id.startsWith("./") ? load(out, path.basename(id)) : requireHere(id);
  new Function("exports", "require", out[name])(exports, require);
  return exports;
}

const EQ = `import { summon } from "typesugar";
import type { Eq } from "@typesugar/std";
`;

describe("a name in generated code, in CommonJS", () => {
  it.each<[string, string, unknown]>([
    [
      "an imported instance",
      `${EQ}import { eqBig, type Big } from "./lib.js";
const e = summon<Eq<Big>>();
export const result = e.equals({ a: 1, tags: [] }, { a: 1, tags: [] });`,
      true,
    ],
    [
      "one imported under another name, where a parameter has that name",
      `${EQ}import { eqBig as same, type Big } from "./lib.js";
const b: Big = { a: 1, tags: [] };
const other = (same: number) => same;
export const result = [other(3), summon<Eq<Big>>().equals(b, b)];`,
      [3, true],
    ],
    [
      "a default import",
      `${EQ}import eqQ, { type Q } from "./lib.js";
const q: Q = { a: 1 };
export const result = summon<Eq<Q>>().equals(q, q);`,
      true,
    ],
    [
      "an instance the file exports",
      `${EQ}interface T { a: number }
/** @impl Eq<T> */
export const eqT: Eq<T> = {
  equals: (x: T, y: T) => { const a = x.a; return a === y.a; },
  notEquals: (x: T, y: T) => { const a = x.a; return a !== y.a; },
} as Eq<T>;
const e = summon<Eq<T>>();
export const result = e.equals({ a: 1 }, { a: 1 });`,
      true,
    ],
    [
      "a default argument",
      `import { implicit } from "typesugar";
import type { Eq } from "@typesugar/std";
import { eqBig, type Big } from "./lib.js";
function same<A>(a: A, b: A, E: Eq<A> = implicit()): boolean { return E.equals(a, b); }
const b: Big = { a: 1, tags: [] };
export const result = same(b, b);`,
      true,
    ],
    [
      "a pattern's variable with the name of an import",
      `import { match } from "@typesugar/std";
import { price } from "./lib.js";
type U = { price: { value: number }; other: string };
const u = { price: { value: 7 }, other: "o" } as U;
export const result = [match(u).case({ price }).then(price.value).else(-1), price.value];`,
      [7, 1000],
    ],
    [
      "names that TypeScript makes unique, beside imports with those names",
      `import { match } from "@typesugar/std";
import { is } from "@typesugar/validate";
import { v, _m } from "./lib.js";
type U = { kind: "a"; n: number } | { kind: "b"; s: string };
const isU = is<U>();
const u = { kind: "a", n: 1 } as U;
export const result = [isU(u), isU({ kind: "a" }), match(u).case({ kind: "a" }).then(_m).case({ kind: "b" }).then(v), v];`,
      [true, false, "_m", "v"],
    ],
    [
      "values with the name of an imported type: a function, a global",
      `${EQ}import { eqBig, Only, Response, type Big } from "./lib.js";
const b: Big = { a: 1, tags: [] };
function Only(n: number): Only { return { n }; }
const typed: Response = { body: "b" };
export const result = [Only(3).n, new Response("x").status, typed.body, summon<Eq<Big>>().equals(b, b)];`,
      [3, 200, "b", true],
    ],
    [
      "an extension with the name of an imported type",
      `import { Only } from "./lib.js";
/** @extension */
function Only(n: number): number { const m = n * 2; return m; }
const typed: Only = { n: 1 };
export const result = [(3).Only(), typed.n];`,
      [6, 1],
    ],
    [
      "an instance with the name of an imported type",
      `${EQ}import { Only } from "./lib.js";
interface T { a: Only }
/** @impl Eq<T> */
const Only: Eq<T> = {
  equals: (x: T, y: T) => { const n = x.a.n; return n === y.a.n; },
  notEquals: (x: T, y: T) => { const n = x.a.n; return n !== y.a.n; },
} as Eq<T>;
export const result = summon<Eq<T>>().equals({ a: { n: 1 } }, { a: { n: 1 } });`,
      true,
    ],
    [
      "an import and an exported instance, each beside a namespace of types with its name",
      `${EQ}import { eqBig, type Big } from "./lib.js";
namespace eqBig { export type Key = "a"; }
interface T { a: number }
/** @impl Eq<T> */
export const eqT: Eq<T> = {
  equals: (x: T, y: T) => { const a = x.a; return a === y.a; },
  notEquals: (x: T, y: T) => { const a = x.a; return a !== y.a; },
} as Eq<T>;
export namespace eqT { export type Key = "a"; }
const b: Big = { a: 1, tags: [] };
const keys: [eqBig.Key, eqT.Key] = ["a", "a"];
export const result = [summon<Eq<Big>>().equals(b, b), summon<Eq<T>>().equals({ a: 1 }, { a: 2 }), keys];`,
      [true, false, ["a", "a"]],
    ],
    [
      "an extension in an enum's initializer",
      `import { price, triple } from "./lib.js";
const two = 2;
enum E { price = two.triple(), next = price + 1 }
export const result = [E.price, E.next, price.value];`,
      [6, 7, 1000],
    ],
    [
      "a typeclass's companion, which the file exports",
      `/** @typeclass */
export interface Size<A> { size(a: A): number }
export const result = typeof Size;`,
      "object",
    ],
    [
      "names of the user's beside it: a namespace in two blocks, a shadowed import, an exported let",
      `${EQ}import { eqBig, price, type Big } from "./lib.js";
const b: Big = { a: 1, tags: [] };
namespace N { export const price = 5; }
namespace N { export const twice = price * 2; }
const own = (price: number) => { for (const eqBig of [price]) return eqBig; };
const late = () => { const before = typeof price; if (before) { var price = 4; } return [before, price]; };
export let count = 1;
count += 2;
export const result = [summon<Eq<Big>>().equals(b, b), N.twice, own(3), late(), price.value, count];`,
      [true, 10, 3, ["undefined", 4], 1000, 3],
    ],
    [
      "a constructor that a derive declares",
      `import { match, type Destructure } from "@typesugar/std";
/** @derive(Destructure) */
export type Shape = { kind: "circle"; r: number } | { kind: "box"; w: number };
const area = (s: Shape) => match(s).case(Circle(r)).then(r * r).case(Box(w)).then(w);
export const result = [area(Circle(2)), area(Box(5))];`,
      [4, 5],
    ],
    [
      "a derived instance, imported and used by an operator",
      `import "@typesugar/std/syntax/eq/ops";
import type { Point } from "./lib.js";
const p: Point = { x: 1, y: 2 }, q: Point = { x: 1, y: 2 };
export const result = p === q;`,
      true,
    ],
    [
      "a derived instance, for a program without macros",
      `import * as lib from "./lib.js";
export const result = Object.keys((lib as unknown as { Point: object }).Point);`,
      ["Eq"],
    ],
  ])("%s", (_name, main, expected) => {
    const out = emit(main, ts.ModuleKind.CommonJS);
    expect(load(out, "main.js").result, out["main.js"]).toEqual(expected);
  });
});

it.each([ts.ModuleKind.CommonJS, ts.ModuleKind.ESNext])(
  "a name in generated code that a namespace exports, in module format %s",
  (module) => {
    const out = emit(
      `import "typesugar";
export namespace N {
  export interface V { n: number }
  /** @extension */
  export const twice = (a: V): V => { const n = a.n * 2; return { n }; };
  export const v: V = { n: 2 };
  export const w = v.twice().n;
}`,
      module
    );
    expect(out["main.js"]).toContain("N.w = N.twice(N.v).n;");
  }
);

it("leaves the names of an ES module alone", () => {
  const out = emit(
    `${EQ}import { eqBig, type Big } from "./lib.js";
const e = summon<Eq<Big>>();
export const result = e.equals({ a: 1, tags: [] }, { a: 1, tags: [] });`,
    ts.ModuleKind.ESNext
  );
  expect(out["main.js"]).toContain("const e = eqBig;");
});
