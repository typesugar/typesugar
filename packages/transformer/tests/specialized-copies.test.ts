/**
 * What a specialized copy of a function may be made of, where it goes, and
 * which types it has (PEP-074). Each case is transformed, checked by
 * TypeScript in its expanded form, and run.
 */
import { afterAll, describe, expect, it } from "vitest";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import * as ts from "typescript";
import { transformCode } from "@typesugar/transformer-core";
import {
  run,
  transformAll,
  transformErrors,
  typecheck,
  type Files,
} from "./external-types-harness.js";

const EQ = `/** @typeclass */
interface Eq<A> { equals(a: A, b: A): boolean }
/** @impl Eq<number> */
const eqId: Eq<number> = { equals: (a, b) => a === b };
/** @impl Eq<string> */
const eqName: Eq<string> = { equals: (a, b) => a.toLowerCase() === b.toLowerCase() };
`;

/** The calls in `code` that still pass an instance named `eq…`. */
const passes = (code: string) => /\(.*\beq[A-Z]\w*\)/.test(code.replace(/^.*\bequals:.*$/gm, ""));
const copies = (code: string) => code.match(/^(?:async )?function __typesugar___\w+/gm) ?? [];

/** Transform `source`, require that its expansion type-checks, and run it. */
function expand(source: string, others: Files = {}) {
  const files = { "main.ts": EQ + source, ...others };
  const t = transformAll(files);
  expect(transformErrors(t)).toEqual({});
  expect(typecheck(t.code)).toEqual([]);
  return {
    code: t.code["main.ts"],
    hints: t.diagnostics["main.ts"].filter((d) => /specializ/i.test(d)).join("\n"),
    exports: run(t.code, "main.ts"),
  };
}

const CONTAINS = `function contains<A>(xs: A[], x: A, E: Eq<A>): boolean {
  return xs.some((y) => E.equals(y, x));
}
`;

it("a function that uses the macro of an exported object isn't copied", () => {
  const r = expand(`import { config } from "typesugar";
function same<A>(a: A, b: A, E: Eq<A>): string {
  return E.equals(a, b) + config.when("no.such.setting", " on", " off");
}
export const r = same("a", "A", eqName);`);
  expect(r.hints).toContain("it uses the macro 'config.when'");
  expect(copies(r.code)).toEqual([]);
  expect(r.exports.r).toBe("true off");
});

describe("a function that can change isn't copied", () => {
  it.each([
    ["a let", `let has = <A>(xs: A[], x: A, E: Eq<A>): boolean => xs.some((y) => E.equals(y, x));`],
    ["a function that is assigned to", `${CONTAINS.replace("contains", "has")}`],
  ])("%s", (_, declaration) => {
    const r = expand(`${declaration}
export const before = has([1], 1, eqId);
// @ts-ignore a function can be assigned to in JavaScript
has = () => false;
export const after = has([1], 1, eqId);`);
    expect([r.exports.before, r.exports.after]).toEqual([true, false]);
    expect(copies(r.code)).toEqual([]);
  });
});

describe("where a copy goes", () => {
  it("is one function at the top of the module, for every call with the same types", () => {
    const r = expand(`${CONTAINS}
export function one(ids: number[]) { return contains(ids, 1, eqId); }
export function two(ids: number[]) { return () => { if (ids.length) { return contains(ids, 2, eqId); } return false; }; }
export const three = contains([3], 3, eqId);`);
    expect(copies(r.code), r.hints).toHaveLength(1);
    expect(passes(r.code)).toBe(false);
    expect([r.exports.one([1]), r.exports.two([1])(), r.exports.three]).toEqual([
      true,
      false,
      true,
    ]);
  });

  it("is another one for another instance, or for another type", () => {
    const r = expand(`/** @impl Eq<number | string> */
const eqAny: Eq<number | string> = { equals: (a, b) => a === b };
${CONTAINS}
export const all = [
  contains([1], 1, eqId),
  contains(["A"], "a", eqName),
  contains<number>([1], 1, eqAny),
  contains<number | string>([1, "a"], "a", eqAny),
];`);
    expect(copies(r.code)).toHaveLength(4);
    expect(r.exports.all).toEqual([true, true, true, true]);
  });

  it("exists before a call above the function", () => {
    const r = expand(`export const early = contains([1], 1, eqId);\n${CONTAINS}`);
    expect(copies(r.code), r.hints).toHaveLength(1);
    expect(r.exports.early).toBe(true);
  });

  it("exists when another module of an import cycle calls first", () => {
    const files: Files = {
      "main.ts": `${EQ}import { seen } from "./other.js";
${CONTAINS}
export function hasOne(ids: number[]): boolean { return contains(ids, 1, eqId); }
export const result = seen;`,
      "other.ts": `import { hasOne } from "./main.js";
export const seen: boolean = hasOne([1]);`,
    };
    const t = transformAll(files);
    expect(typecheck(t.code)).toEqual([]);
    expect(copies(t.code["main.ts"])).toHaveLength(1);
    expect(run(t.code, "main.ts").result).toBe(true);
  });
});

describe("a copy uses only what the top of the module has", () => {
  it("copies a function declared in a function, when all it uses is there", () => {
    const r = expand(
      `export function outer(ids: number[]) {\n${CONTAINS}  return contains(ids, 1, eqId);\n}`
    );
    expect(copies(r.code), r.hints).toHaveLength(1);
    expect(r.exports.outer([1])).toBe(true);
  });

  it.each([
    [
      "a local of the function around it",
      "'offset'",
      `export function f(offset: number) {
  const near = <A>(xs: A[], x: A, E: Eq<A>): boolean => offset > 0 && xs.some((y) => E.equals(y, x));
  return near([1], 1, eqId);
}`,
    ],
    [
      "a name that is something else at the top",
      "'limit'",
      `const limit = -1;
export function f(limit: number) {
  const near = <A>(xs: A[], x: A, E: Eq<A>): boolean => xs.length <= limit && xs.some((y) => E.equals(y, x));
  return near([1], 1, eqId) && limit !== undefined;
}`,
    ],
    [
      "a private member of its namespace",
      "'max'",
      `namespace N {
  const max = 5;
  function near<A>(xs: A[], x: A, E: Eq<A>): boolean { return xs.length <= max && xs.some((y) => E.equals(y, x)); }
  export const go = (n: number) => near([n], n, eqId);
}
export const f = N.go;`,
    ],
    [
      "a type declared in the function around it",
      "'Ids'",
      `export function f(n: number) {
  type Ids = number[];
  const near = (xs: Ids, x: number, E: Eq<number>): boolean => xs.some((y) => E.equals(y, x));
  return near([n], n, eqId);
}`,
    ],
    [
      "a type argument declared there",
      "'Local'",
      `export function f(n: number) {
  interface Local { id: number }
  /** @impl Eq<Local> */
  const eqLocal: Eq<Local> = { equals: (a, b) => a.id === b.id };
  const local: Local = { id: n };
  return contains([local], local, eqLocal);
}
${CONTAINS}`,
    ],
  ])("passes the instance for %s", (_, name, source) => {
    const r = expand(source);
    expect(copies(r.code)).toEqual([]);
    expect(r.hints).toContain(name);
    expect(r.exports.f(3)).toBe(true);
  });

  it("passes the instance to a function with a \`this\` parameter", () => {
    const r =
      expand(`function has<A>(this: void, x: A, y: A, E: Eq<A>): boolean { return E.equals(x, y); }
export const r = has(1, 1, eqId);`);
    expect(copies(r.code)).toEqual([]);
    expect(r.exports.r).toBe(true);
  });
});

