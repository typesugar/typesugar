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
`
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

function expand(body: string, strict = true): Expansion {
  const file = path.join(dir, "use.ts");
  const text = `import { Box, Fixed } from "./box.js";\n${body}\n`;
  fs.writeFileSync(file, text);
  const options: ts.CompilerOptions = {
    strict,
    target: ts.ScriptTarget.ES2022,
    module: ts.ModuleKind.NodeNext,
    moduleResolution: ts.ModuleResolutionKind.NodeNext,
    noEmit: true,
    skipLibCheck: true,
    types: [],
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

function emit(code: string): string {
  const out = ts.transpileModule(code, {
    reportDiagnostics: true,
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  });
  expect(out.diagnostics, code).toEqual([]);
  return out.outputText;
}

/** `r` of the emitted JavaScript, with `make` as every constructor. */
async function run(code: string, make: (a: unknown) => unknown): Promise<unknown> {
  const exports: { r?: unknown } = {};
  new Function("exports", "require", emit(code))(exports, () => ({ Box: make, Fixed: make }));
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

describe("errors an assertion must not hide", () => {
  const cases: Array<[name: string, body: string, expanded: string[]]> = [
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
