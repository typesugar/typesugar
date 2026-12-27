/**
 * @typesugar/validate — end-to-end tests through the REAL transformer.
 *
 * Every case is a module of ONE program (building a program per case is what
 * makes such a file slow); a test transforms its module and executes the
 * output against real values.
 */
import { describe, it, expect } from "vitest";
import * as path from "path";
import { inspect } from "util";
import * as ts from "typescript";
import { isInvalid, isValid } from "@typesugar/fp";
import "../macros.js";
import * as runtime from "../index.js";
// @ts-ignore -- load the transformer's built pipeline directly
import { TransformationPipeline } from "../../../transformer/dist/pipeline.js";

const DIR = path.resolve(__dirname, "../..");
const OPTIONS: ts.CompilerOptions = {
  target: ts.ScriptTarget.ES2022,
  module: ts.ModuleKind.ESNext,
  moduleResolution: ts.ModuleResolutionKind.Bundler,
  strict: true,
  skipLibCheck: true,
  types: [],
};

interface Expanded {
  code: string;
  errors: string[];
  warnings: string[];
}

/** One program over `sources` (module name -> body); returns the expansion of one module. */
function program<K extends string>(
  sources: Record<K, string>,
  options: ts.CompilerOptions = {}
): (name: K) => Expanded {
  const files = new Map<string, string>();
  const fileOf = (name: string) => path.join(DIR, `__e2e_${name}.ts`);
  for (const [name, body] of Object.entries<string>(sources)) {
    files.set(
      fileOf(name),
      `import { is, assert, assertType, validate } from "@typesugar/validate";\n${body}`
    );
  }
  let pipeline: InstanceType<typeof TransformationPipeline> | undefined;
  return (name) => {
    pipeline ??= new TransformationPipeline({ ...OPTIONS, ...options }, [...files.keys()], {
      readFile: (f: string) => files.get(f) ?? ts.sys.readFile(f),
      fileExists: (f: string) => files.has(f) || ts.sys.fileExists(f),
    });
    const r = pipeline.transform(fileOf(name));
    const messages = (severity: string) =>
      (r.diagnostics ?? [])
        .filter((d: any) => d.severity === severity)
        .map((d: any) => String(d.message ?? d.messageText));
    return { code: r.code, errors: messages("error"), warnings: messages("warning") };
  };
}