it("passes an instance that no parameter takes, without a warning", () => {
  const r = expand(`function log(...xs: unknown[]): number { return xs.length; }
export const n = log("a", 1, eqId);`);
  expect(copies(r.code)).toEqual([]);
  expect(r.hints).toBe("");
  expect(r.exports.n).toBe(3);
});

it("copies when only a callback's type has a \`this\`", () => {
  const r =
    expand(`function has<A>(x: A, y: A, then: (this: void, b: boolean) => boolean, E: Eq<A>): boolean { return then(E.equals(x, y)); }
export const r = has(1, 1, (b) => b, eqId);`);
  expect(copies(r.code), r.hints).toHaveLength(1);
  expect(r.exports.r).toBe(true);
});

it("makes one copy for an instance that is filled in and one that is passed", () => {
  const r = expand(`import { implicit } from "typesugar";
function same<A>(x: A, y: A, E: Eq<A> = implicit()): boolean { return E.equals(x, y); }
export const all = [same(1, 2), same(3, 3, eqId)];`);
  expect(r.exports.all).toEqual([false, true]);
  expect(copies(r.code), r.hints).toHaveLength(1);
});

describe("the name of the function itself", () => {
  // The copy has another name, so where the original's isn't at the top, it is out of reach.
  it.each([
    [
      "calls itself inside a function",
      `export function f(n: number) {
  function has<A>(xs: A[], x: A, E: Eq<A>): boolean {
    return xs.length > 0 && (E.equals(xs[0], x) || has(xs.slice(1), x, E));
  }
  return has([1, n], n, eqId);
}`,
    ],
    [
      "reads itself inside a function",
      `export function f(n: number) {
  function has<A>(x: A, y: A, E: Eq<A>): boolean { return has.length === 3 && E.equals(x, y); }
  return has(n, n, eqId);
}`,
    ],
    [
      "names itself in a type",
      `export function f(n: number) {
  function has<A>(x: A, y: A, E: Eq<A>, next?: typeof has): boolean { return !next && E.equals(x, y); }
  return has(n, n, eqId);
}`,
    ],
    [
      "is a named function expression",
      `const has = function inner<A>(xs: A[], x: A, E: Eq<A>): boolean {
  return xs.length > 0 && (E.equals(xs[0], x) || inner(xs.slice(1), x, E));
};
export const f = (n: number) => has([1, n], n, eqId);`,
    ],
    [
      "is in a namespace",
      `namespace N {
  function has<A>(xs: A[], x: A, E: Eq<A>): boolean {
    return xs.length > 0 && (E.equals(xs[0], x) || has(xs.slice(1), x, E));
  }
  export const go = (n: number) => has([1, n], n, eqId);
}
export const f = N.go;`,
    ],
  ])("is out of reach when it %s", (_, source) => {
    const r = expand(source);
    expect(copies(r.code)).toEqual([]);
    expect(r.exports.f(3)).toBe(true);
  });
});

describe("a method's own names", () => {
  it("aren't taken for the function's", () => {
    const r = expand(`const norm = (s: string) => s.toLowerCase();
/** @impl Eq<string> */
const eqNorm: Eq<string> = { equals: (a, b) => norm(a) === norm(b) };
function same<A>(x: A, y: A, norm: number, E: Eq<A>): boolean { return norm > 0 && E.equals(x, y); }
function local<A>(x: A, y: A, E: Eq<A>): boolean {
  const norm = 1;
  const both = E.equals(x, y);
  return both && norm > 0;
}
export const all = [same("A", "a", 1, eqNorm), local("A", "a", eqNorm)];`);
    expect(copies(r.code)).toEqual([]);
    expect(r.exports.all).toEqual([true, true]);
  });
});

