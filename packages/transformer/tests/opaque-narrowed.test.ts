/**
 * Members of an `@opaque` type read from a value whose type isn't that type
 * itself but an intersection, a union or a type parameter: `isSome(o)` gives
 * `Opt<A> & { __some: true }`. Each case is compiled and run, and its expanded
 * program is checked: it has the errors of the source, plus a TS9228 for each
 * member that no rewrite is right for.
 */

import { describe, it, expect, beforeAll, afterAll } from "vitest";
import * as fs from "fs";
import * as os from "os";
import * as path from "path";
import * as ts from "typescript";
import { checkExpandedProgram } from "@typesugar/transformer-core";
import { TransformationPipeline, transformCode } from "../src/pipeline.js";

const repoRoot = path.resolve(__dirname, "..", "..", "..");
const options: ts.CompilerOptions = {
  strict: true,
  target: ts.ScriptTarget.ES2022,
  module: ts.ModuleKind.NodeNext,
  moduleResolution: ts.ModuleResolutionKind.NodeNext,
  noEmit: true,
  skipLibCheck: true,
  types: [],
};

const LIB = `import "typesugar";
/** @opaque A | null */
export interface Opt<A> {
  map<B>(f: (a: A) => B): Opt<B>;
  toArray(): A[];
  toString(): string;
}
export function some<A>(a: A): Opt<A> { return a as any; }
export function none(): Opt<never> { return null as any; }
export function isSome<A>(o: Opt<A>): o is Opt<A> & { __some: true } { return (o as any) !== null; }
export function map<A, B>(o: Opt<A>, f: (a: A) => B): Opt<B> { return (o as any) === null ? (o as any) : (f(o as any) as any); }
export function toArray<A>(o: Opt<A>): A[] { return (o as any) === null ? [] : [o as any]; }
export function toString<A>(o: Opt<A>): string { return (o as any) === null ? "none" : "some " + (o as any); }

/** @opaque A */
export interface Box<A> { readonly value: A; same(): Box<A>; twice(): string }
export function box<A>(a: A): Box<A> { return a as any; }
export function same<A>(b: Box<A>): Box<A> { return b; }
`;

/** Another opaque type with a `value` and a `twice` of its own. */
const TIN = `import "typesugar";
/** @opaque A */
export interface Tin<A> { readonly value: A; open(): string; twice(): string }
export function open<A>(t: Tin<A>): string { return "tin " + (t as any); }
export function twice<A>(t: Tin<A>): string { return "tins " + (t as any); }
`;

/** Companion functions that take less than the method they are for, and one no import can name. */
const PICKY = `import "typesugar";
/** @opaque A */
export interface Num<A> { value: A; sum(): number; plus(n: number): string; show(): string; in(): string; await(): string; eval(): string }
export function sum(n: Num<number[]>): number { return (n as any).reduce((a: number, b: number) => a + b, 0); }
export function plus(n: Num<number>, m: string): string { return (n as any) + m.toUpperCase(); }
export function show(n: Num<number> | Num<string>): string { return "num " + (n as any); }
function within(n: Num<number>): string { return "in " + (n as any); }
export { within as in, within as await, within as eval };
export interface HasValue<A> { readonly value: A }
/** @opaque A */
export interface Step<A> extends HasValue<A> { readonly value: A; next(): Step<A> }
export function step<A>(a: A): Step<A> { return a as any; }
export function next<A>(s: Step<A>): HasValue<A> { return s; }
/** @opaque { value: A } */
export interface Held<A> { value: A }
export const held = { value: 1 } as unknown as Held<number> & { __brand: 1 };
`;

const HEADER = `import { type Opt, type Box, some, none, isSome, box } from "./lib.js";
import type { Tin } from "./tin.js";
import type { Num } from "./picky.js";
type Brand = { __brand: 1 };
`;

