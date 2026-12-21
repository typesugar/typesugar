/**
 * Reads, writes and chains through an erased accessor (`b.value` → `b`),
 * PEP-060 item 3 W2. Each case is expanded, and then
 *
 * - run, from the printed text through TypeScript's emit, against the source
 *   itself with a `Box` that really is an object, so a wrong erasure shows as
 *   a different value;
 * - checked as the expanded program and compared with the checker's errors on
 *   the source: the same codes, unless the case says which differ.
 */

import { describe, it, expect, beforeAll, afterAll } from "vitest";
import * as fs from "fs";
import * as os from "os";
import * as path from "path";
import * as ts from "typescript";
import { checkExpandedProgram } from "@typesugar/transformer-core";
import { transformCode } from "../src/pipeline.js";
import macroTransformerFactory from "../src/index.js";

const repoRoot = path.resolve(__dirname, "..", "..", "..");
let dir: string;

beforeAll(() => {
  dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "typesugar-access-")));
  fs.symlinkSync(path.join(repoRoot, "node_modules"), path.join(dir, "node_modules"), "dir");
  fs.writeFileSync(
    path.join(dir, "box.ts"),
    `import "typesugar";
/** @opaque A */
export interface Box<A> { value: A }
export function Box<A>(a: A): Box<A> { return a as unknown as Box<A>; }
/** @opaque number */
export interface Fixed { readonly value: number }
export function Fixed(n: number): Fixed { return n as unknown as Fixed; }
/** @opaque Map<K, V> */
export interface Dict<K, V> { readonly value: Map<K, V> }
export function Dict<K, V>(m: Map<K, V>): Dict<K, V> { return m as unknown as Dict<K, V>; }
`
  );
  // Values whose types their module doesn't export.
  fs.writeFileSync(
    path.join(dir, "hidden.ts"),
    `import { Box } from "./box.js";
interface Inner { k: number }
interface A { t: 1; a: number }
interface B { t: 2; b: string }
class Own { private n = 1; k = 2; self(): Own { return this; } }
export function inner(): Inner { return { k: 4 }; }
export function make(): Box<Inner> { return Box({ k: 4 }); }
export const own = (): Box<Own> => Box(new Own());
export function either(): Box<A | B> { return Box({ t: 1, a: 7 } as A | B); }
export const holder: { b: Box<Inner>; o?: { b: Box<Inner> } } = { b: Box({ k: 9 }), o: { b: Box({ k: 8 }) } };
export async function later(): Promise<Box<Inner>> { return Box({ k: 3 }); }
`
  );
  fs.writeFileSync(
    path.join(dir, "vars.ts"),
    `import { Box } from "./box.js";\nexport let m = Box(1);\n`
  );
});
afterAll(() => fs.rmSync(dir, { recursive: true, force: true }));

/** The files every case shares, parsed once. */
const shared = new Map<string, ts.SourceFile | undefined>();

interface Expansion {
  code: string;
  /** The checker's errors on the source, and on the expanded program. */
  source: string[];
  expanded: string[];
}

function expand(body: string, strict = true, extra: ts.CompilerOptions = {}): Expansion {
  const file = path.join(dir, "use.ts");
  const text = `import { Box, Dict, Fixed } from "./box.js";\n${body}\n`;
  fs.writeFileSync(file, text);
  const options: ts.CompilerOptions = {
    strict,
    target: ts.ScriptTarget.ES2022,
    module: ts.ModuleKind.NodeNext,
    moduleResolution: ts.ModuleResolutionKind.NodeNext,
    noEmit: true,
    skipLibCheck: true,
    types: [],
    ...extra,
  };
  const host = ts.createCompilerHost(options, true);
  const parse = host.getSourceFile;
  host.getSourceFile = (name, ...rest) => {
    if (name === file) return parse.call(host, name, ...rest);
    if (!shared.has(name)) shared.set(name, parse.call(host, name, ...rest));
    return shared.get(name);
  };
  const program = ts.createProgram([file], options, host);
  const { code } = transformCode(text, {
    fileName: file,
    compilerOptions: options,
    transformerConfig: { cacheDir: false },
  });
  const result = checkExpandedProgram({
    program,
    host,
    mapPositions: false,
    files: new Set([file]),
    expanded: new Map([[file, { text: code, map: () => undefined }]]),
  } as unknown as Parameters<typeof checkExpandedProgram>[0]);
  const codes = (ds: readonly ts.Diagnostic[]) => ds.map((d) => `TS${d.code}`).sort();
  const sf = program.getSourceFile(file)!;
  return {
    code,
    source: codes([...program.getSyntacticDiagnostics(sf), ...program.getSemanticDiagnostics(sf)]),
    expanded: codes(result.diagnostics),
  };
}

/**
 * The declaration file of the expanded `code`, and the errors in it and in
 * `use`, a module that imports what it exports.
 */
function declarationsOf(code: string, use: string): { text: string; errors: string[] } {
  const own = path.join(dir, "published");
  const options: ts.CompilerOptions = {
    strict: true,
    target: ts.ScriptTarget.ES2022,
    module: ts.ModuleKind.NodeNext,
    moduleResolution: ts.ModuleResolutionKind.NodeNext,
    types: [],
  };
  fs.rmSync(own, { recursive: true, force: true });
  fs.mkdirSync(own);
  const from = path.join(dir, "lib.ts");
  fs.writeFileSync(from, code);
  const emitted = ts.createProgram([from], {
    ...options,
    skipLibCheck: true,
    declaration: true,
    emitDeclarationOnly: true,
    rootDir: dir,
    outDir: own,
  });
  emitted.emit();
  const text = fs.readFileSync(path.join(own, "lib.d.ts"), "utf8");
  const names = [...text.matchAll(/^export (?:declare )?(?:const|let|function|class) (\w+)/gm)];
  const consumer = path.join(own, "consumer.ts");
  fs.writeFileSync(
    consumer,
    `import { ${names.map((m) => m[1]).join(", ")} } from "./lib.js";\n${use}\n`
  );
  const program = ts.createProgram([consumer], { ...options, noEmit: true });
  const errors = ["lib.d.ts", "consumer.ts"].flatMap((name) => {
    const sf = program.getSourceFile(path.join(own, name))!;
    return [...program.getSyntacticDiagnostics(sf), ...program.getSemanticDiagnostics(sf)].map(
      (d) => `${name} TS${d.code} ${ts.flattenDiagnosticMessageText(d.messageText, " ")}`
    );
  });
  return { text, errors };
}

function emit(code: string): string {
  const out = ts.transpileModule(code, {
    reportDiagnostics: true,
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  });
  expect(out.diagnostics, code).toEqual([]);
  return out.outputText;
}

/**
 * The JavaScript that the default `build` writes: TypeScript's emit of the
 * expanded tree, whose nodes still have the source's positions and comments.
 */
function build(body: string): string {
  const file = path.join(dir, "built.ts");
  fs.writeFileSync(file, `import { Box, Fixed } from "./box.js";\n${body}\n`);
  const program = ts.createProgram([file], {
    strict: true,
    target: ts.ScriptTarget.ES2022,
    module: ts.ModuleKind.CommonJS,
    skipLibCheck: true,
    types: [],
    outDir: dir,
  });
  let js = "";
  program.emit(
    program.getSourceFile(file),
    (name, text) => void (name.endsWith(".js") && (js = text)),
    undefined,
    false,
    { before: [macroTransformerFactory(program, { verbose: false })] }
  );
  return js;
}

/** `r` of the emitted JavaScript, with `make` as every constructor. */
async function run(code: string, make: (a: unknown) => unknown): Promise<unknown> {
  const exports: { r?: unknown } = {};
  new Function("exports", "require", emit(code))(exports, () => ({ Box: make, Fixed: make }));
  return exports.r;
}

/** `r` of what {@link build} gives; a constructor that is left throws. */
function runBuilt(js: string): unknown {
  const exports: { r?: unknown } = {};
  new Function("exports", "require", js)(exports, () => ({}));
  return exports.r;
}

/** Erased, the code gives what the source does with real objects; that value. */
async function sameResult(body: string, code: string): Promise<unknown> {
  const reference = await run(`import { Box, Fixed } from "./box.js";\n${body}`, (value) => ({
    value,
  }));
  const erased = await run(code, (a) => a);
  expect(erased, code).toEqual(reference);
  return erased;
}