describe("the types of a copy", () => {
  it("aren't written when they name a type parameter around the call", () => {
    const r = expand(`${CONTAINS}
interface T { other: string }
/** @impl Eq<unknown> */
const eqAny: Eq<unknown> = { equals: (a, b) => a === b };
export function f<T>(x: T): boolean { return contains<T>([x], x, eqAny); }
export class Box<T> {
  constructor(readonly value: T) {}
  same(): boolean { return contains<this>([this], this, eqAny); }
}
export const t: T = { other: "" };
export const all = [f(1), new Box(1).same()];`);
    expect(copies(r.code)).toEqual([]);
    expect(r.exports.all).toEqual([true, true]);
  });

  it("aren't guessed for a const whose declared type is generic", () => {
    const r = expand(`type Same = <A>(x: A, y: A, E: Eq<A>) => boolean;
const same: Same = <A>(x: A, y: A, E: Eq<A>) => { const z: A = x; return E.equals(z, y); };
export const r = same(1, 1, eqId);`);
    expect(copies(r.code)).toEqual([]);
    expect(r.hints).toContain("its declared type hides what 'A' is at the call");
    expect(r.exports.r).toBe(true);
  });

  it("follow a const's declared type where that says something else", () => {
    const r = expand(`type Run = (x: number, y: number, E: Eq<number>) => void;
const run: Run = (x, y, E) => E.equals(x, y);
type Rest = (E: Eq<number>, ...xs: number[]) => boolean;
const plain: Rest = (E, x, y) => E.equals(x, y);
type Plain = (E: Eq<number>, x: number, y: number) => boolean;
const rest: Plain = (E, ...xs) => E.equals(xs[0], xs[1]);
run(1, 1, eqId);
export const all = [plain(eqId, 1, 1), rest(eqId, 2, 2)];`);
    expect(r.exports.all).toEqual([true, true]);
  });

  it.each([
    [
      "returns something its declared type calls void",
      "declared type says 'void'",
      `const check: (x: number, E: Eq<number>) => void = (x, E) => E.equals(x, 1);
function run(): void { return check(1, eqId); }
export const r = run() === undefined;`,
    ],
    [
      "maps the keys of another type parameter",
      "computed from 'K'",
      `function upd<A, K extends keyof A>(o: A, p: { [P in K]: A[P] }, E: Eq<number>): number { return E.equals(1, 1) ? Object.keys(p).length : 0; }
export const r = upd<{ a?: number; b?: number }, "a" | "b">({}, { a: 1 }, eqId) === 1;`,
    ],
    [
      "tests the type of a value",
      "it tests which type a value of 'A' has",
      `function size<A>(x: A, E: Eq<A>): number { return typeof x === "string" ? x.length : E.equals(x, x) ? 1 : 0; }
export const r = size(5, eqId) === 1;`,
    ],
    [
      "asks a type guard",
      "it tests which type a value of 'A' has",
      `const isText = (x: unknown): x is string => typeof x === "string";
function size<A>(x: A | null, E: Eq<A>): number { return isText(x) ? x.length : x !== null && E.equals(x, x) ? 1 : 0; }
export const r = size(5, eqId) === 1;`,
    ],
  ])("aren't written for a function that %s", (_, reason, source) => {
    const r = expand(source);
    expect(copies(r.code)).toEqual([]);
    expect(r.hints).toContain(reason);
  });

  it("are written in a conditional type that has one answer for them", () => {
    const r =
      expand(`function first<A>(x: A, y: A, tag: A extends string ? "s" : "n", E: Eq<A>): boolean { return !!tag && E.equals(x, y); }
export const r = first(1, 1, "n", eqId);`);
    expect(copies(r.code), r.hints).toHaveLength(1);
    expect(r.exports.r).toBe(true);
  });

  it("are written for a function that only gives the name of a type", () => {
    const r =
      expand(`function kind<A>(x: A, E: Eq<A>): string { return E.equals(x, x) ? typeof x : ""; }
export const r = kind(1, eqId);`);
    expect(copies(r.code), r.hints).toHaveLength(1);
    expect(r.exports.r).toBe("number");
  });

  it("don't lose an argument to a rest parameter or a spread", () => {
    const r = expand(`/** @typeclass */
interface M<A> { m(...xs: A[]): number }
/** @impl M<number> */
const rest: M<number> = { m: (a, b = 9, ...more) => more.length };
/** @impl M<number> */
const first: M<number> = { m: (a) => a };
const o = { reads: 0, get v() { return ++this.reads; } };
function four<A>(a: A, T: M<A>): number { return T.m(a, a, a, a); }
function spread<A>(a: A, T: M<A>): number { return T.m(...[], a); }
export const all = [four(1, rest), rest.m(1, 2, 3, 4), spread(5, first), first.m(...[], 5), first.m(1, o.v), o.reads];`);
    expect(r.exports.all).toEqual([2, 2, 5, 5, 1, 1]);
  });

  it("fit a method with fewer parameters than its typeclass", () => {
    const r = expand(`/** @impl Eq<boolean> */
const eqAll: Eq<boolean> = { equals: () => true };
function same<A>(x: A, y: A, E: Eq<A>): boolean { return E.equals(x, y); }
export const r = same(true, false, eqAll);`);
    expect(copies(r.code), r.hints).toHaveLength(1);
    expect(r.code).toMatch(/return true;|=> true/);
    expect(r.exports.r).toBe(true);
  });

  it("are the literal types where the function gives them back", () => {
    const r = expand(`type One = 1 | 2;
/** @impl Eq<One> */
const eqOne: Eq<One> = { equals: (a, b) => a === b };
function pick<A>(x: A, y: A, E: Eq<A>) { return E.equals(x, y) ? x : y; }
function tell<A>(x: A, y: A, to: (a: A) => void, E: Eq<A>): boolean { to(x); return E.equals(x, y); }
export const picked: One = pick<One>(1, 1, eqOne);
export const inferred: One = pick(1 as One, 2 as One, eqOne);
export const seen: One[] = [];
export const told = tell(1 as One, 2 as One, (a) => { const b: One = a; seen.push(b); }, eqOne);`);
    expect([r.exports.picked, r.exports.inferred, r.exports.seen, r.exports.told]).toEqual([
      1,
      2,
      [1],
      false,
    ]);
  });

  it("are shared by calls with other numbers, where nothing can tell", () => {
    const r = expand(`function same<A>(x: A, y: A, E: Eq<A>): boolean { return E.equals(x, y); }
export const all = [same(1, 2, eqId), same(3, 3, eqId)];`);
    expect(copies(r.code), r.hints).toHaveLength(1);
    expect(r.exports.all).toEqual([false, true]);
  });

  it("aren't written where a type computed from them would change", () => {
    const r = expand(`/** @impl Eq<number | string> */
const eqAny: Eq<number | string> = { equals: (a, b) => a === b };
type NS = number | string;
function has<A>(x: A, y: A, E: Eq<A>): boolean {
  const wrap = (a: A) => [a] as unknown as A extends string ? string[] : number[];
  return wrap(x).length === 1 && E.equals(x, y);
}
export const r = has<NS>(1 as NS, 1 as NS, eqAny);`);
    expect(copies(r.code)).toEqual([]);
    expect(r.hints).toContain("computed from 'A'");
    expect(r.exports.r).toBe(true);
  });

  it("replace the type parameters, in the body too", () => {
    const r = expand(`function keep<A>(xs: readonly A[], x: A, E: Eq<A>): A[] {
  const kept: A[] = xs.filter((y) => E.equals(y, x));
  const again = (more: A): A[] => [...kept, more];
  return again(x) as A[];
}
const ids: number[] = [1, 2];
export const kept: number[] = keep(ids, 1, eqId);`);
    expect(r.code).toContain("const kept: number[]");
    expect(r.code).toContain("(more: number): number[]");
    expect(r.code).toContain("xs: readonly number[]");
    expect(r.exports.kept).toEqual([1, 1]);
  });

  it("come from the declared type of a const, where the function leaves them out", () => {
    const r =
      expand(`type Finder = (xs: number[], x: number, E: Eq<number>, from?: number) => number | undefined;
const find: Finder = (xs, x, E, from) => xs.slice(from).find((y) => E.equals(y, x));
export const found = [find([1, 2], 2, eqId), find([1, 2], 1, eqId, 1)];`);
    expect(copies(r.code), r.hints).toHaveLength(1);
    expect(r.code).toMatch(/from\?: number/);
    expect(r.exports.found).toEqual([2, undefined]);
  });

  it("keep an optional parameter, a default and a rest", () => {
    const r =
      expand(`function count<A>(E: Eq<A>, x: A, from?: number, step = 1, ...xs: A[]): number {
  return xs.slice(from).filter((y) => E.equals(y, x)).length * step;
}
export const counts = [count(eqId, 1), count(eqId, 1, 0, 2, 1, 1), count(eqId, 1, undefined, undefined, 1)];`);
    expect(r.exports.counts).toEqual([0, 4, 1]);
    expect(passes(r.code)).toBe(false);
  });

  it("leave a type parameter of an inner function alone", () => {
    const r = expand(`function has<A>(xs: A[], x: A, E: Eq<A>): boolean {
  const same = <A>(a: A): A => a;
  return same(xs).some((y) => E.equals(y, x));
}
export const r = has([1], 1, eqId);`);
    expect(r.code).toMatch(/same = <A,?>\(a: A\): A/);
    expect(r.exports.r).toBe(true);
  });

  it("aren't guessed for a function with overloads", () => {
    const r = expand(`function has(x: number, y: number, E: Eq<number>): boolean;
function has(x: string, y: string, E: Eq<string>): boolean;
function has(x: any, y: any, E: Eq<any>): boolean { return E.equals(x, y); }
export const all = [has(1, 1, eqId), has("A", "a", eqName)];`);
    expect(copies(r.code)).toEqual([]);
    expect(r.hints).toContain("overloads");
    expect(r.exports.all).toEqual([true, true]);
  });
});