function run(code: string): Record<string, any> {
  const js = ts.transpileModule(code, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText;
  const mod = { exports: {} as Record<string, any> };
  const req = (id: string) => {
    if (id === "@typesugar/validate") return runtime;
    throw new Error("unexpected require: " + id);
  };
  new Function("require", "module", "exports", js)(req, mod, mod.exports);
  return mod.exports;
}

/** Type errors of generated modules, checked together in one program. */
function typecheckOutput(codes: Record<string, string>): string[] {
  const files = new Map(
    Object.entries(codes).map(([name, code]) => [path.join(DIR, `__e2e_out_${name}.ts`), code])
  );
  const options = { ...OPTIONS, noEmit: true };
  const host = ts.createCompilerHost(options);
  const { getSourceFile, fileExists } = host;
  host.getSourceFile = (f, lang, ...rest) =>
    files.has(f)
      ? ts.createSourceFile(f, files.get(f)!, lang, true)
      : getSourceFile.call(host, f, lang, ...rest);
  host.fileExists = (f) => files.has(f) || fileExists.call(host, f);
  const p = ts.createProgram([...files.keys()], options, host);
  return [...files.keys()].flatMap((f) => {
    const sf = p.getSourceFile(f)!;
    return [...p.getSyntacticDiagnostics(sf), ...p.getSemanticDiagnostics(sf)].map(
      (d) =>
        `${path.basename(f)} TS${d.code}: ${ts.flattenDiagnosticMessageText(d.messageText, "\n")}`
    );
  });
}

// ---------------------------------------------------------------------------
// What each type accepts. `is`, `validate` and `assert` must agree on every value.
// ---------------------------------------------------------------------------

const DECLARATIONS = `
  export enum Color { Red, Green }
  export enum Dir { Up = "UP", Down = "DOWN" }
  export type Shape = { kind: "circle"; r: number } | { kind: "square"; side: number };
  export interface Tree { value: number; children: Tree[] }
  export interface Even { odd?: Odd } export interface Odd { n: number; even?: Even }
  export interface Graph { edges: Map<string, Graph> }
  export interface Address { street: string; city: string; zip: string; country: string }
  export interface Order { from: Address; to: Address; via: Address[] }
  export interface Tagged { (a: number): string; tag: string }
  export interface Settings extends Record<string, unknown> { x?: string }
  export class Hidden { #x?: number }
  export interface AppError extends Error { [k: string]: unknown }
  export interface Command extends Function { tag: string }
  export interface TypeOf<T> extends Function { new (...args: any[]): T }
  const AnyBase: any = Object;
  export class Mixed extends AnyBase { own = 1 }
  export class Point { static origin = 0; constructor(public x: number) {} }
  export type UserId = string & { readonly __brand: "UserId" };
  declare global { interface Date { addedByTheProgram(): Date } }
`;

const tagged = Object.assign((a: number) => String(a), { tag: "t" });
class Point {
  static origin = 0;
  constructor(public x: number) {}
}
class Mixed {
  own = 1;
}
const address = { street: "s", city: "c", zip: "z", country: "AU" };

const TYPES: [type: string, accepts: unknown[], rejects: unknown[]][] = [
  ["string | number", ["a", 1], [{}, null]],
  [`"admin"`, ["admin"], ["root"]],
  ["1 | 2 | 3", [2], [99, "2"]],
  ["bigint", [1n], ["x"]],
  ["Color", [0, 1], [5]],
  ["Dir", ["UP"], ["LEFT"]],
  [
    "Shape",
    [
      { kind: "circle", r: 1 },
      { kind: "square", side: 1 },
    ],
    [{ kind: "circle", side: 1 }, { kind: "tri" }],
  ],
  ["{ id: string | number }", [{ id: 1 }], [{ id: true }]],
  ["{ name: string }", [{ name: "a" }], [null, undefined, {}]],
  ["{ x: string | null }", [{ x: null }, { x: "a" }], [{ x: 1 }, {}]],
  ["{ run(): void; n: number }", [{ run: () => {}, n: 1 }], [{ run: {}, n: 1 }]],
  ["{ tags: string[] }", [{ tags: [] }, { tags: ["a"] }], [{ tags: [1] }, []]],
  [
    `{ "first-name": string; 0: number }`,
    [{ "first-name": "a", 0: 1 }],
    [{ "first-name": 1, 0: 1 }],
  ],
  ["[string, number]", [["a", 1]], [[1, "a"], ["a"], ["a", 1, 2]]],
  ["[string, number?]", [["a"], ["a", 1]], [["a", "b"], []]],
  ["[number, ...string[]]", [[1], [1, "a"]], [[1, 2], []]],
  // Real dates lack the method this program adds to Date with `declare global`.
  ["{ at: Date }", [{ at: new Date() }], [{ at: "2020" }]],
  [
    "Tree",
    [{ value: 1, children: [{ value: 2, children: [] }] }],
    [{ value: 1, children: [{ value: "x", children: [] }] }],
  ],
  [
    "Even",
    [{}, { odd: { n: 1, even: { odd: { n: 2 } } } }],
    [{ odd: { n: 1, even: { odd: {} } } }],
  ],
  [
    "Order",
    [{ from: address, to: address, via: [address] }],
    [
      { from: address, to: {}, via: [] },
      { from: address, to: address, via: [{ ...address, zip: 1 }] },
    ],
  ],

  ["Record<string, number>", [{}, { a: 1 }], [{ a: "x" }, null]],
  ["{ [k: number]: string; name: number }", [{ 0: "a", name: 5 }], [{ 0: 1, name: 5 }, { 0: "a" }]],
  [
    "{ [k: string]: string | number; [k: number]: string }",
    [{ a: 1, 0: "x" }],
    [{ 0: 5 }, { a: true }],
  ],
  [
    "{ [k: `data-${string}`]: string }",
    [{ "data-a": "x", other: 1 }, { dat: 1 }],
    [{ "data-a": 1 }, { "data-": 1 }],
  ],
  [
    "{ [k: `x${number}px`]: number }",
    [{ x1px: 1, xpx: "a", xapx: "a", x1: "a" }],
    [{ x1px: "a" }, { "x-1.5px": "a" }],
  ],
  ["Record<UserId, number>", [{ u1: 1 }], [{ u1: "x" }]],

  // Only `ab…z` falls under both patterns.
  ["{ [k: `a${string}` & `${string}z`]: number }", [{ abz: 1, ab: "x", bz: "x" }], [{ abz: "x" }]],

  ["Tagged", [tagged], [(a: number) => String(a), { tag: "t" }]],
  ["(() => void) & { a: number }", [Object.assign(() => {}, { a: 1 })], [() => {}, { a: 1 }]],
  ["typeof Point", [Point], [() => 1, {}]],
  // Reading the `caller` that Function declares would throw.
  ["Command", [tagged], [() => 1, { tag: "t" }]],
  ["Function & { tag: string }", [tagged], [() => 1, { tag: "t" }]],
  ["TypeOf<object>", [Point], [{}]],
  ["SymbolConstructor", [Symbol], [{}]],
  ["Mixed", [new Mixed()], [{}]],

  // Holes read as undefined.
  ["string[]", [["a"], []], [[, "a"], new Array(2), { length: 0 }]],
  ["(string | undefined)[]", [[, "a"]], [[, 1]]],
  ["[string, ...number[]]", [["a", 1]], [["a", , 2]]],

  // An array, a Map or a Date has no string index signature.
  [
    "Record<string, unknown>",
    [{}, { a: 1 }, Object.create(null), new Point(1)],
    [[], [1], new Map(), new Date(), null, () => 1],
  ],

  // These say more than "a record".
  ["AppError", [new Error("a")], [{}, []]],
  ["Settings", [{ x: "a" }], [{ x: 1 }, [1], new Map(), new Error("a")]],
  ["Error & { [k: string]: unknown }", [new Error("a")], [{}]],
  ["Record<string, unknown> & { id: number }", [{ id: 1 }], [{}, Object.assign([], { id: 1 })]],

  // TypeScript rejects an array for a type whose properties are all optional,
  // unless they have a property in common.
  [
    "{ box: { size?: number } }",
    [
      { box: {} },
      { box: { size: 1 } },
      { box: { other: 1 } },
      { box: Object.assign([], { size: 1 }) },
    ],
    [{ box: [] }, { box: [1] }, { box: { size: "a" } }],
  ],
  ["{ a?: number } & { b?: string }", [{}, { b: "a" }], [[], { b: 1 }]],
  ["Partial<Address>", [{}, address], [[]]],
  ["{ 0?: string }", [{}, ["a"]], [[], [1]]],
  ["Hidden", [{}], [[], [1]]],
  ["{ length?: number }", [{}, []], [{ length: "a" }]],
  ["{ length: number }", [[], { length: 1 }], [{}]],
  ["{}", [{}, []], [null]],
  ["{ a?: number } | string[]", [{}, ["a"], []], [[1]]],

  // A key that may hold undefined must still be there.
  ["{ a: number | undefined }", [{ a: 1 }, { a: undefined }], [{}, { a: "x" }]],
  ["{ a: unknown }", [{ a: 1 }, { a: undefined }], [{}]],
  ["{ a?: number }", [{}, { a: 1 }, { a: undefined }], [{ a: "x" }]],

  [
    "Map<string, number>",
    [new Map(), new Map([["a", 1]])],
    [new Map([[1, 1]]), new Map([["a", "b"]]), {}],
  ],
  ["Set<string>", [new Set(["a"])], [new Set([1]), ["a"]]],
  [
    "ReadonlyMap<string, Shape>",
    [new Map([["a", { kind: "circle", r: 1 }]])],
    [new Map([["a", {}]])],
  ],
  ["ReadonlySet<number>", [new Set([1])], [new Set(["a"])]],
  ["Graph", [{ edges: new Map([["a", { edges: new Map() }]]) }], [{ edges: new Map([["a", {}]]) }]],

  ["{ cb: Function }", [{ cb: () => 1 }, { cb: Point }], [{ cb: {} }, {}]],
];

const cases = {
  types: `${DECLARATIONS}\n${TYPES.map(
    ([type], i) =>
      `type T${i} = ${type};
       export const t${i} = { is: is<T${i}>(), validate: validate<T${i}>(), assert: assert<T${i}>() };`
  ).join("\n")}
  export const missingKey = validate<{ a: number | undefined }>();`,
  uncheckable: `
    import type { Generated } from "./not-generated-yet";
    export const unresolved = is<Generated>();
    export const nested = is<{ user: Generated; n: number }>();
    export const undeclared = is<NotDeclared>();
    export function typeParameter<T>() { return is<T>(); }
    export function partial<T>() { return is<Partial<T>>(); }
    export function inlineMapped<T>() { return is<{ [K in keyof T]: string }>(); }
    export function record<K extends string>() { return is<Record<K, number>>(); }
    export function branded<T>() { return is<T & string>(); }
    export function partialAndMore<T>() { return is<Partial<T> & { a: string }>(); }
    export function functionAndMore<T>() { return is<(() => void) & Partial<T>>(); }
    export function keyPattern<K extends string>() { return is<{ [P in \`x-\${K}\`]: number }>(); }
    export function mappedKey<K extends string>() { return is<Record<Uppercase<K>, number>>(); }
    interface Extended extends Generated { n: number }
    interface Further extends Extended { m?: number }
    export const extendsUnresolved = is<Further>();
    type Both = Extended & { m: number };
    interface Behind extends Both { o: number }
    export const extendsBehind = is<Behind>();
    export const mappedPattern = is<Record<Uppercase<string>, number>>();
    export const pattern = is<{ [k: \`\${string}-\${string}\`]: number }>();
  `,
  taggedUnion: `
    type Event = { kind: "paid"; amount: { cents: number } } | { kind: "sent" | "read"; to: string };
    export const event = validate<{ event: Event }>();
    export const nullable = validate<{ event: Event | null; last?: Event }>();
    export const flag = validate<{ ok: true; value: number } | { ok: false; error: string }>();
    export const overlap = validate<{ k: "a" | "b"; n: number } | { k: "b"; s: string }>();
    export const optionalTag = validate<{ k?: "a"; n: number } | { k: "b"; s: string }>();
    export const mixed = validate<{ k: "a"; n: number } | string>();
    const enum Num { One = 1 }
    enum Zero { Z = 0 }
    enum MinusZero { Z = -0 }
    export const zeros = validate<{ k: Zero.Z; n: number } | { k: MinusZero.Z; s: string }>();
    export const sameValue = validate<{ k: Num.One; n: number } | { k: 1; s: string }>();
  `,
  syntaxTree: `
    type Node = ${Array.from({ length: 30 }, (_, i) => `{ k: "t${i}"; l: Node; r: Node; a${i}: Node[] }`).join(" | ")} | { k: "leaf" };
    export const v = validate<Node>();
  `,
  endless: `
    interface Grow<T> { a?: Grow<T[]>; b?: Grow<[T]> }
    export const g = is<Grow<string>>();
    export const v = validate<Grow<string>>();
  `,
  mappedOverKnownKeys: `
    interface U { a: number; b: string }
    export function f<T>() { return is<{ [K in keyof U]?: U[K] }>(); }
    export const any = is<{ a: any }>();
  `,
  tooManyArguments: `export const r = is<number>(1, 2);`,
  validated: `
    interface U { name: string; age: number }
    export const v = validate<U>();
  `,
  paths: `
    interface Addr { city: string; "zip-code"?: string }
    interface User {
      name: string;
      age: number;
      tags: string[];
      pair: [string, number?];
      rest: [number, ...string[]];
      addr?: Addr;
      extra: Record<string, number>;
    }
    export const isUser = is<User>();
    export const checkUser = validate<User>();
    export const assertUser = assert<User>();
  `,
  recursivePaths: `
    interface Tree { value: number; children: Tree[] }
    export const v = validate<Tree>();
  `,
  immediate: `
    interface U { a: number }
    export const yes = is<U>({ a: 1 });
    export const no = is<U>({ a: "x" });
    export const asserted = assert<U>({ a: 2 });
    export const valid = validate<U>({ a: 4 });
    export const invalid = validate<U>({ a: "y" });
    export function narrow(x: unknown): number { return is<U>(x) ? x.a : -1; }
    export function bad(): U { return assert<U>({ a: "z" }); }
    let calls = 0;
    function next(): unknown { calls++; return { a: calls }; }
    export const once = is<U>(next());
    export const count = () => calls;
  `,
  viaAssert: `interface U { a: number; b?: string[] }\nexport const f = assert<U>();`,
  viaAlias: `interface U { a: number; b?: string[] }\nexport const f = assertType<U>();`,
  // In a function, because the CommonJS prologue of the module itself needs `Object`.
  shadowedGlobals: `
    interface T { at: Date; tags: string[]; extra: { [k: string]: number }; m: Map<string, number> }
    export function make() {
      class Date { own = 1 }
      class Array { own = 1 }
      class Error { own = 1 }
      class Map { own = 1 }
      interface Record { own: 1 }
      const Object = 1, JSON = 2;
      const own: Record = { own: 1 };
      return {
        own: [Date, Array, Error, Map, Object, JSON, own],
        isT: is<T>(),
        checkT: validate<T>(),
        assertT: assert<T>(),
      };
    }
  `,
  repeated: `
    ${Array.from({ length: 10 }, (_, i) => `interface T${i} { a: T${i + 1}; b: T${i + 1} }`).join("\n")}
    interface T10 { x: number }
    export const g = is<T0>();
    export const v = validate<T0>();
  `,
};
const expand = program(cases);

function build(name: keyof typeof cases): Record<string, any> {
  const e = expand(name);
  expect(e.errors).toEqual([]);
  return run(e.code);
}

describe("what each type accepts", () => {
  let built: Record<string, any> | undefined;
  it.each(TYPES.map(([type, accepts, rejects], i) => ({ type, accepts, rejects, i })))(
    "$type",
    ({ accepts, rejects, i }) => {
      built ??= build("types");
      const t = built[`t${i}`];
      const verdicts = (value: unknown) => ({
        is: t.is(value),
        validate: isValid(t.validate(value)),
        assert: (() => {
          try {
            return t.assert(value) === value;
          } catch (e) {
            if (!/Validation failed/.test(String(e))) throw e;
            return false;
          }
        })(),
      });
      for (const v of accepts)
        expect(verdicts(v), inspect(v)).toEqual({
          is: true,
          validate: true,
          assert: true,
        });
      for (const v of rejects)
        expect(verdicts(v), inspect(v)).toEqual({
          is: false,
          validate: false,
          assert: false,
        });
    }
  );

  it("without strictNullChecks, a written `null` or `undefined` still counts", () => {
    const loose = program(
      {
        nulls: `
          export const g = is<{ x: string | null }>();
          export const t = is<number | null>();
          interface U { a: number | undefined; b: void | null }
          export const u = is<U>();
          export const v = validate<U>();
        `,
      },
      { strict: false }
    )("nulls");
    expect(loose.errors).toEqual([]);
    const m = run(loose.code);
    expect(m.g({ x: null })).toBe(true);
    expect(m.g({ x: 1 })).toBe(false);
    expect(m.t(null)).toBe(true);
    expect(m.t("1")).toBe(false);
    for (const [value, ok] of [
      [{ a: undefined, b: null }, true],
      [{ a: 1, b: undefined }, true],
      [{ b: null }, false],
      [{ a: 1 }, false],
      [{ a: "x", b: null }, false],
    ] as const) {
      expect([value, m.u(value), isValid(m.v(value))]).toEqual([value, ok, ok]);
    }
  });
});

describe("exactOptionalPropertyTypes", () => {
  it("an optional key may be absent, but not undefined unless the type says so", () => {
    const e = program(
      {
        exact: `
          interface T { a?: number; b?: string | undefined; c?: { d: number }; t?: [string, number?]; n?: [string, never?] }
          interface Source { a?: number; b: string }
          type Copied = { [K in "a" | "b"]: Source[K] };
          export const copied = is<Copied>();
          export const both = is<{ a?: number } & { a: number | undefined }>();
          export const checkCopied = validate<Copied>();
          export const g = is<T>();
          export const v = validate<T>();
        `,
      },
      { exactOptionalPropertyTypes: true }
    )("exact");
    expect(e.errors).toEqual([]);
    const m = run(e.code);
    for (const ok of [
      {},
      { a: 1 },
      { b: undefined },
      { c: { d: 1 } },
      { t: ["a"] },
      { n: ["a"] },
    ]) {
      expect(m.g(ok)).toBe(true);
      expect(m.v(ok)).toEqual({ value: ok });
    }
    for (const bad of [
      { a: undefined },
      { a: "x" },
      { c: undefined },
      { t: ["a", undefined] },
      { n: ["a", undefined] },
    ]) {
      expect(m.g(bad)).toBe(false);
      expect(isInvalid(m.v(bad))).toBe(true);
    }
    // Copying the property type makes `undefined` a value of a required key.
    expect(m.copied({ a: undefined, b: "x" })).toBe(true);
    expect(isValid(m.checkCopied({ a: undefined, b: "x" }))).toBe(true);
    expect(m.copied({ b: "x" })).toBe(false);
    expect([m.both({ a: 1 }), m.both({ a: undefined }), m.both({})]).toEqual([true, false, false]);
    expect(m.v({ c: { d: "x" } }).error.head.path).toEqual(["c", "d"]);
  });
});

describe("compile-time diagnostics", () => {
  it("a type that can't be checked is an error, and its check rejects every value it can't vouch for", () => {
    const e = expand("uncheckable");
    const m = run(e.code);
    const values = [
      5,
      "a",
      null,
      {},
      { a: "x" },
      { "a-b": 1 },
      { user: 1, n: 1 },
      { n: 1 },
      { n: 1, m: 1, o: 1 },
    ];
    const guards = Object.entries(m).map(([name, g]) => [
      name,
      /^(unresolved|nested|undeclared|extendsUnresolved|extendsBehind|mappedPattern|pattern)$/.test(
        name
      )
        ? g
        : g(),
    ]);
    for (const [name, guard] of guards) {
      const accepted = values.filter(guard);
      // An object without keys has nothing for an unsupported pattern to cover.
      expect([name, accepted]).toEqual([
        name,
        /pattern/i.test(name) && name !== "keyPattern" ? [{}] : [],
      ]);
    }
    expect(e.errors.filter((m) => m.includes("could not be resolved"))).toHaveLength(5);
    expect(e.errors.filter((m) => m.includes("type parameter"))).toHaveLength(9);
    expect(e.errors.filter((m) => m.includes("cannot check the keys matching"))).toEqual([
      expect.stringContaining("Uppercase<string>"),
      expect.stringContaining("`${string}-${string}`"),
    ]);
    expect(e.errors).toHaveLength(16);
  });

  it("a mapped type over known keys, and a written `any`, are fine", () => {
    const m = build("mappedOverKnownKeys");
    expect(m.f()({ a: 1 })).toBe(true);
    expect(m.f()({ a: "x" })).toBe(false);
    expect(m.any({ a: Symbol() })).toBe(true);
  });

  it("a type that expands without end is one error per macro", () => {
    const e = expand("endless");
    expect(e.errors).toEqual([
      expect.stringContaining("nested too deeply"),
      expect.stringContaining("nested too deeply"),
    ]);
    expect(run(e.code).g({})).toBe(false);
  });

  it("more than one argument is an error, not silently ignored", () => {
    expect(expand("tooManyArguments").errors.join("\n")).toMatch(
      /is<T>\(\) takes no arguments or one value/
    );
  });
});

describe("validate<T>() errors", () => {
  it("Valid is { value }, Invalid is { error: NonEmptyList } with every error", () => {
    const m = build("validated");
    const ok = m.v({ name: "a", age: 1 });
    expect(isValid(ok)).toBe(true);
    expect(ok).toEqual({ value: { name: "a", age: 1 } });
    const bad = m.v({ name: 1, age: "x" });
    expect(isInvalid(bad)).toBe(true);
    expect(bad).toEqual({
      error: {
        head: { path: ["name"], message: "expected string" },
        tail: { head: { path: ["age"], message: "expected number" }, tail: null },
      },
    });
  });

  it("a path points into arrays, optional objects and index signatures", () => {
    const m = build("paths");
    const good = {
      name: "a",
      age: 1,
      tags: ["x"],
      pair: ["p"],
      rest: [1, "a", "b"],
      addr: { city: "c", "zip-code": "z" },
      extra: { a: 1 },
    };
    const firstPath = (v: unknown) => m.checkUser(v).error.head.path;
    expect(m.checkUser(good)).toEqual({ value: good });
    expect(firstPath({ ...good, tags: [1] })).toEqual(["tags", 0]);
    expect(firstPath({ ...good, addr: { city: "c", "zip-code": 1 } })).toEqual([
      "addr",
      "zip-code",
    ]);
    expect(firstPath({ ...good, extra: { "a b": "x" } })).toEqual(["extra", "a b"]);
    expect(() => m.assertUser({ ...good, rest: ["no"] })).toThrow(/Validation failed/);
  });

  it("a path points inside a recursive type", () => {
    const m = build("recursivePaths");
    const leaf = { value: "x", children: [] };
    const bad = m.v({ value: 1, children: [{ value: 2, children: [leaf, leaf] }] });
    expect(bad).toEqual({
      error: {
        head: { path: ["children", 0, "children", 0, "value"], message: "expected number" },
        tail: {
          head: { path: ["children", 0, "children", 1, "value"], message: "expected number" },
          tail: null,
        },
      },
    });
  });
});

describe("assert<T>() errors", () => {
  it("throws a ValidationFailedError carrying every problem", () => {
    const m = build("paths");
    let error: unknown;
    try {
      m.assertUser({ tags: [], pair: ["p"], rest: [1], extra: {}, addr: { city: 5 } });
    } catch (e) {
      error = e;
    }
    expect(error).toBeInstanceOf(runtime.ValidationFailedError);
    expect(error).toMatchObject({
      name: "ValidationFailedError",
      message:
        "Validation failed: $.name: expected string; $.age: expected number; " +
        "$.addr.city: expected string",
      errors: [
        { path: ["name"], message: "expected string" },
        { path: ["age"], message: "expected number" },
        { path: ["addr", "city"], message: "expected string" },
      ],
    });
  });

  it("a missing key that may hold undefined is named as missing", () => {
    const v = build("types").missingKey;
    expect(v({}).error).toEqual({
      head: { path: ["a"], message: "missing required key" },
      tail: null,
    });
  });
});

describe("errors in a union", () => {
  const m = build("taggedUnion");
  const first = (v: any) => v.error && [v.error.head.path, v.error.head.message, v.error.tail];

  it("come from the member the tag selects", () => {
    expect(first(m.event({ event: { kind: "paid", amount: { cents: "1" } } }))).toEqual([
      ["event", "amount", "cents"],
      "expected number",
      null,
    ]);
    expect(first(m.event({ event: { kind: "read" } }))?.[0]).toEqual(["event", "to"]);
    expect(isInvalid(m.event({ event: { kind: "sent", to: "a" } }))).toBe(false);
    expect(first(m.flag({ ok: false, error: 1 }))?.[0]).toEqual(["error"]);
  });

  it("also when the union allows null or the key is optional", () => {
    expect(isInvalid(m.nullable({ event: null }))).toBe(false);
    expect(first(m.nullable({ event: { kind: "sent" } }))?.[0]).toEqual(["event", "to"]);
    expect(first(m.nullable({ event: null, last: { kind: "sent" } }))?.[0]).toEqual(["last", "to"]);
  });

  it("name the whole union when no tag selects one member", () => {
    for (const event of [{ kind: "other" }, {}, null, 5, []]) {
      expect(first(m.event({ event }))).toEqual([["event"], "expected Event", null]);
    }
    expect(first(m.optionalTag({ n: "a" }))?.[0]).toEqual([]);
    expect(first(m.mixed({ k: "a" }))?.[0]).toEqual([]);
    expect(isInvalid(m.mixed("a"))).toBe(false);
    // Both members can have the tag, so either may match.
    for (const v of [
      { k: "b", n: 1 },
      { k: "b", s: "a" },
    ])
      expect(isInvalid(m.overlap(v))).toBe(false);
    expect(isInvalid(m.zeros({ k: 0, s: "a" }))).toBe(false);
    expect(isInvalid(m.sameValue({ k: 1, s: "a" }))).toBe(false);
  });
});

it("a recursive tagged union is checked by one function", () => {
  const { code } = expand("syntaxTree");
  // Repeating the union at each of its 91 uses gives several hundred thousand characters.
  expect(code.length).toBeLessThan(60_000);
  const { v } = run(code);
  const leaf = { k: "leaf" };
  expect(isInvalid(v({ k: "t1", l: leaf, r: leaf, a1: [leaf] }))).toBe(false);
  expect(
    v({ k: "t1", l: leaf, r: { k: "t2", l: leaf, r: 1, a2: [] }, a1: [] }).error.head.path
  ).toEqual(["r", "r"]);
});

describe("immediate form: a value argument checks it on the spot", () => {
  it("returns a boolean / the value / a Validated, evaluating the argument once", () => {
    const m = build("immediate");
    expect(m.yes).toBe(true);
    expect(m.no).toBe(false);
    expect(m.asserted).toEqual({ a: 2 });
    expect(m.valid).toEqual({ value: { a: 4 } });
    expect(m.invalid.error.head).toEqual({ path: ["a"], message: "expected number" });
    expect(m.narrow({ a: 5 })).toBe(5);
    expect(m.narrow({})).toBe(-1);
    expect(() => m.bad()).toThrow(/Validation failed/);
    expect(m.once).toBe(true);
    expect(m.count()).toBe(1);
  });
});

describe("assertType<T>() is an alias of assert<T>()", () => {
  it("expands to the same code and behaves the same", () => {
    // The harness imports all four names; only the unused-import line differs.
    const body = (code: string) => code.split("\n").filter((l) => !l.startsWith("import "));
    expect(body(expand("viaAlias").code)).toEqual(body(expand("viaAssert").code));
    const m = build("viaAlias");
    expect(m.f({ a: 1 })).toEqual({ a: 1 });
    expect(() => m.f({ a: 1, b: [2] })).toThrow(/Validation failed/);
  });
});

describe("generated code", () => {
  it("type-checks", () => {
    const names = [
      "types",
      "paths",
      "recursivePaths",
      "immediate",
      "shadowedGlobals",
      "repeated",
      "taggedUnion",
      "syntaxTree",
    ] as const;
    expect(typecheckOutput(Object.fromEntries(names.map((n) => [n, expand(n).code])))).toEqual([]);
  });

  it("uses the real globals in a file that has its own Date, Array, Error, ...", () => {
    const m = build("shadowedGlobals").make();
    const good = { at: new Date(), tags: ["a"], extra: { a: 1 }, m: new Map([["a", 1]]) };
    expect(m.isT(good)).toBe(true);
    expect(m.isT({ ...good, at: { own: 1 } })).toBe(false);
    expect(m.checkT({ ...good, extra: { a: "x" } }).error.head.path).toEqual(["extra", "a"]);
    expect(() => m.assertT({ ...good, tags: [1] })).toThrow(/Validation failed/);
  });

  it("emits a repeated type once, so size doesn't double at each level", () => {
    const { code } = expand("repeated");
    expect(code.length).toBeLessThan(20_000);
    // The path is made only for an error, so that a deep value costs no more than its size.
    expect(code).toMatch(/\(\) => \[\.\.\.path_\d+\(\), "b"\]/);
    const m = build("repeated");
    let value: unknown = { x: 1 };
    let wrong: unknown = { x: "1" };
    for (let i = 0; i < 10; i++) {
      wrong = { a: value, b: wrong };
      value = { a: value, b: value };
    }
    expect(m.g(value)).toBe(true);
    expect(m.g(wrong)).toBe(false);
    expect(m.v(value)).toEqual({ value });
    expect(m.v(wrong).error.head.path).toEqual([...Array(10).fill("b"), "x"]);
  });
});