const VALUE = `type V = { k: number; s?: string; f: (n: number) => number; xs: number[]; n: { z: number } | null };
type O = { b: Box<V>; get(): Box<V>; bs: Box<V>[]; m: Record<string, Box<V>>; opt?: Box<V> };
const v: V = { k: 1, f: (n) => n + 1, xs: [5], n: { z: 3 } };
const make = (yes: boolean): O | undefined =>
  yes ? { b: Box(v), get: () => Box(v), bs: [Box(v)], m: { q: Box(v) } } : undefined;
const o = make(true);
const u = make(false);
const bx = [Box(v)].at(0);
const no = [Box(v)].at(1);
`;

const DBL = `/** @typeclass */
interface Dbl<A> { twice(a: A): A; peek(a: A): number }
/** @impl Dbl<Box<number>> */
const dblBox: Dbl<Box<number>> = {
  twice: (a) => Box(a.value * 2),
  peek(a) { const q = a.value; return q + a.value; },
};
`;

describe("an erased read gives the source's value and the source's types", () => {
  const cases: Array<[name: string, body: string, value: unknown]> = [
    // Finding 1: erased where it can be.
    ["an inlined instance method", `${DBL}export const r = dblBox.twice(Box(21)).value;`, 42],
    ["a block-bodied instance method", `${DBL}export const r = dblBox.peek(Box(21));`, 42],
    [
      "a specialised function",
      `${DBL}function f<A>(a: A, n: Box<number>, D: Dbl<A>): number { return D.peek(D.twice(a)) + n.value; }
export const r = f(Box(1), Box(5), dblBox);`,
      9,
    ],
    [
      "a function that would be specialised for an inlinable instance",
      `/** @typeclass */
interface Num<A> { add(a: A, b: A): A }
/** @impl Num<number> */
const numN: Num<number> = { add: (a, b) => a + b };
function f<A>(a: A, n: Box<number>, N: Num<A>): number { N.add(a, a); return n.value; }
export const r = f(2, Box(5), numN);`,
      5,
    ],
    ["a called value", `const b = Box((n: number) => n * 2);\nexport const r = b.value(21);`, 42],
    [
      "an optional call of a value",
      `const f = (b: Box<((n: number) => number) | undefined>) => b.value?.(21);
export const r = [f(Box((n: number) => n * 2)), f(Box(undefined))];`,
      [42, undefined],
    ],
    [
      "a union of boxes and a constrained type parameter",
      `const f = (b: Box<number> | Box<string>) => b.value;
const g = <T extends Box<number>>(b: T) => b.value;
export const r = [f(Box(1)), f(Box("x")), g(Box(3))];`,
      [1, "x", 3],
    ],
    ["a value of type any", `const b = Box<any>({ k: 1 });\nexport const r = b.value.k;`, 1],

    // Finding 1 and 3: chains that go on past the accessor.
    [
      "property, call, element and index after the accessor",
      `${VALUE}export const r = [o?.b.value.k, u?.b.value.k, o?.b.value.f(2), u?.b.value.f(2), o?.b.value.xs[0], u?.b.value.xs[0]];`,
      [1, undefined, 3, undefined, 5, undefined],
    ],
    [
      "call, element and record links before the accessor",
      `${VALUE}export const r = [o?.get().value.k, u?.get().value.k, o?.bs[0].value.k, u?.bs[0].value.k, o?.m.q.value.k, o?.m["q"].value.k, o?.opt?.value.k];`,
      [1, undefined, 1, undefined, 1, 1, undefined],
    ],
    [
      "the accessor with the ?. itself",
      `${VALUE}export const r = [bx?.value.k, no?.value.k, bx?.value.f(1), no?.value.f(1), bx?.value.xs[0], no?.value.xs[0], bx?.value.n!.z, no?.value];`,
      [1, undefined, 2, undefined, 5, undefined, 3, undefined],
    ],
    [
      "a called value after ?.",
      `const f = (b?: Box<(n: number) => number>) => b?.value(2);\nexport const r = [f(Box((n) => n * 2)), f()];`,
      [4, undefined],
    ],
    [
      "a null box",
      `const f = (b: Box<number> | null) => b?.value;\nexport const r = [f(Box(1)), f(null)];`,
      [1, undefined],
    ],
    [
      "boxes in boxes",
      `const f = (o?: { a: Box<{ c: Box<{ k: number }> }>; b: Box<Box<number>> }) => [o?.a.value.c.value.k, o?.b.value.value];
export const r = [f({ a: Box({ c: Box({ k: 4 }) }), b: Box(Box(5)) }), f()];`,
      [
        [4, 5],
        [undefined, undefined],
      ],
    ],
    [
      "overloaded and generic-free methods",
      `type O = { g(x: number): Box<{ k: 1 }>; g(x: string): Box<{ k: 2 }> };
const f = (o?: O) => [o?.g(1).value.k];
export const r = [f({ g: () => Box({ k: 1 }) as any }), f()];`,
      [[1], [undefined]],
    ],

    // Finding 2: narrowing.
    [
      "truthiness, typeof, discriminants and a chain",
      `type U = { t: 1; a: number } | { t: 2; c: string };
type W = { x?: { y: number }; k: string | number; u: U; v?: { w: string | null } };
const f = (b: Box<W>) => [
  b.value.x ? b.value.x.y : 0,
  typeof b.value.k === "string" ? b.value.k.length : b.value.k + 1,
  b.value.u.t === 1 ? b.value.u.a : b.value.u.c,
  b.value.v?.w ? b.value.v.w.length : 0,
];
export const r = [f(Box({ x: { y: 1 }, k: "abc", u: { t: 1, a: 5 }, v: { w: "ab" } })), f(Box({ k: 1, u: { t: 2, c: "c" } }))];`,
      [
        [1, 3, 5, 2],
        [0, 2, "c", 0],
      ],
    ],
    [
      "a switch that ends in never",
      `type U = { t: "a"; a: number } | { t: "b"; b: string };
const f = (b: Box<U>) => { switch (b.value.t) { case "a": return b.value.a; case "b": return b.value.b; default: { const n: never = b.value; return n; } } };
export const r = [f(Box({ t: "a", a: 1 })), f(Box({ t: "b", b: "x" }))];`,
      [1, "x"],
    ],
    [
      "unknown, instanceof, in and a type predicate",
      `type U = { a: number } | { c: string };
const is = (u: U): u is { a: number } => "a" in u;
const f = (b: Box<unknown>) => typeof b.value === "string" ? b.value.length : b.value instanceof Date ? b.value.getTime() : -1;
const g = (b: Box<U>) => ("a" in b.value ? b.value.a : b.value.c.length) + (is(b.value) ? b.value.a : 0);
export const r = [f(Box("ab")), f(Box(new Date(5))), f(Box(1)), g(Box({ a: 2 })), g(Box({ c: "xyz" }))];`,
      [2, 5, -1, 4, 3],
    ],
    [
      "elements and index signatures",
      `const f = (b: Box<{ xs: (number | string)[]; d: Record<string, number | undefined> }>, k: string) => {
  let q = 0;
  if (typeof b.value.xs[0] === "number") q = b.value.xs[0] + 1;
  if (b.value.d[k]) q += b.value.d[k].toFixed(0).length;
  if (b.value.d.a) q += b.value.d.a;
  return q;
};
export const r = f(Box({ xs: [1], d: { a: 2 } }), "a");`,
      5,
    ],
    [
      "what a pattern takes after a check",
      `type V = { user: { name: string } | null; s: { t: 1; a: number } | { t: 2; b: string }; p: { q: { z: number } | null } | null };
const f = (b: Box<V>) => {
  if (!b.value.user || !b.value.p?.q) return [];
  const { user, p: { q: { z } } } = b.value;
  if (b.value.s.t !== 1) return [user.name, z];
  const { s, s: { a } } = b.value;
  const { q } = b.value.p;
  return [user.name, z, s.a, a, q.z];
};
export const r = [f(Box({ user: { name: "u" }, s: { t: 1, a: 4 }, p: { q: { z: 2 } } })), f(Box({ user: null, s: { t: 1, a: 4 }, p: null }))];`,
      [["u", 2, 4, 4, 2], []],
    ],
    [
      "null excluded, undefined still there",
      `type V = { n: number | null };
const use = (a: number | undefined) => a;
const f = (o?: { b: Box<V> }) => { if (o?.b.value.n === null) return -1; return use(o?.b.value.n); };
export const r = [f({ b: Box({ n: 3 }) }), f({ b: Box({ n: null }) }), f()];`,
      [3, -1, undefined],
    ],
    [
      "a narrowed method keeps its receiver",
      `const b = Box<{ n: number; f?(): number }>({ n: 7, f() { return this.n; } });
export const r = b.value.f ? b.value.f() : 0;`,
      7,
    ],
    [
      "compound writes and delete",
      `const b = Box<{ x?: number; y?: number }>({ x: 1, y: 1 });
if (b.value.x !== undefined) { b.value.x += 2; b.value.x++; }
if (b.value.y) delete b.value.y;
export const r = [b.value.x, b.value.y];`,
      [4, undefined],
    ],
    [
      "the base of a chain, narrowed by the chain",
      `${VALUE}class C { o?: O = o; f() { return this.o?.b.value ? this.o.b.value.k : 0; } }
const f = (p?: O) => { if (!p?.b.value.k) return 0; const g = (q: { p: O }) => q.p.bs.length; return p.b.value.k + g({ p }); };
const g = (p?: O) => (p?.b.value.n ? p.b.value.n.z + (p?.b.value.n.z ?? 0) : 0);
export const r = [new C().f(), f(o), f(u), g(o), bx?.value.n ? bx.value.n.z : 0];`,
      [1, 2, 0, 6, 3],
    ],

    // Findings 5 and 6: operands and parentheses.
    [
      "unary operands of **",
      `const f = async (p: Promise<number>) => [
  Box(await p).value ** 2, Box(~1).value ** 2, Box(-3).value ** 2, Box(+"3").value ** 2,
  ((Box(~1))).value ** 2, (Box(~1).value as number) ** 2, Box(~1).value! ** 2, 1 + Box(~2).value ** 2 + 1, Box(-2 as number).value ** 3,
];
export const r = f(Promise.resolve(3));`,
      [9, 4, 9, 9, 4, 4, 4, 11, -8],
    ],
    [
      "a signed operand inside a cast",
      `const q = 3 as number;\nexport const r = [-Box<any>(-q as number).value, 1 - Box(-q!).value, -Box(-q * 2).value];`,
      [3, 4, 6],
    ],
    [
      "a comment with a line break in the source's parentheses",
      `const b = Box(5);
const f = () => {
  return (/* a
  */ b.value);
};
const g = () => {
  return ( // why
    Box(6).value);
};
export const r = [f(), g()];`,
      [5, 6],
    ],
    ["a spread argument", `const a: [number] = [5];\nexport const r = Box(...a).value;`, 5],
    [
      "a constructor's argument, typed by its type argument",
      `export const r = [Box<(n: number) => number>((n) => n * 2).value(3), Box<{ k: number } | undefined>({ k: 2 }).value?.k, Box(Box(1)).value.value];`,
      [6, 2, 1],
    ],
    [
      "a class with no name at the read",
      `function mk() { class L { private z = 2; k = 1; } return Box(new L()); }
class C { b = mk(); k() { return this.b.value.k; } }
const P = class { private x = 1; y = 2; };
const m = mk();
export const r = [mk().value.k, m.value.k, new C().k(), [mk()].map((x) => x.value.k), Box(new P()).value.y, new (Box(P).value)().y];`,
      [1, 1, 1, [1], 2, 2],
    ],
  ];

  it.each(cases)("%s", async (_name, body, value) => {
    const strict = expand(body);
    expect(await sameResult(body, strict.code), strict.code).toEqual(value);
    expect(strict.expanded, strict.code).toEqual(strict.source);
    // Without strictNullChecks the checker shows no undefined to go by.
    if (body.includes("null)")) return;
    const loose = expand(body, false);
    expect(await sameResult(body, loose.code), loose.code).toEqual(value);
    expect(loose.expanded, loose.code).toEqual(loose.source);
  });

  it("never asserts inside a chain that goes on (esbuild keeps the parentheses)", () => {
    for (const strict of [true, false]) {
      const { code } = expand(
        `${VALUE}export const a = o?.b.value.k;\nexport const b = bx?.value.k;`,
        strict
      );
      expect(code).toMatch(/\(o as unknown as [^)]*\)\?\.b\.k;/);
      expect(code).toMatch(/\(bx as unknown as [^)]*\)\?\.k;/);
      expect(code).not.toContain("?.b as");
    }
  });

  it("a type its module doesn't export", () => {
    const imports = `import { inner, make, own, either, holder, later } from "./hidden.js";\n`;
    for (const strict of [true, false]) {
      const { code, source, expanded } = expand(
        `${imports}const b = make();
const boxed = Box({ q: inner() });
const u = either();
export const a = [make().value.k, b.value.k, own().value.self().k, boxed.value.q.k, holder.b.value.k, holder.o?.b.value.k];
export const c = u.value.t === 1 ? u.value.a : u.value.b.length;
export const d = (x?: ReturnType<typeof make>) => (x ? x.value.k : 0);
export const e = async () => (await later()).value.k;`,
        strict
      );
      expect(source).toEqual([]);
      expect(expanded, code).toEqual([]);
      const bad = expand(`${imports}export const a = make().value.nope;`, strict);
      expect(bad.expanded, bad.code).toEqual(["TS2339"]);
    }
  });

  it("a type its module doesn't export, read through what holds it", () => {
    const imports = `import { inner, make, either } from "./hidden.js";\n`;
    const { code, source, expanded } = expand(
      `${imports}const x = inner();
const shorthand = Box({ x });
const rec: Record<string, ReturnType<typeof make>> = {};
const xs = [make()];
const t: [ReturnType<typeof make>, number] = [make(), 1];
let z;
z = make();
class C {
  private b = make();
  static p = make();
  get g() { return this.b.value; }
  h(b = make()) { return this.b.value.k + b.value.k; }
  static s() { return this.p.value.k; }
}
export const a = [shorthand.value.x.k, rec.a.value.k, rec["b"].value.k, xs[0].value.k, t[0].value.k, z.value.k, new C().g.k];
export function f(v = either(), w = either()) {
  if (v.value.t !== 1) return 0;
  const r = Box({ v, w });
  return r.value.w.value.t === 1 ? r.value.w.value.a : 0;
}`,
      true,
      { noImplicitAny: true }
    );
    expect(source).toEqual([]);
    expect(expanded, code).toEqual([]);
    // In a declaration file `typeof this` is any.
    expect(code).not.toContain("typeof this");
  });

  it("a checked element under noUncheckedIndexedAccess", async () => {
    const body = `const b = Box({ xs: ["abc"], d: { a: { z: 3 } } as Record<string, { z: number }> });
b.value.xs[1] = "de";
export const r = [b.value.xs[0] ? b.value.xs[0].length : 0, b.value.d.a ? b.value.d.a.z : 0, b.value.d["a"] === undefined ? 0 : b.value.d["a"].z];`;
    const { code, source, expanded } = expand(body, true, { noUncheckedIndexedAccess: true });
    expect(await sameResult(body, code)).toEqual([3, 3, 3]);
    expect(source).toEqual([]);
    expect(expanded, code).toEqual([]);
    const bad = expand(`export const f = (b: Box<string[]>) => b.value[0].length;`, true, {
      noUncheckedIndexedAccess: true,
    });
    expect(bad.expanded, bad.code).toEqual(["TS2532"]);
  });

  it("a method with a declared `this` in a chain", () => {
    const { code, source, expanded } = expand(
      `interface Rp { get(this: Rp): Box<{ k: number }>; }
export const f = (p?: Rp) => p?.get().value.k;`
    );
    expect(source).toEqual([]);
    expect(expanded, code).toEqual([]);
  });

  // `(out satisfies number)` parses as the parameters of an arrow function.
  it("a variable with a modifier's name", async () => {
    const body = `const f = (out: number, declare: string, override: number[]) => [Box(out).value, Box(declare).value, Box(override).value.length];
let accessor = Box(1);
accessor.value = 5;
export const r = [f(2, "x", [1]), accessor.value];`;
    const { code, source, expanded } = expand(body);
    expect(code).toContain("((out) satisfies number)");
    expect([source, expanded]).toEqual([[], []]);
    expect(await sameResult(body, code)).toEqual([[2, "x", 1], 5]);
  });

  it("keeps the source's parentheses inside the assertion, with their comment", () => {
    const { code } = expand(`const b = Box(5);\nexport const r = (/* why */ b.value);`);
    expect(code).toMatch(/\(\( ?\/\* why \*\/ ?b\) as unknown as number\)/);
  });

  it("leaves a spread call to the constructor, with no warning", () => {
    const { code, expanded } = expand(
      `const a: [number] = [5];\nexport const r: Box<number> = Box(...a);`
    );
    expect(code).toContain("Box(...a)");
    expect(expanded).toEqual([]);
  });
});