// Packages are told apart by their package.json, so these are real files.
describe("a package's code stays in the package", () => {
  const made: string[] = [];
  afterAll(() => made.forEach((d) => fs.rmSync(d, { recursive: true, force: true })));

  const SOURCE = `/** @typeclass */
export interface Eq<A> { equals(a: A, b: A): boolean }
/** @impl Eq<number> */
export const eqId: Eq<number> = { equals: (a, b) => a === b };
`;
  const DECLARATION = SOURCE.replace("export const eqId", "export declare const eqId").replace(
    / = \{ equals.*;/,
    ";"
  );

  function inApp(
    kind: "own file" | "linked" | "installed" | "declaration" | "paths",
    main: string
  ) {
    const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "typesugar-copies-")));
    made.push(root);
    const write = (file: string, text: string) => {
      const to = path.join(root, file);
      fs.mkdirSync(path.dirname(to), { recursive: true });
      fs.writeFileSync(to, text);
      return to;
    };
    write("app/package.json", `{"name":"app","type":"module"}`);
    const sibling = kind === "linked" || kind === "paths" ? "points" : "app/node_modules/points";
    if (kind === "own file") {
      write("app/src/points.ts", SOURCE);
    } else {
      const file = kind === "declaration" ? "index.d.ts" : "index.ts";
      write(`${sibling}/package.json`, `{"name":"points","version":"1.0.0","types":"${file}"}`);
      write(`${sibling}/${file}`, kind === "declaration" ? DECLARATION : SOURCE);
    }
    if (kind === "linked") {
      fs.mkdirSync(path.join(root, "app/node_modules"));
      fs.symlinkSync(
        path.join(root, "points"),
        path.join(root, "app/node_modules/points"),
        "junction"
      );
    }
    const from = kind === "own file" ? "./points.js" : "points";
    const text = `import { eqId, type Eq } from "${from}";\n${main}`;
    const fileName = write("app/src/main.ts", text);
    const program = ts.createProgram([fileName], {
      target: ts.ScriptTarget.ES2022,
      module: ts.ModuleKind.ESNext,
      moduleResolution: ts.ModuleResolutionKind.Bundler,
      strict: true,
      noEmit: true,
      skipLibCheck: true,
      types: [],
      ...(kind === "paths" ? { paths: { points: [path.join(root, "points/index.ts")] } } : {}),
    });
    const r = transformCode(text, { fileName, program });
    return { code: r.code, hints: (r.diagnostics ?? []).map((d) => d.message).join("\n") };
  }

  const CALL = `${CONTAINS}export const r = contains([1], 1, eqId);`;

  it("copies for an instance from another file of the project", () => {
    expect(copies(inApp("own file", CALL).code)).toHaveLength(1);
    expect(inApp("own file", `export const r = eqId.equals(1, 2);`).code).toContain("1 === 2");
  });

  it.each(["linked", "installed", "paths"] as const)(
    "passes the instance of a %s package",
    (kind) => {
      const r = inApp(kind, CALL);
      expect(copies(r.code)).toEqual([]);
      expect(r.code).toContain("contains([1], 1, eqId)");
      expect(r.hints).toContain("'eqId' uses another package's code, which stays in that package");
      expect(inApp(kind, `export const r = eqId.equals(1, 2);`).code).toContain(
        "eqId.equals(1, 2)"
      );
    }
  );

  it("passes an instance that is only a declaration", () => {
    const r = inApp("declaration", CALL);
    expect(r.code).toContain("contains([1], 1, eqId)");
    expect(r.hints).toContain("only visible as a declaration");
  });

  it.each([
    ["another name for one", "eqId"],
    ["one with its methods", "{ equals: eqId.equals }"],
  ])("says so for %s of a package's", (_, value) => {
    const r = inApp(
      "linked",
      `/** @impl Eq<number> */\nconst mine: Eq<number> = ${value};\n${CONTAINS}export const r = contains([1], 1, mine);`
    );
    expect(copies(r.code)).toEqual([]);
    expect(r.hints).toContain("'mine' uses another package's code");
  });

  it("asks each method of an instance that is made from a package's", () => {
    const r = inApp(
      "linked",
      `/** @impl Eq<number> */
const mine: Eq<number> = { equals: eqId.equals };
${CONTAINS}export const r = contains([1], 1, mine);
export const same = mine.equals(1, 2);`
    );
    expect(r.code).not.toContain("===");
  });
});

/** The same program, with every call keeping its instance. */
function unspecialized(source: string): string {
  return source.replace(/^export const \w+ = /gm, "// @no-specialize\n$&");
}

describe("any body is copied", () => {
  const LOG = "export const log: unknown[] = [];\n";
  it.each([
    [
      "for…of with a return in it",
      `function f<A>(xs: A[], x: A, E: Eq<A>): A | undefined { for (const y of xs) { if (E.equals(y, x)) return y; } return undefined; }`,
      "f([1, 2], 2, eqId)",
    ],
    [
      "for with a closure over its variable",
      `function f<A>(xs: A[], x: A, E: Eq<A>): boolean[] { const fs: (() => boolean)[] = []; for (let i = 0; i < xs.length; i++) fs.push(() => E.equals(xs[i], x)); return fs.map((g) => g()); }`,
      "f([1, 2], 2, eqId)",
    ],
    [
      "for…in",
      `function f<A>(xs: Record<string, A>, x: A, E: Eq<A>): string[] { const r: string[] = []; for (const k in xs) if (E.equals(xs[k], x)) r.push(k); return r; }`,
      "f({ a: 1, b: 2 }, 2, eqId)",
    ],
    [
      "while, with an effect in the condition",
      `function f<A>(xs: A[], x: A, E: Eq<A>): number { let i = 0; while (i < 9 && !E.equals(xs[i++], x)) log.push(i); return i; }`,
      "f([1, 2], 2, eqId)",
    ],
    [
      "do…while",
      `function f<A>(xs: A[], x: A, E: Eq<A>): number { let i = 0; do { i++; } while (E.equals(xs[i], x)); return i; }`,
      "f([1, 1, 2], 1, eqId)",
    ],
    [
      "labels, break and continue",
      `function f<A>(xs: A[][], x: A, E: Eq<A>): number { let n = 0; rows: for (const ys of xs) for (const y of ys) { if (E.equals(y, x)) continue rows; if (++n > 3) break rows; } return n; }`,
      "f([[1, 2], [3]], 1, eqId)",
    ],
    [
      "switch",
      `function f<A>(y: A, x: A, E: Eq<A>): string { switch (E.equals(y, x)) { case true: return "same"; default: { let s = "other"; s += "!"; return s; } } }`,
      "f(1, 2, eqId)",
    ],
    [
      "try, catch and finally",
      `function f<A>(get: () => A, x: A, E: Eq<A>): string { try { return E.equals(get(), x) ? "same" : "other"; } catch (e) { return String(e); } finally { log.push("done"); } }`,
      "f((): number => { throw 1; }, 2, eqId)",
    ],
    [
      "throw",
      `function f<A>(y: A, x: A, E: Eq<A>): A { if (!E.equals(y, x)) throw new Error("other"); return y; }`,
      "f(2, 2, eqId)",
    ],
    [
      "let and var",
      `function f<A>(xs: A[], x: A, E: Eq<A>): number { var n = 0; let i = 0; for (; i < xs.length; i++) if (E.equals(xs[i], x)) n += i; return n; }`,
      "f([1, 2, 2], 2, eqId)",
    ],
    [
      "early returns that aren't guards",
      `function f<A>(y: A, x: A, E: Eq<A>): string { if (E.equals(y, x)) { log.push("in"); return "same"; } log.push("out"); return "other"; }`,
      "f(1, 2, eqId)",
    ],
    [
      "no return",
      `function f<A>(xs: A[], x: A, E: Eq<A>): void { xs.forEach((y) => { log.push(E.equals(y, x)); }); }`,
      "f([1, 2], 2, eqId)",
    ],
    [
      "async, with for await",
      `async function f<A>(xs: Promise<A>[], x: A, E: Eq<A>): Promise<number> { let n = 0; for await (const y of xs) if (E.equals(y, x)) n++; return n; }`,
      "await f([Promise.resolve(2)], 2, eqId)",
    ],
    [
      "a class and a type of its own",
      `function f<A>(xs: A[], x: A, E: Eq<A>): number { type P = { v: A }; class Box { constructor(readonly v: A) {} } let n = 0; for (const y of xs) { const p: P = new Box(y); if (E.equals(p.v, x)) n++; } return n; }`,
      "f([1, 2], 2, eqId)",
    ],
  ])("%s", async (_, declaration, call) => {
    const source = `${LOG}${declaration}\nexport const result = ${call.replace("await ", "")};`;
    const r = expand(source);
    expect(r.hints).toBe("");
    expect(copies(r.code), r.hints).toHaveLength(1);
    expect(passes(r.code)).toBe(false);
    const plain = expand(unspecialized(source));
    expect(copies(plain.code)).toEqual([]);
    expect(await r.exports.result).toEqual(await plain.exports.result);
    expect(r.exports.log).toEqual(plain.exports.log);
  });

  it("not one that gives its instance parameter another value, or passes it on", () => {
    const r = expand(`function flips<A>(xs: A[], E: Eq<A>): boolean {
  let r = true;
  for (const x of xs) { r = E.equals(x, x); E = { equals: () => false }; }
  return r;
}
function deep<A>(xs: A[], n: number, E: Eq<A>): boolean {
  for (let i = 0; i < n; i++) if (!deep(xs, i, E)) return false;
  return E.equals(xs[0], xs[0]);
}
export const all = [flips([1, 2], eqId), deep([1], 2, eqId)];`);
    expect(copies(r.code)).toEqual([]);
    expect(r.hints).toMatch(/flips skipped — the body needs the instance itself/);
    expect(r.hints).toMatch(/deep skipped — the body needs the instance itself/);
    expect(r.exports.all).toEqual([false, true]);
  });
});

