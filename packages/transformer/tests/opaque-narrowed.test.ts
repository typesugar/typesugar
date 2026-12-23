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

const EXT = `import type { Opt } from "./lib.js";
export function shout<A>(self: Opt<A>, mark: string): string { return (self as any) + mark; }
`;

const HEADER = `import { type Opt, type Box, some, none, isSome, box } from "./lib.js";
import type { Tin } from "./tin.js";
/** @extension */
import { shout } from "./ext.js";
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
  fs.writeFileSync(path.join(dir, "ext.ts"), EXT);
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
      "a union of instances",
      `const f = (o: Opt<number> | Opt<string>) => o.toArray();\nexport const r = [f(some(1)), f(some("a"))];`,
      [[1], ["a"]],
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
      "a generic extension",
      `const f = (o: Opt<number> & Brand) => o.shout("!");\nexport const r = f(some(1) as any);`,
      "1!",
    ],
  ];

  it.each(cases)("%s", (_name, body, value) => {
    const { code, source, expanded } = compile(body);
    expect(run(code), code).toEqual(value);
    // The checker doesn't know the extension methods of the source.
    const errors = source.filter((c) => c !== "TS2339");
    expect(expanded, code).toEqual(errors);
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
    [
      "a call after a ?.",
      `export const f = (o?: Opt<number> & Brand) => o?.map((x) => x);`,
      "o?.map(",
    ],
  ])("leaves and reports %s", (_name, body, left) => {
    const { code, source, expanded } = compile(body);
    expect(code).toContain(left);
    expect(source, code).toEqual([]);
    expect(expanded, code).toEqual(["TS9228"]);
  });

  it.each([
    ["narrowed", `isSome(o) ? o.map((x) => x + 1) : null`, false],
    ["narrowed, beside a direct call", `isSome(o) ? o.map((x) => x + 1) : o.map((x) => x)`, true],
    ["a name the source uses for a key", `isSome(o) ? { map: o.map((x) => x + 1) } : null`, false],
    [
      "a name the source takes from an object",
      `isSome(o) ? (({ map: m }: { map: number }) => [m, o.map((x) => x)])({ map: 1 }) : null`,
      false,
    ],
  ])("the companion's import is only checked where it is used: %s", (_name, body, imported) => {
    const file = path.join(dir, "strict.ts");
    fs.writeFileSync(
      file,
      `import { isSome, type Opt } from "./lib.js";\nexport const r = (o: Opt<number>) => (${body});\n`
    );
    const pipeline = new TransformationPipeline({ ...options, noUnusedLocals: true }, [file], {
      strict: true,
    });
    const { code, checked } = pipeline.transform(file);
    expect(code).toMatch(/import \{[^}]*\bmap\b/);
    expect(/import \{[^}]*\bmap\b/.test(checked!.code), checked!.code).toBe(imported);
    const errors = pipeline
      .strictTypecheck()
      .map(
        (d) =>
          `${path.basename(d.file?.fileName ?? "")} TS${d.code} ${ts.flattenDiagnosticMessageText(d.messageText, " ")}`
      );
    expect(errors, checked!.code).toEqual([]);
  });

  it.each([
    [
      "beside a name exported from another module",
      `import { isSome, type Opt } from "./lib.js";
export { map } from "./lib.js";
export const r = (o: Opt<number>) => (isSome(o) ? o.map((x) => x) : null);`,
    ],
    [
      "in a file with no import of its own",
      `export const r = (o: import("./lib.js").Opt<number> & { b: 1 }) => o.map((x) => x);`,
    ],
  ])("no unused import is reported %s", (_name, text) => {
    const file = path.join(dir, "strict.ts");
    fs.writeFileSync(file, `${text}\n`);
    const pipeline = new TransformationPipeline({ ...options, noUnusedLocals: true }, [file], {
      strict: true,
    });
    const { code, checked } = pipeline.transform(file);
    expect(code).toMatch(/import \{[^}]*\bmap\b/);
    expect(
      pipeline.strictTypecheck().map((d) => d.code),
      checked!.code
    ).toEqual([]);
  });

  it("an import the source has and doesn't use is reported once", () => {
    const file = path.join(dir, "strict.ts");
    fs.writeFileSync(
      file,
      `import { isSome, map, type Opt } from "./lib.js";\nexport const r = (o: Opt<number>) => isSome(o) && o.map((x) => x);\n`
    );
    const pipeline = new TransformationPipeline({ ...options, noUnusedLocals: true }, [file], {
      strict: true,
    });
    pipeline.transform(file);
    expect(pipeline.strictTypecheck().map((d) => d.code)).toEqual([6133]);
  });

  it("the type TS9228 tells you to name", () => {
    const body = `interface Sub extends Box<number> {}
const g = (b: Readonly<Box<number>>) => (b as Box<number>).value;
const h = (b: Sub) => (b as Box<number>).twice();
const i = (b: Box<number> & Tin<number>) => [(b as Box<number>).twice(), (b as Tin<number>).twice()];
export const r = [g(box(1)), h(box(1) as any), i(box(1) as any)];`;
    const { code, expanded } = compile(body);
    expect(run(code), code).toEqual([1, "boxes 1", ["boxes 1", "tins 1"]]);
    expect(expanded, code).toEqual([]);
  });
});