/**
 * A macro gives these a type the source's checker doesn't have: a name a
 * pattern binds, an extension's result, an operator's. Each `bad` is an error;
 * nothing else is. (Comprehensions: check-corpus/cases/opaque-macro-types.ts.)
 */
// The line break in the comment would end the `return`, once the call's
// parentheses are gone, and the assertion's with them.
describe("a comment with a line break before an erased constructor's argument", () => {
  const C = "/* checked above,\n so it is set */";
  it.each([
    ["a name", `${C} y`, 1],
    ["a property", `${C} o.q`, 1],
    ["a call", `${C} o.f(y)`, 1],
    ["a sum", `${C} y + 1`, 2],
    ["a conditional", `${C} y > 1 ? 2 : 3`, 3],
    ["parentheses", `${C} (y)`, 1],
    ["the user's own `as`", `${C} y as number`, 1],
    ["the user's own `as` in parentheses", `${C} (y as number)`, 1],
    ["a type assertion", `${C} <number>y`, 1],
    ["a type assertion, with the comment after its type", `<number>${C} y`, 1],
    ["a `!`", `${C} y!`, 1],
    ["another constructor", `${C} Box(y).value`, 1],
    ["a // comment", `// checked\n y`, 1],
    ["a comment on a line of its own", `\n${C}\n y`, 1],
  ])("%s", (_name, argument, value) => {
    const js = build(`type O = { q: number; f(n: number): number };
const f = (y: number, o: O) => { return Box(${argument}); };
const read = (y: number, o: O) => { return Box(${argument}).value; };
const add = (y: number, o: O) => { return Box(${argument}).value + 1; };
const fail = (y: number, o: O) => { throw Box(${argument}).value; };
function* give(y: number, o: O) { yield Box(${argument}).value; }
const o: O = { q: 1, f: (n) => n };
const caught = () => { try { fail(1, o); } catch (e) { return e; } };
export const r = [f(1, o), read(1, o), add(1, o), caught(), give(1, o).next().value];`);
    expect(runBuilt(js), js).toEqual([value, value, value + 1, value, value]);
  });
});