describe("a variable of a copy has the type it has in the source", () => {
  const MONOID = `/** @typeclass */
interface Mon<A> { empty(): A; combine(a: A, b: A): A }
type Shape = { kind: "none" } | { kind: "one"; n: number };
type Light = "red" | "green";
/** @impl Mon<Shape> */
const monShape: Mon<Shape> = { empty: () => ({ kind: "none" }), combine: (a, b) => (b.kind === "one" ? b : a) };
/** @impl Mon<Light> */
const monLight: Mon<Light> = { empty: () => "red", combine: (a, b) => (a === "green" ? a : b) };
/** @impl Mon<number[]> */
const monList: Mon<number[]> = { empty: () => [], combine: (a, b) => [...a, ...b] };
/** @impl Mon<number | null> */
const monNull: Mon<number | null> = { empty: () => null, combine: (a, b) => a ?? b };
`;
  // Without it, `let r = { kind: "none" }` has the type `{ kind: string }`.
  it.each([
    ["let", `let r = M.empty(); for (const x of xs) r = M.combine(r, x); return r;`],
    ["const", `const r = M.empty(); return xs.length > 0 ? M.combine(xs[0], r) : r;`],
    [
      "an array",
      `const rs = [M.empty()]; for (const x of xs) rs.push(M.combine(rs[0], x)); return rs[rs.length - 1];`,
    ],
    [
      "a pattern",
      `let [r, n] = [M.empty(), 0]; for (const x of xs) { r = M.combine(r, x); n++; } return r;`,
    ],
    ["a declared type", `const r: A = M.empty(); return M.combine(M.combine(xs[0], r), r);`],
    ["an assignment", `let r = xs[0]; r = M.empty(); return M.combine(xs[0], r);`],
    [
      "a function",
      `const get = () => M.empty(); let r = get(); for (const x of xs) r = M.combine(r, x); return r;`,
    ],
  ])("%s", (_, body) => {
    const r = expand(`${MONOID}
function fold<A>(xs: A[], M: Mon<A>): A { ${body} }
export const all = [
  fold<Shape>([{ kind: "one", n: 1 }], monShape),
  fold<Light>(["green"], monLight),
  fold([[1]], monList),
  fold<number | null>([2], monNull),
];`);
    expect(copies(r.code)).toHaveLength(4);
    expect(r.exports.all).toEqual([{ kind: "one", n: 1 }, "green", [1], 2]);
  });

  it.each([
    ["a nested function's result", `function get() { return M.empty(); } let r = get();`],
    ["a field", `class Box { v = M.empty(); } let r = new Box().v;`],
    ["a property", `const box = { v: M.empty(), xs }; let r = box.v;`],
    [
      "next to a type of a nested generic function",
      `const pair = <B>(b: B) => { const t = { b, e: M.empty() }; return t; }; let r = pair(1).e;`,
    ],
    ["a generic function's argument", `const id = <B>(b: B) => ({ b }); let r = id(M.empty()).b;`],
  ])("through %s", (_, body) => {
    const r = expand(`${MONOID}
function fold<A>(xs: A[], M: Mon<A>): A { ${body} for (const x of xs) r = M.combine(r, x); return r; }
export const all = [fold<Shape>([{ kind: "one", n: 1 }], monShape), fold<Light>(["green"], monLight)];`);
    expect(copies(r.code)).toHaveLength(2);
    expect(r.exports.all).toEqual([{ kind: "one", n: 1 }, "green"]);
  });

  // A type on the variable would stop TypeScript from narrowing through it, or from widening it.
  it.each([
    [
      "a const that narrows",
      `A[]`,
      `const out: A[] = [];
       for (const y of xs) { const same = x !== null && E.equals(x, y); if (same) out.push(x); }
       return out;`,
      [2],
    ],
    [
      "a const whose literal widens",
      `string`,
      `const first = E.equals(xs[0], xs[1]) ? "yes" : "no";
       let s = first;
       const state = { found: first };
       for (const y of xs) if (x !== null && E.equals(y, x)) { s = "maybe"; state.found = s; }
       return state.found;`,
      "maybe",
    ],
  ])("%s", (_, result, body, expected) => {
    const r = expand(`/** @typeclass */
interface Same<A> { equals(a: A, b: A): boolean }
/** @impl Same<number> */
const sameNumber: Same<number> = { equals: (a, b) => a === b };
function f<A>(xs: A[], x: A | null, E: Same<A>): ${result} { ${body} }
export const all = f([1, 2], 2, sameNumber);`);
    expect(copies(r.code), r.hints).toHaveLength(1);
    expect(r.exports.all).toEqual(expected);
  });
});

describe("the type written on a method's code", () => {
  it.each([
    [
      "is before an operator",
      `flag(a: A): 1 | 2 | 4`,
      `flag: (a) => (a > 1 ? 2 : 1)`,
      `number[]`,
      `const m = M.flag(xs[0]) | 4; return [m, M.flag(xs[0]) & 4 ? 1 : 0, M.flag(xs[0]) < M.flag(xs[1]) ? 1 : 0];`,
      [5, 0, 1],
    ],
    [
      "is of a function",
      `inc(): (a: A) => A`,
      `inc: () => (a) => a + 1`,
      `A[]`,
      `const inc = M.inc(); return xs.map((x) => inc(x));`,
      [2, 3],
    ],
    [
      "is unknown",
      `get(a: A): unknown`,
      `get: (a) => a`,
      `unknown`,
      `let u = M.get(xs[0]); if (typeof u === "string") return u.length; u = "s"; return u;`,
      "s",
    ],
    [
      "is before ??",
      `best(a: A, b: A): A | null`,
      `best: (a, b) => (a === b ? null : a)`,
      `A[]`,
      `const p = [M.best(xs[0], xs[0]) ?? xs[1]]; return p;`,
      [2],
    ],
    [
      "is of an argument to an array without a type",
      `mk(a: A): { kind: "x"; a: A }`,
      `mk: (a) => ({ kind: "x", a })`,
      `{ kind: "x"; a: A }[]`,
      `const rs = []; rs.push(M.mk(xs[0])); return rs;`,
      [{ kind: "x", a: 1 }],
    ],
    [
      "is wider than the parameter's",
      `mk(a: A): { s: string; a: A }`,
      `mk: (a) => ({ s: "ok", a })`,
      `string`,
      `const take = (t: { s: string }) => t.s; return take(M.mk(xs[0]));`,
      "ok",
    ],
    [
      "is wider than the function's result",
      `mk(a: A): { s: string; a: A }`,
      `mk: (a) => ({ s: "ok", a })`,
      `{ s: string }`,
      `return M.mk(xs[0]);`,
      { s: "ok", a: 1 },
    ],
  ])("%s", (_, member, code, result, body, expected) => {
    const r = expand(`/** @typeclass */
interface Tc<A> { ${member} }
/** @impl Tc<number> */
const tc: Tc<number> = { ${code} };
function f<A>(xs: A[], M: Tc<A>): ${result} { ${body} }
export const all = f([1, 2], tc);`);
    expect(copies(r.code), r.hints).toHaveLength(1);
    expect(r.exports.all).toEqual(expected);
  });
});