let dir: string;
beforeAll(() => {
  dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "typesugar-narrowed-")));
  fs.symlinkSync(path.join(repoRoot, "node_modules"), path.join(dir, "node_modules"), "dir");
  // Box's own `twice` is in the module with its type.
  const lib = `${LIB}export function twice<A>(b: Box<A>): string { return "boxes " + (b as any); }\n`;
  fs.writeFileSync(path.join(dir, "lib.ts"), lib);
  fs.writeFileSync(path.join(dir, "tin.ts"), TIN);
  fs.writeFileSync(path.join(dir, "picky.ts"), PICKY);
});
afterAll(() => fs.rmSync(dir, { recursive: true, force: true }));

const shared = new Map<string, ts.SourceFile | undefined>();

function compile(body: string): { code: string; source: string[]; expanded: string[] } {
  const file = path.join(dir, "use.ts");
  const text = `${HEADER}${body}\n`;
  fs.writeFileSync(file, text);
  const host = ts.createCompilerHost(options, true);
  const parse = host.getSourceFile;
  host.getSourceFile = (name, ...rest) => {
    if (name === file) return parse.call(host, name, ...rest);
    if (!shared.has(name)) shared.set(name, parse.call(host, name, ...rest));
    return shared.get(name);
  };
  const program = ts.createProgram([file], options, host);
  const expansion = transformCode(text, { fileName: file, compilerOptions: options });
  const { code, checked = { code, erasedReads: undefined } } = expansion;
  const { diagnostics } = checkExpandedProgram({
    program,
    host,
    mapPositions: false,
    files: new Set([file]),
    expanded: new Map([
      [file, { text: checked.code, map: () => null, erasedReads: () => checked.erasedReads }],
    ]),
  });
  const codes = (ds: readonly ts.Diagnostic[]) => ds.map((d) => `TS${d.code}`).sort();
  const sf = program.getSourceFile(file)!;
  return {
    code,
    source: codes([...program.getSyntacticDiagnostics(sf), ...program.getSemanticDiagnostics(sf)]),
    expanded: codes(diagnostics),
  };
}

/** `r` of the emitted JavaScript, with the real modules of this folder. */
function run(code: string): unknown {
  const load = (text: string): Record<string, unknown> => {
    const js = ts.transpileModule(text, {
      compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
    }).outputText;
    const exports: Record<string, unknown> = {};
    new Function("exports", "require", js)(exports, (from: string) =>
      from.startsWith("./")
        ? load(fs.readFileSync(path.join(dir, from.replace(/\.js$/, ".ts")), "utf8"))
        : {}
    );
    return exports;
  };
  return load(code).r;
}