describe("the user's own assertion around what needs parentheses", () => {
  it.each([
    [
      "a macro that expands to a conditional",
      `import { match } from "@typesugar/std";
const n = 1 as number;
export const r = Box(match(n).case(1).then("low").else("high") as "low" | "high").value;`,
      "low",
    ],
    ["a negative, before **", `const x = 3;\nexport const r = Box(<number>-x).value ** 2;`, 9],
    ["a negative, after -", `const x = 3;\nexport const r = -Box(-x as number).value;`, 3],
    [
      "`in`, in a for loop's initializer",
      `const o = { k: 1 };
export let r = 0;
for (let i = Box("k" in o as boolean).value ? 1 : 0; i < 3; i++) r += i;`,
      3,
    ],
  ])("%s", async (_name, body, value) => {
    const { code, expanded } = expand(body);
    expect(expanded, code).toEqual([]);
    expect(await run(code, (a) => a), code).toEqual(value);
    const js = build(body);
    expect(runBuilt(js), js).toEqual(value);
  });
});

describe("a type only the expanded code has", () => {
  const OPS = `import "@typesugar/std/syntax/numeric/ops";
import { rational, type Rational } from "@typesugar/math";
const a = rational(1n, 2n), b = rational(1n, 3n);
`;
  const MATCH = `import { match } from "@typesugar/std";
type S = { kind: "x"; n: number; xs: string[] } | { kind: "y" };
`;
  const cases: Array<[name: string, body: string, expanded: string[]]> = [
    [
      "a name a match pattern binds",
      `${MATCH}const f = (s: S) => match(s).case({ kind: "x", n }).then(Box(n)).case({ kind: "y" }).then(Box(1));
const ok: Box<number> = f({ kind: "y" });
const bad: Box<string> = f({ kind: "y" });`,
      ["TS2322"],
    ],
    [
      "a value read at once, and expressions of such names",
      `${MATCH}const f = (s: S) => match(s).case({ kind: "x", n, xs }).then(Box({ n, m: xs.length + "", o: n + 1, p: [n], q: n > 1 ? "a" : null }).value).case({ kind: "y" }).then({ n: 1, m: "", o: 1, p: [1], q: null });
const ok: { n: number; m: string; o: number; p: number[]; q: string | null } = f({ kind: "y" });
const bad: { m: number } = f({ kind: "y" });`,
      ["TS2322"],
    ],
    [
      "an extension's result",
      `import { grow } from "./grow.js";
const i = (5).grow();
const ok: number = Box((5).grow()).value + Box(i).value;
const bad: string = Box(i).value;`,
      ["TS2322"],
    ],
    [
      "an operator's result",
      `${OPS}const p = a * b;
const bx = Box(a * b);
const ok: Rational[] = [Box(a * b).value, Box(p).value, bx.value, Box({ q: a + b, l: 1 }).value.q, Box([a * b, a]).value[0]];
const bad: string[] = [Box(a * b).value, bx.value];`,
      ["TS2322", "TS2322"],
    ],
    [
      "an operator's result, by way of a function, a field, a callback and a loop",
      `${OPS}function g() { return a * b; }
const make = () => Box(a * b);
class C { private r = a * b; m() { return Box(this.r); } }
const ok: Rational[] = [Box(g()).value, make().value, new C().m().value];
[a * b].forEach((x) => { const y: Rational = Box(x).value; });
for (const x of [a * b]) { const y: Rational = Box(x).value; }
const bad: string = make().value;`,
      ["TS2322"],
    ],
    [
      "an operator's result, by way of a function passed by name and a shorthand property",
      `${OPS}const scale = (r: Rational) => r * a;
function line(q: Rational, half = q * b) { return { q, half }; }
class K { static twice(r: Rational) { return r + r; } }
const ok: Rational[] = [...Box([a].map(scale)).value, ...Box([a].map(K.twice)).value, Box({ scale }).value.scale(b)];
const ok2: Box<(q: Rational) => { q: Rational; half: Rational }> = Box(line);
const total = (p: Rational): Box<() => { total: Rational }> => { const total = p * a; return Box(() => ({ total })); };
const bad: Box<(r: Rational) => string> = Box(scale);`,
      ["TS2322"],
    ],
    [
      "an operator's result, by way of a type query",
      `${OPS}const init = { sum: a * b, n: 0 };
type State = typeof init;
const line = (q: Rational) => ({ q, total: q * a });
interface Page { lines: ReturnType<typeof line>[] }
const next = (s: State): Box<State> => Box({ ...s, n: s.n + 1 });
const read = (s: Box<State>): Rational => Box(s.value).value.sum;
const page = (p: Page): Box<Page> => Box(p);
const lines = (p: Page): Box<Page["lines"]> => Box(p.lines.filter((l) => l.q !== l.total));
const bad: Box<string> = Box(init);`,
      ["TS2322"],
    ],
    [
      "a match's value, whose type in the source has the chain's methods",
      `${MATCH}const price = (s: S) => match(s).case({ kind: "x" }).then(1).case({ kind: "y" }).then(0);
const all = (xs: S[]): Box<number[]> => Box(xs.map(price));
const one = (s: S): Box<number> => Box(match(s).case({ kind: "x" }).then(1).case({ kind: "y" }).then(0));
const held = (s: S): Box<{ p: number }> => { const p = price(s); return Box({ p }); };
const bad = (s: S): Box<string> => { const p = price(s); return Box(p); };`,
      ["TS2322"],
    ],
    [
      "a branded number, and unary + on an object, are no typeclass's operators",
      `type Cents = number & { readonly brand: "Cents" };
type Id = string & { readonly brand: "Id" };
class Stamp { constructor(private t: number) {} valueOf() { return this.t; } }
const doubled = (xs: Cents[]) => Box(xs.map((x) => x * 2));
const sum = (xs: Cents[]): number => Box(xs.map((x) => x * 2)).value.reduce((a, b) => a + b, 0);
const ids = (a: Id, b: Id) => Box([a + b]);
const times = (ss: Stamp[]) => Box(ss.map((s) => +s));
const ok: Box<number[]> = doubled([]), ok2: Box<string[]> = ids("" as Id, "" as Id), ok3: Box<number[]> = times([]);
const bad = (xs: Cents[]): Box<string[]> => Box(xs.map((x) => x * 2));`,
      ["TS2322"],
    ],
    [
      "a class with one member typed by a macro keeps the types of its others",
      `${OPS}${MATCH}class Line {
  constructor(readonly unit: Rational, readonly tags: string[], readonly s: S) {}
  vat = a * b;
  get total() { return this.unit * a; }
  label() { return match(this.s).case({ kind: "x" }).then("x").case({ kind: "y" }).then("y"); }
}
interface Page { lines: Line[] }
const sizes = (l: Line): Box<number[]> => Box(l.tags.map((t) => t.length));
const firsts = (p: Page): Box<string[]> => Box(p.lines.map((l) => l.tags[0] ?? ""));
const totals = (p: Page): Box<Rational[]> => Box(p.lines.map((l) => l.total));
const indexed = (t: Line["total"]): Box<Rational> => Box(t);
const picked = (l: Pick<Line, "total">): Box<Rational> => Box(l.total);
const spread = (l: Line): Box<{ vat: Rational; tags: string[] }> => Box({ ...l });
const bad = (l: Line): Box<string[]> => Box(l.tags.map((t) => t.length));`,
      ["TS2322"],
    ],
    [
      "a member read on a match's value, through the function that returns it",
      `${MATCH}const label = (s: S) => match(s).case({ kind: "x" }).then("ex").case({ kind: "y" }).then("why");
const ok: Box<string[]> = Box(label({ kind: "y" }).split("")), ok2: Box<number> = Box(label({ kind: "y" }).length);
const bad: Box<number> = Box(label({ kind: "y" }).toUpperCase());`,
      ["TS2322"],
    ],
    [
      "a spread of an instance whose field a macro types has no getter or private member",
      `${MATCH}const label = (s: S) => match(s).case({ kind: "x" }).then("ex").case({ kind: "y" }).then("why");
class Item {
  tag = label({ kind: "y" });
  constructor(private secret: string) {}
  get shown() { return this.tag.toUpperCase(); }
}
export const copy = (i: Item) => Box({ ...i });
export const shown: string = copy(new Item("k")).value.shown;`,
      ["TS2339"],
    ],
    [
      "a comparison narrows only its own variable, in its own function, where it is a test",
      `${MATCH}type Order = { label: string; total: number; id: number };
const label = (s: S) => match(s).case({ kind: "x" }).then("ex").case({ kind: "y" }).then("why");
export function totals(orders: Order[], s: S) {
  const shown = orders.filter((o) => o.label === label(s));
  const same = orders[0]?.label === label(s);
  if (orders.some((o) => o.label === label(s))) return Box(orders.map((o) => o.total));
  const bad: Box<string[]> = Box(orders.map((o) => o.total));
  return { shown, same, all: Box(orders.map((o) => o.total)) };
}`,
      ["TS2322"],
    ],
    [
      "a callback doesn't decide what a call that isn't generic returns",
      `${MATCH}type Task = { title: string; hours: number; s: S };
const rank = (t: Task) => match(t.s).case({ kind: "x" }).then(0).case({ kind: "y" }).then(1);
export function plan(tasks: Task[]) {
  const sorted = [...tasks].sort((a, b) => rank(a) - rank(b));
  const bad: Box<string[]> = Box(sorted.map((t) => t.hours));
  return Box(sorted.map((t) => t.title));
}`,
      ["TS2322"],
    ],
    [
      "a match that ends in .else, inline and through the function that returns it",
      `${MATCH}const weight = (s: S) => match(s).case({ kind: "x" }).then(2).else(1);
const w: Box<number> = Box(weight({ kind: "y" })), twice: Box<number> = Box(weight({ kind: "y" }) * 2);
const inline = (s: S): Box<string> => Box(match(s).case({ kind: "x" }).then("ex").else("other"));
const bad: Box<string> = Box(weight({ kind: "y" }));
const bad2 = (s: S): Box<number> => Box(match(s).case({ kind: "x" }).then("ex").else("other"));`,
      ["TS2322", "TS2322"],
    ],
    [
      "a callback's parameter takes its type from a generic call's other arguments",
      `${OPS}function each<T>(xs: T[], f: (x: T) => void) { xs.forEach(f); }
function apply<T, R>(v: T, f: (x: T) => R): R { return f(v); }
export function r() { const out: Box<Rational>[] = []; each([a * b], (x) => { out.push(Box(x)); }); return out; }
export const ok: Box<Rational> = apply(a * b, (x) => Box(x));
export const bad: Box<string> = apply(a * b, (x) => Box(x));`,
      ["TS2322"],
    ],
    [
      "a type with no name here is never written through a value of another type",
      `function mk() {
  class P { x?: number; y = 2 }
  const frozen: Readonly<P> = new P();
  return { raw: JSON.parse("{}"), meta: {}, frozen, p: new P() };
}
export function g() {
  const b = Box(mk());
  b.value.p.x = 5;
  const bad: string = b.value.p.y;
  return b.value.p.x;
}`,
      ["TS2322"],
    ],
    [
      "an operator's result behind ?. and a getter",
      `${OPS}const maybe = (n: number) => (n ? Box(a * b) : undefined);
class C { private r = a * b; get m() { return Box(this.r); } }
const ok: Array<Rational | undefined> = [maybe(1)?.value, maybe(1)!.value, new C().m.value];
const bad1: number | undefined = maybe(1)?.value;
const bad2: number = new C().m.value;
const bad3: Rational = maybe(1)?.value;`,
      ["TS2322", "TS2322", "TS2322"],
    ],
    [
      "a user's type with the name of one the assertion would use",
      `${OPS}type Extract<A, B> = [A, B];
type NonNullable<A> = [A];
const s = "x";
const maybe = (n: number) => (n ? Box(a * b) : undefined);
export const r = [Box(a * b).value, Box(s + (a * b)).value, maybe(1)?.value] as unknown[];
export type Own = [Extract<1, 2>, NonNullable<1>];`,
      [],
    ],
    [
      "a logical operator over names a match pattern binds",
      `${MATCH}const or = (s: S) => match(s).case({ kind: "x", n, xs }).then(Box(n || xs)).case({ kind: "y" }).then(Box(1));
const nullish = (s: S) => match(s).case({ kind: "x", n, xs }).then(Box(xs ?? n)).case({ kind: "y" }).then(Box(1));
const ok: [Box<number | string[]>, Box<number | string[]>] = [or({ kind: "y" }), nullish({ kind: "y" })];
const bad1: Box<string> = or({ kind: "y" });
const bad2: Box<string> = nullish({ kind: "y" });`,
      ["TS2322", "TS2322"],
    ],
    [
      "a name that a test beside it narrows is unchecked, not wrong",
      `import { match } from "@typesugar/std";
type U = { name: string; boss?: { name: string } } | null;
type S = { kind: "x"; n: number; s: string | null; u: U; v: string | { id: string } } | { kind: "y" };
export const a = (s: S): Box<string> => match(s).case({ kind: "x", s }).then(Box(s !== null ? s : "none")).case({ kind: "y" }).then(Box(""));
export const b = (s: S): Box<number> => match(s).case({ kind: "x", s, n }).then(Box(s ? s.length : n)).case({ kind: "y" }).then(Box(0));
export const c = (s: S): Box<string | null> => match(s).case({ kind: "x", u }).then(Box(u && u.name)).case({ kind: "y" }).then(Box(null));
export const d = (s: S): Box<{ id: string }> => match(s).case({ kind: "x", v }).then(Box({ id: typeof v === "object" ? v.id : v })).case({ kind: "y" }).then(Box({ id: "" }));
export const e = (s: S): Box<number> => match(s).case({ kind: "x", n }).then(Box(n > 3 ? n : "small")).case({ kind: "y" }).then(Box(0));`,
      // `n > 3` narrows nothing.
      ["TS2322"],
    ],
    [
      "a method or a function beside a name a macro binds keeps its own type",
      `${MATCH}type Job = { n: number; run(): string };
export const a = (s: S): Box<Job> => match(s).case({ kind: "x", n }).then(Box({ n, run() { return 1; } })).case({ kind: "y" }).then(Box({ n: 1, run: () => "" }));
export const b = (s: S): Box<{ n: number; next: (x: number) => "lo" | "hi" }> => {
  if (s.kind === "y") return Box({ n: 1, next: (x) => (x > 1 ? "hi" : "lo") });
  return match(s).case({ kind: "x", n }).then(Box({ n, next: (x: number) => (x > n ? "hi" : "lo") }));
};`,
      ["TS2322"],
    ],
    [
      "a value whose type can't be written from its parts is unchecked, not wrong",
      `${OPS}const ok: Rational[] = Box([a].map((x) => x * b)).value;
const fn: () => Rational = Box(() => a * b).value;`,
      [],
    ],
    [
      "an operator's result behind a function in what isn't written",
      `${OPS}const mul = (x: Rational, y: Rational) => x * y;
class Line { constructor(private p: Rational) {} total() { return this.p * a; } }
export const f = (l: Line, xs: Rational[]): Box<Rational[]> => Box([...xs, mul(a, b)]);
export const g = (l: Line): Box<() => Rational> => Box(() => l.total());
export const h = (l?: Line): Box<Rational | null> => Box(l?.total() ?? null);`,
      [],
    ],
    [
      "a callback takes its parameters' types from the code around the macro",
      `import "@typesugar/std/syntax/match";
import { match } from "@typesugar/std";
type S = { kind: "x"; n: number } | { kind: "y" };
export const ok = (s: S): Box<(x: number) => string> => match(s).case({ kind: "x", n }).then(Box((x) => (x + n).toFixed())).case({ kind: "y" }).then(Box((x) => x.toFixed()));
export const bad = (s: S): Box<(x: number) => string> => match(s).case({ kind: "x", n }).then(Box((x) => x.nope)).case({ kind: "y" }).then(Box((x) => x.toFixed()));`,
      ["TS2339"],
    ],
    [
      "a misspelt name or member is reported where it is",
      `const o = { k: 1 };\nexport const r = Box(o.nope).value;`,
      ["TS2339"],
    ],
  ];
  it.each(cases)("%s", (_name, body, expected) => {
    fs.writeFileSync(
      path.join(dir, "grow.ts"),
      `/** @extension */\nexport function grow(n: number): number { return n + 1; }\n`
    );
    const { code, expanded } = expand(body);
    expect(expanded, code).toEqual(expected);
  });
});