describe("the check of a copy accepts what the source may do", () => {
  const POINT = `interface Pt { x: number }
/** @typeclass */
interface Guard<A> { is(v: unknown): v is A; pick(v: unknown, not: string): v is A; show(a: A): string }
/** @impl Guard<Pt> */
const guard: Guard<Pt> = {
  is: (v): v is Pt => !!v && Object.keys(v as object).includes("x"),
  pick: (v, not): v is Pt => not !== v && Object.keys(v as object).includes("x"),
  show: (a) => "x" + a.x.toFixed(),
};
const pt: Pt = { x: 1 };
`;
  it.each([
    ["if", `const r: A[] = []; for (const x of xs) if (M.is(x)) r.push(x); return r;`, [{ x: 1 }]],
    ["filter", `return xs.filter((x) => M.is(x));`, [{ x: 1 }]],
    [
      "a guard with another argument",
      `const r: A[] = []; for (const x of xs.slice(1)) if (M.pick(x, "no")) r.push(x); return r;`,
      [{ x: 1 }],
    ],
    ["not", `for (const x of xs) { if (!M.is(x)) continue; return [x]; } return [];`, [{ x: 1 }]],
  ])("a type guard narrows: %s", (_, body, expected) => {
    const r = expand(`${POINT}
function points<A>(xs: unknown[], one: A, M: Guard<A>): A[] { ${body} }
export const all = points([null, "a", pt], pt, guard);`);
    expect(copies(r.code), r.hints).toHaveLength(1);
    expect(r.exports.all).toEqual(expected);
  });

  it.each([
    ["any", "(v: any): v is Pt => v?.x !== undefined", "xs: any[]", "M.is(x)"],
    ["any, for an unknown", "(v: any): v is Pt => v?.x !== undefined", "xs: unknown[]", "M.is(x)"],
    [
      "less than the typeclass",
      "(v: Pt | string): v is Pt => !!v && typeof v !== 'string'",
      "xs: unknown[]",
      "M.is(x)",
    ],
    [
      "a rest parameter",
      "(v, ...o): v is Pt => !!v && v !== o[0]",
      "xs: unknown[]",
      `M.is(x, "a")`,
    ],
  ])("a type guard has the parameters of its code: %s", (_, is, xs, call) => {
    const r = expand(`interface Pt { x: number }
/** @typeclass */
interface Guard<A> { is(v: unknown, ...not: string[]): v is A }
/** @impl Guard<Pt> */
const guard: Guard<Pt> = { is: ${is} };
function points<A>(${xs}, M: Guard<A>): A[] { const r: A[] = []; for (const x of xs) if (${call}) r.push(x); return r; }
export const all = points([null, "a", { x: 1 }], guard);`);
    expect(copies(r.code), r.hints).toHaveLength(1);
    expect(r.exports.all).toEqual([{ x: 1 }]);
  });

  it.each([
    ["Json", "is(j)"],
    ["Nest<A>", "is<A>(j)"],
    ["Grow<A> | null", "is<A>(j)"],
  ])("a type guard for a recursive type: %s, %s", (type, call) => {
    const r = expand(`type Json = string | number | Json[] | { [k: string]: Json };
type Nest<T> = T | Nest<T>[] | Nest<Nest<T>>[];
type Grow<T> = T | [Grow<Grow<T>>?];
function is<A>(v: unknown): v is ${type} { return typeof v === "string"; }
function f<A>(xs: A[], j: unknown, E: Eq<A>) { return ${call} && E.equals(xs[0], xs[1]); }
export const all = f([1, 1], "a", eqId);`);
    expect(copies(r.code), r.hints).toHaveLength(1);
    expect(r.exports.all).toBe(true);
  });

  it("a type guard keeps the types of its code's callbacks", () => {
    const r = expand(`interface Pt { x: number }
/** @typeclass */
interface Guard<A> { all(v: unknown): v is A[] }
/** @impl Guard<Pt> */
const guard: Guard<Pt> = { all: (v: Pt[]): v is Pt[] => v.every((p) => p.x > 0) };
function f<A>(xs: { x: number }[], M: Guard<A>): number { return M.all(xs) ? 1 : 0; }
export const all = f([{ x: 3 }], guard);`);
    expect(copies(r.code), r.hints).toHaveLength(1);
    expect(r.exports.all).toBe(1);
  });

  it("a type guard on a value of the call's type keeps the types of its code's callbacks", () => {
    const r = expand(`interface C { kind: "c"; ps: number[] }
type Shape = C | { kind: "s" };
/** @typeclass */
interface Big<A> { big(a: A): a is A & C }
/** @impl Big<Shape> */
const big: Big<Shape> = { big: (a: Shape): a is C => a.kind === "c" && a.ps.every((p) => p > 0) };
function f<A>(xs: A[], M: Big<A>): number { let n = 0; for (const x of xs) if (M.big(x)) n += x.ps.length; return n; }
export const all = f<Shape>([{ kind: "s" }, { kind: "c", ps: [1, 2] }], big);`);
    expect(copies(r.code), r.hints).toHaveLength(1);
    expect(r.exports.all).toBe(2);
  });

  it("a type guard called where the call's type is hidden: no copy", () => {
    const r = expand(`${POINT}
function f<A>(xs: unknown[], M: Guard<A>): A[] {
  const r: A[] = [];
  for (const x of xs) { type Pt = string; const s: Pt = ""; if (M.is(x) && s === "") r.push(x); }
  return r;
}
export const all = f([pt, 1], guard);`);
    expect(r.hints).toContain("it has a 'Pt' of its own");
    expect(r.exports.all).toEqual([{ x: 1 }]);
  });

  it("a type guard says what the call's type is made into", () => {
    const r = expand(`interface Pt { x: number }
interface A { other: string }
/** @typeclass */
interface Guard<A> { all(v: unknown): v is A[]; show(a: A): number }
/** @impl Guard<Pt> */
const guard: Guard<Pt> = { all: (v): v is Pt[] => Array.isArray(v) && v.length > 0, show: (a) => a.x };
function first<A>(v: unknown, M: Guard<A>): number { return M.all(v) ? M.show(v[0]) : 0; }
export const all = first([{ x: 3 }], guard);
export const a: A = { other: "" };`);
    expect(copies(r.code), r.hints).toHaveLength(1);
    expect(r.exports.all).toBe(3);
  });

  it("a type guard whose type has no name where the copy goes, or another one, is only its code", () => {
    const r = expand(
      `import { guard, type Guard } from "./pt.js";
function count<A>(xs: unknown[], M: Guard<A>): number { return xs.filter((x) => M.is(x)).length; }
interface Shape { n: number }
/** @impl Guard<Shape> */
const shapes: Guard<Shape> = { is: (v): v is Shape => !!v && Object.keys(v as object).includes("n") };
function local<A>(x: any, M: Guard<A>): number {
  type Shape = { z: string };
  const s: Shape = { z: "z" };
  return M.is(x) ? 1 + s.z.length : 0;
}
export const all = [count([{ x: 1 }, 2], guard), local({ n: 1 }, shapes)];`,
      {
        "pt.ts": `interface Pt { x: number }
/** @typeclass */
export interface Guard<A> { is(v: unknown): v is A }
/** @impl Guard<Pt> */
export const guard: Guard<Pt> = { is: (v): v is Pt => !!v && Object.keys(v as object).includes("x") };
`,
      }
    );
    expect(copies(r.code)).toHaveLength(2);
    expect(copies(r.code).join()).toMatch(/count.*local/);
    expect(r.code).not.toMatch(/__ is (Pt|Shape)/);
    expect(r.exports.all).toEqual([1, 2]);
  });

  it("a type guard narrows to a type that only the instance names", () => {
    const r = expand(`${POINT}
function shown<A>(x: unknown, M: Guard<A>): string { return M.is(x) ? M.show(x) : "none"; }
export const all = [shown(pt, guard), shown("a", guard)];`);
    expect(copies(r.code), r.hints).toHaveLength(1);
    expect(r.exports.all).toEqual(["x1", "none"]);
  });

  it.each([
    ["string", `(v) => typeof v === "string"`, `typeof x === "string"`, `"a"`, ["a"]],
    ["string", `(v): v is string => typeof v === "string"`, `typeof x === "string"`, `"a"`, ["a"]],
    [
      "RegExp",
      `(v): v is RegExp => { return v instanceof RegExp; }`,
      `x instanceof RegExp`,
      `/a/`,
      [/a/],
    ],
  ])(
    "a type guard whose code narrows by itself is that code: %s, %s",
    (type, is, code, x, expected) => {
      const r = expand(`/** @typeclass */
interface Guard<A> { is(v: unknown): v is A }
/** @impl Guard<${type}> */
const guard: Guard<${type}> = { is: ${is} };
function those<A>(xs: unknown[], M: Guard<A>): A[] {
  const r: A[] = [];
  for (const x of xs) if (M.is(x)) r.push(x);
  return r;
}
export const all = those([1, ${x}], guard);`);
      expect(r.code).toContain(`if (${code})`);
      expect(r.exports.all).toEqual(expected);
    }
  );

  it.each([
    ["a constant", `const l = M.level(x); if (l === 1) return "one"; return "" + l;`, "0"],
    ["the call itself", `return M.level(x) === 1 ? "one" : "other";`, "other"],
    ["a string", `const s = M.name(x); if (s === "str") return s; return s;`, "num"],
    ["a switch", `switch (M.name(x)) { case "str": return "s"; default: return "d"; }`, "d"],
    ["a choice", `const s = M.sign(x); if (s === 2) return "two"; return "" + s;`, "1"],
    [
      "a boolean",
      `let b = M.yes(x); if (b === false) return "no"; b = false; return "" + b;`,
      "false",
    ],
    [
      "what a function in it returns",
      `const s = (b: boolean) => { if (b) return M.level(x); return 2; }; if (s(true) === 1) return "one"; return "" + s(false);`,
      "2",
    ],
    ["an argument", `return M.same(M.level(x), M.sign(x)) ? "same" : "not";`, "not"],
    ["an assignment", `let l; if ((l = M.level(x)) === 1) return "one"; return "" + l;`, "0"],
    [
      "a logical one",
      `let b = false; b ||= M.yes(x); if (b === false) return "no"; return "" + b;`,
      "true",
    ],
    [
      "a property",
      `const r: { ok: true } | { ok: false; e?: string } = { ok: M.yes(x) }; if (r.ok === false) return "no"; return "ok";`,
      "ok",
    ],
    [
      "a property of an argument",
      `const pick = <K extends string>(o: { k: K }): K => o.k; return pick({ k: M.name(x) }) === "z" ? "z" : "not";`,
      "not",
    ],
  ])("a literal is compared with another one: %s", (_, body, expected) => {
    const r = expand(`/** @typeclass */
interface Info<A> { level(a: A): number; name(a: A): string; sign(a: A): number; yes(a: A): boolean; same(a: number, b: number): boolean }
/** @impl Info<number> */
const info: Info<number> = { level: () => 0, name: () => "num", sign: (a) => (a > 0 ? 1 : -1), yes: () => true, same: (a, b) => a === b };
function f<A>(x: A, M: Info<A>): string { ${body} }
export const all = f(1, info);`);
    expect(copies(r.code), r.hints).toHaveLength(1);
    expect(r.exports.all).toBe(expected);
  });

  it("a method that returns nothing has no type written", () => {
    const r = expand(`/** @typeclass */
interface Log<A> { log(a: A): void }
/** @impl Log<number> */
const log: Log<number> = { log: () => 0 };
function f<A>(x: A, M: Log<A>): number { const go = () => M.log(x); go(); return 1; }
export const all = f(1, log);`);
    expect(copies(r.code), r.hints).toHaveLength(1);
    expect(r.exports.all).toBe(1);
  });

  it("no type is written where a literal's own doesn't matter", () => {
    const r = expand(`/** @typeclass */
interface Sum<A> { empty(): A; add(a: A, b: A): A }
/** @impl Sum<number> */
const sum: Sum<number> = { empty: () => 0, add: (a, b) => a + b };
function total<A>(xs: A[], M: Sum<A>): A {
  let r = M.empty();
  for (const x of xs) r = M.add(r, x);
  return r;
}
export const all = total([1, 2], sum);`);
    expect(r.code).toContain("let r = 0;");
    expect(r.exports.all).toBe(3);
  });

  it.each([
    ["a type", `type Shape = { z: A };`, "{ z: xs[0] }"],
    ["a type parameter", `const id = <Shape,>(s: Shape, a: A): Shape => s;`, "{ z: xs[0] }"],
  ])("%s with the name of the call's type: no copy, and TS9602 says so", (_, declares, value) => {
    const r = expand(`interface Shape { n: number }
/** @typeclass */
interface Same<A> { equals(a: A, b: A): boolean }
/** @impl Same<Shape> */
const same: Same<Shape> = { equals: (a, b) => a.n === b.n };
function f<A>(xs: A[], E: Same<A>): [boolean, A] {
  ${declares}
  const kept${declares.startsWith("type") ? ": Shape" : ""} = ${value};
  return [E.equals(kept.z, xs[1]), kept.z];
}
export const all = f<Shape>([{ n: 1 }, { n: 1 }], same);`);
    expect(copies(r.code)).toEqual([]);
    expect(r.hints).toMatch(/f skipped — it has a 'Shape' of its own/);
    expect(r.exports.all).toEqual([true, { n: 1 }]);
  });
});