describe("a member of an @opaque type read through another type", () => {
  const cases: Array<[name: string, body: string, value: unknown]> = [
    [
      "the type itself",
      `const f = (o: Opt<number>) => o.map((x) => x + 1);\nexport const r = [f(some(1)), f(none())];`,
      [2, null],
    ],
    [
      "narrowed by a type guard",
      `const f = (o: Opt<number>) => (isSome(o) ? o.map((x) => x + 1).toArray() : [0]);
export const r = [f(some(1)), f(none())];`,
      [[2], [0]],
    ],
    [
      "narrowed by an early return, called twice",
      `const f = (o: Opt<number>) => { if (!isSome(o)) return "-"; o.map((x) => x); return o.toArray().length; };
export const r = [f(some(1)), f(none())];`,
      [1, "-"],
    ],
    [
      "an intersection and an alias of one",
      `type Known<A> = Opt<A> & Brand;
const f = (o: Opt<number> & Brand) => o.map((x) => x + 1);
const g = (o: Known<number>) => o.map<string>((x) => "n" + x);
export const r = [f(some(1) as any), g(some(2) as any)];`,
      [2, "n2"],
    ],
    [
      "a type parameter, narrowed as well",
      `const f = <T extends Opt<number>>(o: T) => o.map((x) => x + 1);
const g = <T extends Opt<number>>(o: T) => (isSome(o) ? o.map((x) => x + 2) : 0);
const h = <T extends Opt<number> & Brand>(o: T) => o.toArray();
export const r = [f(some(1)), g(some(1)), h(some(1) as any)];`,
      [2, 3, [1]],
    ],
    [
      "a method that Object has too",
      `const f = (o: Opt<number>) => (isSome(o) ? o.toString() : "-");\nexport const r = f(some(1));`,
      "some 1",
    ],
    [
      "a receiver with an effect, evaluated once",
      `let n = 0;
const next = (): Opt<number> & Brand => { n++; return some(n) as any; };
const a = next().map((x) => x * 10);
export const r = [a, n];`,
      [10, 1],
    ],
    [
      "a call after a ?.",
      `const f = (o?: Opt<number> & Brand) => o?.map((x) => x + 1).toArray();
const g = <T extends Opt<number> & Brand>(o?: T) => o?.toArray();
export const r = [f(some(1) as any), f(none() as any), f(), g(some(1) as any), g()];`,
      [[2], [], undefined, [1], undefined],
    ],
    [
      "an accessor",
      `const f = (b: Box<number> & Brand) => b.value + 1;
const g = <T extends Box<number> & Brand>(b: T) => b.value + 2;
const h = (b: Box<{ k: number }> & Brand) => b.value.k;
export const r = [f(box(1) as any), g(box(1) as any), h(box({ k: 5 }) as any)];`,
      [2, 3, 5],
    ],
    [
      "two opaque types: the one that has the member",
      `const both = box(1) as unknown as Box<number> & Tin<number>;
export const r = [both.same(), both.open(), both.value];`,
      [1, "tin 1", 1],
    ],
    [
      "a write",
      `const f = (n: Num<number> & Brand) => { n.value = 5; return n.value + 1; };
export const r = f(1 as any);`,
      6,
    ],
    [
      "a representation with a value of its own",
      `import { held } from "./picky.js";\nexport const r = held.value;`,
      1,
    ],
    [
      "a companion that gives a supertype of what its method does",
      `import { type Step, step } from "./picky.js";
const f = (s: Step<number>) => s.next().value;
export const r = f(step(1));`,
      1,
    ],
    [
      "what a match gives",
      `import { match } from "@typesugar/std";
type M = { k: "l" } | { k: "m" };
const f = (m: M) => {
  const o = match(m).case({ k: "l" }).then(some(7)).case({ k: "m" }).then(some(0));
  const b = match(m).case({ k: "l" }).then(box(7)).case({ k: "m" }).then(box(0));
  return [o.map((x) => x + 1), b.value];
};
export const r = [f({ k: "l" }), f({ k: "m" })];`,
      [
        [8, 7],
        [1, 0],
      ],
    ],
  ];

  it.each(cases)("%s", (_name, body, value) => {
    const { code, source, expanded } = compile(body);
    expect(run(code), code).toEqual(value);
    expect(source).toEqual([]);
    expect(expanded, code).toEqual([]);
  });

  it("one that an extension's call follows, after a ?.", () => {
    const { code, expanded } = compile(`/** @extension */
function kindOf(self: { k: number }): "odd" | "even" { return self.k % 2 ? "odd" : "even"; }
type K = { k: number };
const f = (b?: Box<K>) => (b?.value.kindOf() === "odd" ? b.value.k : 0);
const g = (b?: Box<K | null> & Brand) => (b?.value?.kindOf() === "odd" ? b.value.k : 0);
const h = <T extends Box<K> & Brand>(o?: { b: T }) => o?.b.value.kindOf();
const i = (o?: Opt<K> & Brand) => o?.map((x) => ({ k: x.k + 1 })).toArray()[0]?.kindOf();
export const r = [
  f(box({ k: 1 })), f(), g(box({ k: 3 }) as any), g(box(null) as any), g(),
  h({ b: box({ k: 2 }) as any }), h(), i(some({ k: 2 }) as any), i(none() as any), i(),
];`);
    expect(run(code)).toEqual([1, 0, 3, 0, 0, "even", undefined, "odd", undefined, undefined]);
    expect(expanded, code).toEqual([]);
  });

  it.each([
    [
      "two opaque types that both have the method",
      `export const f = (b: Box<number> & Tin<number>) => b.twice();`,
      "b.twice()",
    ],
    [
      "a brand with a method of the same name",
      `export const f = (o: Opt<number> & { map(f: (n: number) => number): number }) => o.map((x: number) => x);`,
      "o.map(",
    ],
    [
      "a union with a type that has the method at run time",
      `export const f = (o: Opt<string> | string[]) => o.toString();`,
      "o.toString()",
    ],
  ])("leaves and reports %s", (_name, body, left) => {
    const { code, source, expanded } = compile(body);
    expect(code).toContain(left);
    expect(source, code).toEqual([]);
    expect(expanded, code).toEqual(["TS9228"]);
  });

  it("adds no import that noUnusedLocals reports", () => {
    const file = path.join(dir, "strict.ts");
    fs.writeFileSync(
      file,
      `import { isSome, type Opt } from "./lib.js";
export const r = (o: Opt<number>) => (isSome(o) ? o.map((x) => x + 1) : null);\n`
    );
    const pipeline = new TransformationPipeline({ ...options, noUnusedLocals: true }, [file], {
      strict: true,
    });
    expect(pipeline.transform(file).code).toMatch(/import \{[^}]*\bmap\b/);
    expect(pipeline.strictTypecheck().map((d) => d.code)).toEqual([]);
  });

  // The checker's `a` is the outer variable, the expansion's the one `let:` binds.
  describe("a name that a macro binds as well", () => {
    const bound = (outer: string, rows: string, body: string, args: string): string =>
      `import "@typesugar/std/syntax/do";
const out: unknown[] = [];
const f = (rows: ${rows}, a: ${outer}) => { let: { a << rows; } yield: { out.push(${body}) } };
f(${args});
export const r = out;`;

    it.each([
      [
        "a branded receiver's method",
        bound(
          "Opt<number> & Brand",
          "number[][]",
          "a.map((x: number) => x + 1)",
          "[[1, 2]], 5 as any"
        ),
        [[2, 3]],
        [],
      ],
      [
        "a narrowed receiver's method",
        `import "@typesugar/std/syntax/do";
const out: unknown[] = [];
const f = (rows: number[][], a: Opt<number>) => {
  if (!isSome(a)) return;
  let: { a << rows; } yield: { out.push(a.map((x) => x + 1)) }
};
f([[1, 2]], some(5));
export const r = out;`,
        [[2, 3]],
        [],
      ],
      [
        "a branded receiver's accessor",
        bound("Box<number> & Brand", "{ value: number }[]", "a.value", "[{ value: 7 }], 5 as any"),
        [7],
        [],
      ],
      [
        "an accessor of the same type",
        bound("Box<number>", "Box<number>[]", "a.value", "[box(7)], box(5)"),
        [7],
        [],
      ],
      [
        "a method of the same type",
        bound("Box<number>", "Box<number>[]", "a.twice()", "[box(7)], box(5)"),
        ["boxes 7"],
        [],
      ],
      [
        "the parameter of a callback",
        bound(
          "(Opt<number> & Brand)[]",
          "number[][][]",
          "a.map((x) => x.map((y) => y + 1))",
          "[[[1, 2]]], []"
        ),
        [[[2, 3]]],
        [],
      ],
      [
        "a pattern in a callback's parameters",
        bound(
          "{ b: Box<number> & Brand }[]",
          "{ b: { value: number } }[][]",
          "a.map(({ b }) => b.value)",
          "[[{ b: { value: 7 } }]], []"
        ),
        [[7]],
        [],
      ],
      [
        "what a call gives",
        bound(
          "Opt<number> & Brand",
          "number[][]",
          "(<T>(t: T) => t)(a).map((x: number) => x + 1)",
          "[[1, 2]], 5 as any"
        ),
        [[2, 3]],
        [],
      ],
      [
        "a constant",
        bound(
          "Box<number> & Brand",
          "{ value: number }[]",
          "(() => { const z = [a]; for (const y of z) return y.value; })()",
          "[{ value: 7 }], 5 as any"
        ),
        [7],
        [],
      ],
      [
        "a constant of the macro's own statements",
        bound(
          "Box<number> & Brand",
          "{ value: number }[]",
          "(() => { const { b } = { b: a }; return b.value; })()",
          "[{ value: 7 }], 5 as any"
        ),
        [7],
        [],
      ],
      [
        "a constant in the statement before",
        `import "@typesugar/std/syntax/match";
type L = { k: "l"; p: { value: number } } | { k: "n" };
const f = (l: L, p: Box<number> & Brand): unknown => {
  match: switch (l) {
    case { k: "l", p }: const z = p; const { b } = { b: p }; function g() { return p; } return [z.value, b.value, g().value];
    case { k: "n" }: return 0;
  }
};
export const r = f({ k: "l", p: { value: 7 } }, 5 as any);`,
        [7, 7, 7],
        [],
      ],
      [
        "a member of this",
        bound(
          "Box<number> & Brand",
          "{ value: number }[]",
          "{ b: a, m() { return this.b.value; } }.m()",
          "[{ value: 7 }], 5 as any"
        ),
        [7],
        [],
      ],
      [
        "a type taken from the name",
        bound(
          "Box<number> & Brand",
          "{ value: number }[]",
          "(() => { const z: typeof a = a; return z.value; })()",
          "[{ value: 7 }], 5 as any"
        ),
        [7],
        [],
      ],
      [
        "what the macro gives, read after it",
        `import { match } from "@typesugar/std";
type L = { k: "l"; p: { value: number } } | { k: "n" };
const f = (l: L, p: Box<number> & Brand): unknown => {
  const z = match(l).case({ k: "l", p }).then(p).case({ k: "n" }).then(p);
  return z.value;
};
export const r = f({ k: "l", p: { value: 7 } }, 5 as any);`,
        { value: 7 },
        ["TS9228"],
      ],
      [
        "a branded value of its own beside it",
        bound(
          "string",
          "number[]",
          "[box(5) as Box<number> & Brand].map((x) => x.value === undefined)",
          "[7], ''"
        ),
        [[true]],
        ["TS9228"],
      ],
      [
        "a name no other variable has",
        `import "@typesugar/std/syntax/do";
const out: unknown[] = [];
const f = (rows: number[], bs: (Box<number> & Brand)[]) => {
  let: { least << rows; } yield: { out.push(bs.filter((b) => b.value > least).map((b) => b.value)) }
};
f([1], [box(1), box(2)] as any);
export const r = out;`,
        [[2]],
        [],
      ],
      [
        "a name of the standard library's",
        `import "@typesugar/std/syntax/do";
const out: unknown[] = [];
const f = (rows: number[], b: Box<number> & Brand) => {
  let: { escape << rows; } yield: { out.push(b.value + escape) }
};
f([1], box(2) as any);
export const r = out;`,
        [3],
        [],
      ],
      [
        "an accessor another type has too",
        bound("Box<number>", "{ value: number }[]", "a.value", "[{ value: 7 }], box(5)"),
        [{ value: 7 }],
        ["TS9228"],
      ],
      [
        "an accessor another type has too, in a callback",
        bound(
          "Box<number>[]",
          "{ value: number }[][]",
          "a.map((x) => x.value)",
          "[[{ value: 7 }]], []"
        ),
        [[{ value: 7 }]],
        ["TS9228"],
      ],
      [
        "an accessor of an any",
        bound("Box<number>", "any[]", "a.value", "[{ value: 7 }], box(5)"),
        [{ value: 7 }],
        ["TS9228"],
      ],
      [
        "an accessor of an index signature",
        bound("Box<number>", "Record<string, number>[]", "a.value", "[{ value: 7 }], box(5)"),
        [{ value: 7 }],
        ["TS9228"],
      ],
      [
        "an accessor of an @opaque type whose representation has it",
        `import type { Held } from "./picky.js";
${bound("Box<number>", "Held<number>[]", "a.value", "[{ value: 7 } as any], box(5)")}`,
        [{ value: 7 }],
        ["TS9228"],
      ],
      [
        "an accessor another type doesn't have",
        bound("Box<number>", "{ v: number }[]", "a.value", "[{ v: 7 }], box(5)"),
        [{ v: 7 }],
        ["TS2339"],
      ],
      [
        "a union's accessor",
        bound(
          "Box<number> | Box<string>",
          "(Box<number> | Box<string>)[]",
          "a.value",
          "[box(7)], box(5)"
        ),
        [7],
        [],
      ],
      [
        "a type parameter's accessor",
        `import "@typesugar/std/syntax/do";
const out: unknown[] = [];
const f = <T extends Box<number>>(rows: T[], a: T) => { let: { a << rows; } yield: { out.push(a.value) } };
f([box(7)], box(5));
export const r = out;`,
        [7],
        [],
      ],
    ])("%s", (_name, body, value, errors) => {
      const { code, expanded } = compile(body);
      expect(run(code), code).toEqual(value);
      expect(expanded, code).toEqual(errors);
    });
  });

  it.each([
    ["a value it doesn't take", `(n: Num<string> & Brand) => n.sum()`, /sum\(n\)/, ["TS2345"]],
    [
      "an argument it doesn't take",
      `(n: Num<number> & Brand) => n.plus(1)`,
      /plus\(n, 1\)/,
      ["TS2345"],
    ],
    [
      "a type parameter it doesn't take",
      `<T extends Num<string>>(n: T) => n.sum()`,
      /sum\(n\)/,
      ["TS2345"],
    ],
    [
      "one member of a union it doesn't take",
      `(n: Num<number[]> | Num<string>) => n.sum()`,
      /n\.sum\(\)/,
      ["TS9228"],
    ],
    ["a union it takes", `(n: Num<number> | Num<string>) => n.show()`, /show\(n\)/, []],
    [
      "branded values of one type",
      `(n: Opt<number> & (Brand | { __tag: 1 })) => n.map((x) => x + 1)`,
      /map\(n, /,
      [],
    ],
    ["a name no import can bind", `(n: Num<number>) => n.in()`, /n\.in\(\)/, ["TS9228"]],
    [
      "await, which no module can import",
      `(n: Num<number>) => n.await()`,
      /n\.await\(\)/,
      ["TS9228"],
    ],
    ["eval, which no module can import", `(n: Num<number>) => n.eval()`, /n\.eval\(\)/, ["TS9228"]],
    [
      "a name no import can bind, branded",
      `(n: Num<number> & Brand) => n.in()`,
      /n\.in\(\)/,
      ["TS9228"],
    ],
  ])("the companion's call is checked: %s", (_name, body, emitted, errors) => {
    const { code, source, expanded } = compile(`export const f = ${body};`);
    expect(source).toEqual([]);
    expect(code).toMatch(emitted);
    expect(expanded, code).toEqual(errors);
  });

  it("a type from a published .d.ts", () => {
    const { code, expanded } =
      compile(`import { isSome as has, type Option } from "@typesugar/fp/data/option";
export const f = (o: Option<number>) => (has(o) ? o.map((x) => x + 1) : o);`);
    expect(code).toMatch(/map\(o, /);
    expect(expanded, code).toEqual([]);
  });

  it("inside the type's own module, a branded value stays as written", () => {
    const text = `${LIB}export const f = (b: Box<number> & { __brand: 1 }) => [b.value, b.same()];`;
    const { code } = transformCode(text, {
      fileName: path.join(dir, "own.ts"),
      compilerOptions: options,
    });
    expect(code).toContain("[b.value, b.same()]");
  });

  it.each(["Box<number>", "Box<number> & Brand"])("super stays as written: %s", (type) => {
    const { code, expanded } = compile(`declare const Base: new () => ${type};
export class D extends Base { a() { return super.value; } b() { return super.twice(); } }`);
    expect(code).toContain("return super.value;");
    expect(code).toContain("return super.twice();");
    expect(expanded, code).toEqual(["TS9228", "TS9228"]);
  });

  it("the type TS9228 tells you to name", () => {
    const body = `interface Sub extends Box<number> {}
const g = (b: Readonly<Box<number>>) => (b as Box<number>).value;
const h = (b: Sub) => (b as Box<number>).twice();
const i = (b: Box<number> & Tin<number>) => [(b as Box<number>).twice(), (b as Tin<number>).twice()];
const j = (o: Opt<number> | Opt<string>) => (o as Opt<number | string>).toArray();
export const r = [g(box(1)), h(box(1) as any), i(box(1) as any), j(some("a"))];`;
    const { code, expanded } = compile(body);
    expect(run(code), code).toEqual([1, "boxes 1", ["boxes 1", "tins 1"], ["a"]]);
    expect(expanded, code).toEqual([]);
  });
});