describe("what the source's checker has right is written as it says", () => {
  it("a chainable macro with no arms", () => {
    const { code, expanded } = expand(`import { extend } from "@typesugar/typeclass";
import { clamp } from "@typesugar/std";
export const b = Box(extend(150).clamp(0, 100));
export const c = Box([extend(150).clamp(0, 100)]);
const bad: Box<string> = Box(extend(150).clamp(0, 100));`);
    expect(code).not.toContain("Box<>");
    expect(code).toContain("Box<number>");
    expect(code).toContain("Box<(number)[]>");
    expect(expanded, code).toEqual(["TS2322"]);
  });
});

describe("a name the expanded program narrows", () => {
  const SHAPE = `import "@typesugar/std/syntax/match";
type Shape = { kind: "c"; r: number } | { kind: "s"; w: number };
`;
  // In a declaration file `typeof s` is `s` as declared, and `typeof this.x`
  // in an object type is that type's own `this`.
  const MATCH = `import { match } from "@typesugar/std";
const k = 1 as number;
const isS = (): "s" => "s";
`;
  const EXTEND = `import { extend } from "@typesugar/typeclass";
import { clamp } from "@typesugar/std";
`;
  const published: Array<[name: string, body: string, use: string]> = [
    [
      "a match: switch scrutinee",
      `${SHAPE}export function f(s: Shape) {
  match: switch (s) {
    case { kind: "s", w }: return Box({ w, s });
    case { kind: "c" }: throw new Error("no");
  }
}
export const g = ({ s }: { s: Shape }) => {
  match: switch (s) {
    case { kind: "s", w }: return Box({ w, deep: { list: [s] } });
    case { kind: "c" }: throw new Error("no");
  }
};`,
      `const n: number = f({ kind: "s", w: 1 }).value.s.w;
const m: number = g({ s: { kind: "s", w: 1 } }).value.deep.list[0].w;`,
    ],
    [
      "all that a function returns, and a method of an object",
      `${MATCH}type Shape = { kind: "c"; r: number } | { kind: "s"; w: number };
export const f = (s: Shape) => {
  if (s.kind !== match(k).case(1).then(isS()).else(isS())) throw new Error("no");
  return Box(s);
};
export const api = {
  f(s: Shape) {
    if (s.kind !== match(k).case(1).then(isS()).else(isS())) throw new Error("no");
    return Box({ s });
  },
};`,
      `const n: number = f({ kind: "s", w: 1 }).value.w + api.f({ kind: "s", w: 1 }).value.s.w;`,
    ],
    [
      "a module's variable and a class's field",
      `${MATCH}export let cur: { id: number } | undefined = { id: 1 };
export const b = cur?.id === match(k).case(1).then(1).else(2) ? Box({ cur }) : null;
export const c = cur?.id === match(k).case(1).then(1).else(2) ? Box({ id: cur.id }) : null;
export class C {
  b = cur?.id === match(k).case(1).then(1).else(2) ? Box({ cur }) : null;
}`,
      `const n: number = b!.value.cur.id + c!.value.id + new C().b!.value.cur.id;`,
    ],
    [
      "a non-null assertion",
      `${MATCH}type Shape = { kind: "c"; r: number } | { kind: "s"; w: number };
export function f(s: Shape | undefined) {
  if (s?.kind === match(k).case(1).then(isS()).else(isS())) return Box({ s: s! });
  return null;
}`,
      `const n: number = f(undefined)!.value.s.w;`,
    ],
    [
      "a spread of a narrowed value",
      `${EXTEND}export class Item { tag = extend(5).clamp(0, 3); name = "x"; }
export function f(i: Item | undefined) {
  if (i) return Box({ ...i });
  return null;
}`,
      `const n: number = f(undefined)!.value.tag; const t: string = f(undefined)!.value.name;`,
    ],
    [
      "a field, of a class and of an object",
      `import "@typesugar/std/syntax/do";
${EXTEND}declare function getUser(): Promise<{ id: number }>;
export class S {
  sel: number | undefined = 1;
  pick() {
    return let: { u << getUser(); } yield: this.sel === u.id ? Box({ sel: this.sel }) : null;
  }
}
export const counter = {
  n: extend(5).clamp(0, 3),
  get() { return Box(this.n); },
  both() { return Box({ n: this.n }); },
};`,
      `const n = async (): Promise<number> => (await new S().pick())!.value.sel;
const m: number = counter.get().value + counter.both().value.n;`,
    ],
    [
      "the user's own `as typeof s`",
      `${EXTEND}type State = { kind: "a"; n: number } | { kind: "b"; e: string };
export function f(s: State) {
  if (s.kind !== "a") throw new Error("no");
  return Box({ ...s, n: extend(s.n).clamp(0, 3) } as typeof s);
}
export function g(s: State) {
  if (s.kind !== "a") throw new Error("no");
  return Box(<Partial<typeof s>>{ n: extend(s.n).clamp(0, 3) });
}
export function v(s: State) {
  if (s.kind !== "a") throw new Error("no");
  return Box({ next: { ...s, n: extend(s.n).clamp(0, 3) } as typeof s }).value;
}
export class Store {
  constructor(public st: State) {}
  f() {
    if (this.st.kind !== "a") throw new Error("no");
    return Box({ ...this.st, n: extend(this.st.n).clamp(0, 3) } as typeof this.st);
  }
}`,
      `const n: number = f({ kind: "a", n: 1 }).value.n + v({ kind: "a", n: 1 }).next.n;
const m: number | undefined = g({ kind: "a", n: 1 }).value.n;
const k: number = new Store({ kind: "a", n: 1 }).f().value.n;`,
    ],
    [
      "a type literal the user wrote, with a query nothing narrows",
      `${EXTEND}const DEFAULTS = { retries: 3 };
export const a = Box({ defaults: DEFAULTS, port: extend(80).clamp(1, 99) } as {
  readonly defaults: typeof DEFAULTS;
  port: number;
});
export const b = Box({ 1: DEFAULTS, port: extend(80).clamp(1, 99) } as {
  1: typeof DEFAULTS;
  port: number;
});`,
      `// @ts-expect-error read-only
a.value.defaults = { retries: 1 };
// @ts-expect-error not a string
const s: string = b.value[1];
const n: number = a.value.defaults.retries + b.value[1].retries;`,
    ],
    [
      "a type literal the user wrote, with a query a test narrows",
      `${EXTEND}type State = { kind: "a"; n: number } | { kind: "b"; e: string };
export function f(s: State) {
  if (s.kind !== "a") throw new Error("no");
  return Box({ was: s, 1: s, n: extend(s.n).clamp(0, 3) } as {
    readonly was: typeof s;
    1?: typeof s;
    readonly m?: typeof s.n;
    n: number;
  });
}`,
      `const v = f({ kind: "a", n: 1 }).value;
const n: number = v.was.n + (v[1]?.n ?? 0) + (v.m ?? 0) + v.n;
// @ts-expect-error read-only
v.was = { kind: "a", n: 2 };`,
    ],
    [
      "what is read from a match: switch scrutinee",
      `import "@typesugar/std/syntax/match";
type Order = { status: "open" | "shut"; lines: { qty: number }[]; at?: Date };
type Line = { kind: "x"; n?: number } | { kind: "y"; s?: string };
export function before(o: Order) {
  const b = Box(o.lines.map((l) => l.qty));
  match: switch (o.status) { case "open": break; default: break; }
  return b;
}
export function after(o: Order) {
  match: switch (o.status) { case "open": break; default: break; }
  return Box({ q: o.lines.map((l) => l.qty), all: { ...o, x: 1 } });
}
export function sibling({ status, lines }: Order) {
  match: switch (status) { case "open": break; default: break; }
  return Box(lines.map((l) => l.qty));
}
export function inside(o: { line: Line; xs: number[] }) {
  match: switch (o.line) {
    case { kind: "x" }: return Box(o.xs.map((x) => \`\${x}\`));
    default: throw new Error("no");
  }
}
export function both(l: Line) {
  match: switch (l) {
    case { kind: "x" }: return Box(l);
    default: return Box(l);
  }
}`,
      `const o = { status: "open" as const, lines: [] };
const q: number[] = [before(o).value, after(o).value.q, sibling(o).value].flat();
const x: number = after(o).value.all.x;
const s: string[] = inside({ line: { kind: "x" }, xs: [] }).value;
const l: "x" | "y" = both({ kind: "y" }).value.kind;`,
    ],
    [
      "the user's own `as` around a macro that expands to a conditional",
      `${MATCH}export const f = (n: number) =>
  Box(match(n).case(1).then("low").else("high") as "low" | "high");`,
      `const level: "low" | "high" = f(1).value;`,
    ],
  ];
  it.each(published)("keeps that type in the declaration file: %s", (_name, body, use) => {
    const { code, expanded } = expand(body);
    expect(expanded, code).toEqual([]);
    const { text, errors } = declarationsOf(code, use);
    expect(errors, `${code}\n---\n${text}`).toEqual([]);
    // And not because it is `any`.
    expect(text).not.toMatch(/\bany\b/);
  });

  // To the source's checker `case { kind: "user" }:` compares `a` with an
  // object, which leaves `never` or the other member of the union.
  it("a match: switch whose patterns bind nothing", async () => {
    const body = `import "@typesugar/std/syntax/match";
type Actor = { kind: "bot"; id: number } | { kind: "user"; name: string };
function f(a: Actor): Box<Actor> | null {
  match: switch (a) {
    case { kind: "user" }: return Box(a);
    default: return null;
  }
}
function g(a: Actor): Box<{ who: Actor }> {
  match: switch (a) {
    case { kind: "user" }: return Box({ who: a });
    case { kind: "bot" }: return Box({ who: a });
  }
}
function h(b: Box<Actor>): Box<Actor> {
  match: switch (b.value) {
    case { kind: "user" }: return Box(b.value);
    default: return Box(b.value);
  }
}
function d(x: Date | string): Box<Date | string> | null {
  match: switch (x) {
    case Date(_t): return Box(x);
    default: return null;
  }
}
function w(a: Actor, name: string): Box<{ a: Actor }> {
  match: switch (a) {
    case { kind: "user", name }: return Box({ a, name });
    default: return Box({ a, name });
  }
}
// The type arguments aren't the argument's own type.
function m(a: Actor): Dict<number, Actor> | null {
  match: switch (a) {
    case { kind: "user" }: return Dict(new Map([[1, a]]));
    default: return null;
  }
}
function e(xs: Actor[]): Box<Actor> {
  match: switch (xs[0]) {
    case { kind: "user" }: return Box(xs[0]);
    default: return Box(xs[1]);
  }
}
const u: Actor = { kind: "user", name: "n" };
export const r = [f(u), g(u), h(Box(u)), d("x"), w(u, "p"), m({ kind: "bot", id: 1 }), e([u])];`;
    const { code, expanded } = expand(body);
    expect(expanded, code).toEqual([]);
    const user = { kind: "user", name: "n" };
    expect(await run(code, (a) => a), code).toEqual([
      user,
      { who: user },
      user,
      null,
      { a: user, name: "n" },
      null,
      user,
    ]);
  });

  it("a declared type that no test or assignment can narrow keeps its name", () => {
    const { code, expanded } = expand(`import "@typesugar/std/syntax/numeric/ops";
import { rational, type Rational } from "@typesugar/math";
let balance: Rational = rational(1n, 2n);
export function deposit(m: Rational) {
  balance = balance + m;
  return Box(balance);
}
export function total(xs: Rational[], acc: Rational) {
  for (const x of xs) acc = acc + x;
  return Box({ acc });
}
const bad: Box<string> = deposit(balance);`);
    expect(code).toContain("Box<Rational>");
    expect(code).toContain("acc: Rational");
    expect(expanded, code).toEqual(["TS2322"]);
  });

  it("is checked with that type", () => {
    const { code, expanded } =
      expand(`${SHAPE}export function onlySquare(s: Shape): Box<{ w: number; s: { kind: "s"; w: number } }> {
  match: switch (s) {
    case { kind: "s", w }: return Box({ w, s });
    case { kind: "c" }: throw new Error("no");
  }
}
export function wrong(s: Shape): Box<{ s: { kind: "c" } }> {
  match: switch (s) {
    case { kind: "s", w }: return Box({ s });
    case { kind: "c" }: throw new Error("no");
  }
}`);
    expect(code).toContain("typeof s");
    expect(expanded, code).toEqual(["TS2322"]);
  });
});