it("a name in the function that only looks like the call's type doesn't stop the copy", () => {
  const r = expand(`interface Shape { n: number }
/** @impl Eq<Shape> */
const eqShape: Eq<Shape> = { equals: (a, b) => a.n === b.n };
function f<A>(x: A, E: Eq<A>): boolean { const id = <Shape,>(s: Shape): Shape => s; return E.equals(id(x), x); }
export const all = f<Shape>({ n: 1 }, eqShape);`);
  expect(copies(r.code), r.hints).toHaveLength(1);
  expect(r.exports.all).toBe(true);
});

it.each([
  [
    "a value, for a namespace",
    `declare namespace N { interface T { n: number } }
/** @impl Eq<N.T> */
const eq: Eq<N.T> = { equals: (a, b) => a.n === b.n };
function f<A>(xs: A[], E: Eq<A>): boolean { const N = xs.length; const y: A = xs[0]; return N === 2 && E.equals(y, xs[1]); }
export const all = f<N.T>([{ n: 1 }, { n: 1 }], eq);`,
  ],
  [
    "a value of the body, for the type of a parameter",
    `class Foo { static n = 1 }
/** @impl Eq<typeof Foo> */
const eq: Eq<typeof Foo> = { equals: (a, b) => a.n === b.n };
function f<A>(x: A, E: Eq<A>): boolean { const Foo = "z"; return Foo === "z" && E.equals(x, x); }
export const all = f<typeof Foo>(Foo, eq);`,
  ],
  [
    "a type around the function",
    `interface Shape { n: number }
/** @impl Eq<Shape> */
const eq: Eq<Shape> = { equals: (a, b) => a.n === b.n };
const shape: Shape = { n: 1 };
function outer(s: { n: number }) {
  type Shape = string;
  const z: Shape = "z";
  function f<A>(x: A, E: Eq<A>): boolean { const y: A = x; return E.equals(y, x); }
  return f(shape, eq) && z === "z";
}
export const all = outer(shape);`,
  ],
])("a name that means nothing to the copy doesn't stop it: %s", (_, source) => {
  const r = expand(source);
  expect(copies(r.code), r.hints).toHaveLength(1);
  expect(r.exports.all).toBe(true);
});