describe("a match arm without strictNullChecks", () => {
  it("an empty array isn't written as undefined[]", () => {
    const { code, source, expanded } = expand(
      `import { match } from "@typesugar/std";
export const f = (k: string) => {
  const b = Box(match(k).case("a").then(["x"]).else([]));
  const c = Box(match(k).case("a").then({ list: ["x"] }).else({ list: [] }));
  b.value.push("y");
  c.value.list.push("y");
  return b;
};`,
      false
    );
    expect(code).not.toContain("undefined[]");
    expect(source).toEqual([]);
    expect(expanded, code).toEqual([]);
  });

  it("a null beside a name a macro binds isn't written as null", () => {
    const { code, expanded } = expand(
      `import "@typesugar/std/syntax/do";
declare function getUser(): Promise<{ id: number }>;
export const f = () => {
  return let: { u << getUser(); } yield: Box({ note: null, u });
};
export const n = async () => (await f()).value.note.length;`,
      false
    );
    expect(code).toMatch(/note: any;/);
    expect(expanded, code).toEqual([]);
  });
});

describe("a null before ?. in a macro's block", () => {
  it("gives undefined for the user's own variable", async () => {
    const { code } = expand(`import "@typesugar/std/syntax/match";
type E = { t: "a"; n: number } | { t: "n" };
const f = (e: E): boolean => {
  match: switch (e) {
    case { t: "a", n }:
      const hit = n > 1 ? Box(n) : null;
      return hit?.value === undefined;
    case { t: "n" }: return true;
  }
};
export const r = [f({ t: "a", n: 1 }), f({ t: "a", n: 2 })];`);
    expect(await run(code, (a) => a), code).toEqual([true, false]);
  });

  // Erasing it would give `null`, which nothing says isn't the source's `undefined`.
  it("is reported for a name the pattern binds that another variable has", () => {
    const { code, expanded } = expand(`import { match } from "@typesugar/std";
type E = { t: "a"; hit: Box<number> | null } | { t: "n" };
export const f = (hit: Box<number> | null, e: E): boolean => match(e).case({ t: "a", hit }).then(hit?.value === undefined).case({ t: "n" }).then(false);`);
    expect(expanded, code).toEqual(["TS9227"]);
  });
});

describe("errors an assertion must not hide", () => {
  const cases: Array<[name: string, body: string, expanded: string[]]> = [
    [
      "undefined where the source only excludes null",
      `type V = { n: number | null };
declare function use(a: null): void;
export const f = (o?: { b: Box<V> }) => { if (o?.b.value.n === null) return; use(o?.b.value.n); };`,
      ["TS2345"],
    ],
    [
      "a pattern's property with no check",
      `export const f = (b: Box<{ u: { n: string } | null }>) => { const { u } = b.value; return u.n; };`,
      ["TS18047"],
    ],
    ["a write to a value just made", `const o = { n: 1 };\nBox(o.n).value = 5;`, ["TS9227"]],
    [
      "a read with no check",
      `export const f = (b: Box<{ x?: { y: number } }>) => b.value.x.y;`,
      ["TS2532"],
    ],
    [
      "narrowing lost in a closure",
      `export const f = (b: Box<{ x?: { y: number } }>) => { if (b.value.x) return () => b.value.x.y; return 0; };`,
      ["TS2532"],
    ],
    [
      "the wrong arm of a union",
      `type U = { t: 1; a: number } | { t: 2; c: string };
export const f = (b: Box<{ u: U }>) => b.value.u.t === 1 ? b.value.u.c : 0;`,
      ["TS2339"],
    ],
    [
      "a null in a chain with no ?. after it",
      `${VALUE}export const r = [o?.b.value.n.z, o?.b.value.nope, o?.b.value.f("x")];`,
      ["TS2339", "TS2345", "TS2531"],
    ],
    [
      "a null value behind ?.",
      `export const f = (b?: Box<{ k: number } | null>) => b?.value.k;`,
      ["TS18047"],
    ],
    [
      "a constructor's argument, read at once",
      `export const r = [Box<string>(1).value, Box<{ k: number; s: string }>({ k: "x" }).value.k, Box<{ k: number }>({ k: 1, zz: 2 }).value];`,
      ["TS1360", "TS2322", "TS2353"],
    ],
    // Finding 4: writes the checker refuses for the receiver.
    ["a const", `const b = Box(1);\nb.value = 5;`, ["TS2588"]],
    ["a const behind a cast", `const b = Box(1);\n(b as Box<number>).value = 5;`, ["TS2588"]],
    ["a const in a cast target", `const b = Box(1);\n(b.value as number) = 5;`, ["TS2352"]],
    [
      "read-only properties under a union key",
      `declare const ro: { readonly a: Box<number>; readonly b: Box<number> };
export function f(k: "a" | "b") { ro[k].value = 5; }`,
      ["TS2540", "TS2540"],
    ],
    [
      "an `as const` object under keyof",
      `const fz = { a: Box(1), b: Box(2) } as const;
export function f(k: keyof typeof fz) { fz[k].value = 5; }`,
      ["TS2540", "TS2540"],
    ],
    [
      "read-only properties under a generic key",
      `declare const ro: { readonly a: Box<number>; readonly b: Box<number> };
export function f<K extends keyof typeof ro>(k: K) { ro[k].value = 5; }`,
      ["TS2322"],
    ],
    ["a read-only tuple", `declare const t: readonly [Box<number>];\nt[0].value = 2;`, ["TS2540"]],
    [
      "read-only index signatures and symbol keys",
      "declare const key: unique symbol;\n" +
        "declare const a: { readonly [x: `a${string}`]: Box<number> };\n" +
        "declare const b: { readonly [key]: Box<number> };\n" +
        'a["ab"].value = 5; b[key].value = 5;',
      ["TS2322", "TS2540", "TS2542"],
    ],
    [
      "a module's export, under a key",
      `import * as ns from "./vars.js";
namespace N { export const c = Box(2); }
ns["m"].value = 5; N["c"].value = 5;`,
      ["TS2540", "TS2540"],
    ],
    ["a getter", `class C { get b() { return Box(1); } }\nnew C().b.value = 2;`, ["TS2540"]],
    [
      "a readonly field outside its constructor",
      `class C { readonly b = Box(1); constructor() { const g = () => { this.b.value = 2; }; g(); } f() { this.b.value = 3; } }`,
      ["TS2540", "TS2540"],
    ],
  ];
  it.each(cases)("%s", (_name, body, expected) => {
    const { code, expanded } = expand(body);
    expect(expanded, code).toEqual(expected);
  });

  it("a read-only accessor", () => {
    const { code, source, expanded } = expand(`let f = Fixed(1);\nf.value = 2;`);
    expect(source).toEqual(["TS2540"]);
    expect(expanded, code).toEqual(["TS2322"]);
  });
});