it("a value in the function with the name in the call's 'typeof' type: no copy", () => {
  const r = expand(`export class Foo { static n = 1 }
/** @impl Eq<typeof Foo> */
const eqFoo: Eq<typeof Foo> = { equals: (a, b) => a.n === b.n };
function f<A>(x: A, E: Eq<A>): boolean { const Foo = "z"; const y: A = x; return Foo === "z" && E.equals(y, x); }
export const all = f<typeof Foo>(Foo, eqFoo);`);
  expect(copies(r.code)).toEqual([]);
  expect(r.hints).toContain("it has a 'Foo' of its own");
  expect(r.exports.all).toBe(true);
});

it("an enum in the function that has the name of one the method uses", () => {
  const r = expand(`enum Color { Red = 1 }
/** @typeclass */
interface Cost<A> { of(a: A): number }
/** @impl Cost<number> */
const cost: Cost<number> = { of: (a) => a + Color.Red };
function total<A>(xs: A[], C: Cost<A>): number {
  enum Color { Red = 100 }
  let n = Color.Red as number;
  for (const x of xs) n += C.of(x);
  return n;
}
export const all = total([1, 2], cost);`);
  expect(r.exports.all).toBe(105);
});

it("a method with an endless loop, and a `switch` in it", () => {
  const r = expand(`/** @typeclass */
interface Run<A> { run(a: A, k: () => A): A }
const log: string[] = [];
/** @impl Run<number> */
const runs: Run<number> = {
  run: (a, k) => {
    for (;;) {
      switch (a) { case 1: log.push("one"); break; default: log.push("other"); }
      try { return k(); } finally { log.push("end"); }
    }
  },
};
function f<A>(x: A, M: Run<A>): A { return M.run(x, () => x); }
export const all = [f(1, runs), log];`);
  expect(copies(r.code), r.hints).toHaveLength(1);
  expect(r.exports.all).toEqual([1, ["one", "end"]]);
});

it("a method that tries again until it returns", () => {
  const r = expand(`/** @typeclass */
interface Retry<A> { run(k: () => A): A }
/** @impl Retry<number> */
const retry: Retry<number> = {
  run: (k) => { for (let n = 0; ; n++) { try { return k(); } catch (e) { if (n > 2) throw e; } } },
};
let calls = 0;
const flaky = (): number => { if (++calls < 3) throw new Error("no"); return calls; };
function attempt<A>(k: () => A, R: Retry<A>): A { return R.run(k); }
export const all = attempt(flaky, retry);`);
  expect(copies(r.code), r.hints).toHaveLength(1);
  expect(r.exports.all).toBe(3);
});

describe("a function called through a namespace of another file isn't copied", () => {
  const lib = `export interface Same<A> { equals(a: A, b: A): boolean }
export const eqId: Same<number> = { equals: (a, b) => a === b };
export function shown<A>(a: A | null, E: Same<A>): string {
  // a comment
  return a === null ? "-" : (E.equals(a, a) ? \`same \${"in"} \${0x10}\` : "other") + /x+["']/g.source + 1_000 + 12n;
}
export namespace Inner {
  export const size = <A>(a: A, E: Same<A>): number => (E.equals(a, a) ? 20 : 30);
}`;
  const uses = `import * as all from "./lib.js";
import { eqId, Inner } from "./lib.js";
`;
  /** What `main` exports as `out`, after a check. */
  function resultOf(main: string): unknown {
    const t = transformAll({ "lib.ts": lib, "main.ts": main });
    expect(transformErrors(t)).toEqual({});
    expect(typecheck(t.code)).toEqual([]);
    expect(copies(t.code["main.ts"])).toEqual([]);
    expect(t.diagnostics["main.ts"].join("\n")).toContain(
      "the function is declared in another file"
    );
    return run(t.code, "main.ts").out;
  }

  it("so its literals stay as they are", () => {
    const main = `${uses}export const out = [all.shown(1, eqId), all.shown(null, eqId)];`;
    expect(resultOf(main)).toEqual([`same in 16x+["']100012`, "-"]);
  });
  it("also by another name for the namespace", () => {
    const main = `${uses}const alias = all;
export const out = [alias.shown(null, eqId), alias.Inner.size(1, eqId)];`;
    expect(resultOf(main)).toEqual(["-", 20]);
  });
  it("which isn't the reason for a member of its interface", () => {
    const t = transformAll({
      "lib.ts": `${lib}\nexport interface Shows { show<A>(a: A, E: Same<A>): boolean }`,
      "main.ts": `import { eqId, type Shows } from "./lib.js";
const own: Shows = { show: (a, E) => E.equals(a, a) };
export const out = own.show(1, eqId);`,
    });
    const [said] = t.diagnostics["main.ts"].filter((d) => d.includes("TS9602"));
    expect(said).toContain("Declare it as a const arrow function");
  });
  it("also where this file has a number at the same place", () => {
    const main = `/*${"1".repeat(1000)}*/ ${uses}export const out = [Inner.size(1, eqId), all.Inner.size(1, eqId)];`;
    expect(resultOf(main)).toEqual([20, 20]);
  });
});

it("a method of another file's instance keeps its literals where it is copied", () => {
  const lib = `export interface Same<A> { equals(a: A, b: A): boolean }
export const words: Same<string> = {
  /* a comment */
  equals: (a, b) => "x" + a === 'x' + b && 0x10 === 16 && /[a-z"]+/i.test("ABC") && \`t\${1_000}\` === "t1000" && 5n > 4n,
};`;
  const main = `/*${"1".repeat(1000)}*/ import * as all from "./lib.js";
function same<A>(a: A, b: A, E: all.Same<A>): boolean { return E.equals(a, b); }
export const out = [same("a", "a", all.words), same("a", "b", all.words)];`;
  const t = transformAll({ "lib.ts": lib, "main.ts": main });
  expect(transformErrors(t)).toEqual({});
  expect(typecheck(t.code)).toEqual([]);
  expect(copies(t.code["main.ts"])).toHaveLength(1);
  expect(run(t.code, "main.ts").out).toEqual([true, false]);
});