describe("writes the checker allows", () => {
  const cases: Array<[name: string, body: string, value: unknown]> = [
    [
      "variables, parameters, properties, elements, patterns and for-of",
      `let b = Box(1);
const o = { b: Box(2), xs: [Box(3)] };
const f = (p: Box<number>) => { p.value = 3; return p.value; };
b.value = 5; b.value += 1; o.b.value++; o.xs[0].value = 9;
[b.value, o.b.value] = [o.b.value, b.value];
const before = b.value;
for (b.value of [4, 8]);
export const r = [before, b.value, o.b.value, o.xs[0].value, f(Box(1))];`,
      [3, 8, 6, 9, 3],
    ],
    [
      "an index signature",
      `const rec: Record<string, Box<number>> = { a: Box(1) };
rec.a.value = 5; rec["b"] = Box(1); rec["b"].value = 6;
export const r = [rec.a.value, rec.b.value];`,
      [5, 6],
    ],
    [
      "template, symbol and unique-symbol keys",
      "const key: unique symbol = Symbol(), k: symbol = Symbol();\n" +
        "const t: { [x: `a${string}`]: Box<number> } = { ab: Box(1) };\n" +
        "const s: { [key]: Box<number> } = { [key]: Box(1) };\n" +
        "const y: { [x: symbol]: Box<number> } = { [k]: Box(1) };\n" +
        't.ab.value = 2; t["ab"].value += 3; s[key].value = 6; y[k].value = 7;\n' +
        "export const r = [t.ab.value, s[key].value, y[k].value];",
      [5, 6, 7],
    ],
    [
      "a readonly field in its own constructor",
      `class C { readonly m: Box<number>; constructor(readonly n: Box<number>) { this.m = Box(1); this.m.value = 5; this.n.value = 6; } }
const c = new C(Box(1));
export const r = [c.m.value, c.n.value];`,
      [5, 6],
    ],
    [
      "a namespace's variable",
      `namespace N { export let m = Box(1); }\nN.m.value = 5;\nexport const r = N.m.value;`,
      5,
    ],
    [
      "a member of any",
      `const o: any = { a: Box(1) };\n(o.a as Box<number>).value = 5;\nexport const r = (o.a as Box<number>).value;`,
      5,
    ],
    [
      "tuples, union and generic keys of writable properties",
      `const o = { a: Box(1), b: Box(2) };
const t: [Box<number>, Box<number>] = [Box(1), Box(2)];
const f = <K extends keyof typeof o>(k: K, j: "a" | "b", i: 0 | 1) => { o[k].value = 5; o[j].value = 6; t[i].value = 7; };
f("a", "b", 1);
export const r = [o.a.value, o.b.value, t[1].value];`,
      [5, 6, 7],
    ],
  ];
  it.each(cases)("%s", async (_name, body, value) => {
    const { code, source, expanded } = expand(body);
    expect(await sameResult(body, code), code).toEqual(value);
    expect(source).toEqual([]);
    expect(expanded, code).toEqual([]);
  });
});
