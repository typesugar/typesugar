/**
 * The rules for every erasure (PEP-060 item 3 W2). A constructor call or a
 * constant is erased only when that is known to give the same value; left as
 * written it is always right. `value` is erased unless the representation has
 * one of its own; left as written it gives `undefined`. Each case runs the
 * emitted JavaScript, from TypeScript's own emit and from the printed text a
 * bundler gets, and compares the values.
 */

import { describe, it, expect, beforeAll, afterAll } from "vitest";
import * as fs from "fs";
import * as os from "os";
import * as path from "path";
import * as ts from "typescript";
import typesugar from "../src/index.js";
import { TransformationPipeline } from "../src/pipeline.js";

const repoRoot = path.resolve(__dirname, "..", "..", "..");
let dir: string;
const at = (name: string) => path.join(dir, name);

/** A published library: a `.d.ts`, and the JavaScript it is for. */
const LENGTHS = {
  "package.json": `{ "name": "lengths", "type": "commonjs", "types": "index.d.ts", "main": "index.js" }`,
  "index.d.ts": `/** @opaque number */
export interface Km { readonly value: number; plus(o: Km): Km }
export declare function Km(n: number): Km;
export declare function plus(a: Km, b: Km): Km;
export declare const Marathon: Km;
export declare function OrZero(n: number | null): Km;
/** @opaque { a: number } */
export interface Rec { readonly value: { a: number } }
export declare function Loose(h: { a: any }): Rec;
export declare function Wide(h: { a: number; extra: string }): Rec;
/** @opaque T[] */
export interface Lst<T> { readonly value: T[] }
export declare function Numbers(xs: any[]): Lst<number>;
/** @opaque string */
export interface Email { readonly value: string }
export declare function Email(s: string): Email;
/** @opaque unknown */
export interface Blob2 { readonly value: unknown }
export declare function Blob2(text: string): Blob2;
/** @opaque { value: number; currency: string } */
export interface Money { readonly value: number; readonly currency: string }
export declare function Money(m: { value: number; currency: string }): Money;
/** @opaque A | null */
export interface Opt<A> { readonly value: A | null }
/** @opaque-identity */
export declare function Some<A>(a: A): Opt<A>;
export declare const None: Opt<never>;
/** @opaque A | undefined */
export interface May<A> { readonly value: A | undefined }
export declare const Absent: May<never>;
export declare const Zero: May<0>;
`,
  "index.js": `exports.Km = (n) => { exports.calls.push("Km"); return n; };
exports.calls = [];
exports.plus = (a, b) => a + b;
exports.Marathon = 42.195;
exports.OrZero = (n) => n ?? 0;
exports.Loose = (h) => ({ a: Number(h.a) });
exports.Wide = (h) => ({ a: h.a });
exports.Numbers = (xs) => xs.map(Number);
exports.Email = (s) => { if (!s.includes("@")) throw new Error("not an email"); return s.trim(); };
exports.Blob2 = (text) => JSON.parse(text);
exports.Money = (m) => { exports.calls.push("Money"); return m; };
exports.Some = () => { throw new Error("Some was called"); };
exports.None = "None was read";
exports.Absent = "Absent was read";
exports.Zero = 0;
`,
};

/**
 * Constructors that take any type and are not marked. Nothing in a signature
 * says that they test, copy or record their argument.
 */
const GENERIC = {
  "package.json": `{ "name": "generic", "type": "commonjs", "types": "index.d.ts", "main": "index.js" }`,
  "index.d.ts": `/** @opaque A | null */
export interface Opt<A> { readonly value: A | null }
export declare function Of<A>(a: A): Opt<A>;
export declare function Just<A>(a: A): Opt<A>;
export declare function NoNaN<A>(a: A): Opt<A>;
/** @opaque A | null | { readonly depth: number } */
export interface Deep<A> { isSome(): boolean }
export declare function Full<A>(a: A): Deep<A>;
export declare function isSome<A>(d: Deep<A>): boolean;
/** @opaque A */
export interface Held<A> { readonly value: A }
export declare function Frozen<A>(a: A): Held<A>;
export declare function Copy<A>(a: A): Held<A>;
export declare function Seen<A>(a: A): Held<A>;
export declare const seen: unknown[];
/** @opaque-identity */
export declare function Half(a: string): Held<string>;
export declare function Half<A>(a: A): Held<A>;
/** @opaque-identity */
export declare function Id<A>(a: A): Held<A>;
`,
  "index.js": `exports.Of = (a) => a ?? null;
exports.Just = (a) => { if (a == null) throw new TypeError("nothing"); return a; };
exports.NoNaN = (a) => (Number.isNaN(a) ? null : a);
exports.Full = (a) => (a === null ? { depth: 1 } : a);
exports.isSome = (d) => d !== null;
exports.Frozen = (a) => Object.freeze(a);
exports.Copy = (a) => JSON.parse(JSON.stringify(a));
exports.seen = [];
exports.Seen = (a) => { exports.seen.push(a); return a; };
exports.Half = (a) => (typeof a === "number" ? a * 2 : a);
exports.Id = () => { throw new Error("Id was called"); };
`,
};
const LIBRARIES: Record<string, Record<string, string>> = { lengths: LENGTHS, generic: GENERIC };

const TYPES = `import "typesugar";
/** @opaque A */
export interface Box<A> { value: A }
export function Box<A>(a: A): Box<A> { return a as unknown as Box<A>; }
/** @opaque A | undefined */
export interface Lazy<A> { value?: A }
export function Lazy<A>(a: A | undefined): Lazy<A> { return a as unknown as Lazy<A>; }
/** @opaque number */
export interface Num { readonly value: number; plus(o: Num): Num }
export function Num(n: number): Num { return n as unknown as Num; }
export function plus(a: Num, b: Num): Num { return Num((a as unknown as number) + (b as unknown as number)); }
export const Five: Num = Num(5);
export const Sum: Num = Num(2 + 3);
export const Four = 4 as unknown as Num;
export function Rounded(n: number): Num { n = Math.round(n); return n as unknown as Num; }
export function Pct(n: number): Num { if (n > 100) throw new RangeError("over 100"); return n as unknown as Num; }
export function Clamp(n: number): Num { if (n < 0) n = 0; return n as unknown as Num; }
export function Or5(n: number | undefined = 5): Num { return n as unknown as Num; }
/** @opaque string */
export interface Email { readonly value: string }
export function Email(s: string): Email {
  s = s.trim().toLowerCase();
  if (!s.includes("@")) throw new Error("not an email");
  return s as unknown as Email;
}
/** @opaque string[] */
export interface Tags { readonly value: string[] }
export function Tags(xs: string[]): Tags { xs.sort(); return xs as unknown as Tags; }
/** @opaque { value: number; currency: string } */
export interface Money { readonly value: number; readonly currency: string }
export function Money(m: { value: number; currency: string }): Money { return m as unknown as Money; }
export interface HasValue<T> { value: T }
/** @opaque number */
export interface Inherited extends HasValue<number> {}
export function Inherited(n?: number): Inherited { return n as unknown as Inherited; }
`;

const ODD = `import "typesugar";
export interface User { id: string }
export interface Response<T> { data: T }
/** @opaque Response<User> */
export interface Page { readonly value: Response<User> }
export function Page(r: Response<User>): Page { return r as unknown as Page; }
export type Rest = { y: number };
/** @opaque Omit<{ x: number; y: number }, "x"> */
export interface Bare { readonly value: Rest }
export function Bare(r: { x: number; y: number }): Bare { return r as unknown as Bare; }
/** @opaque string */
export interface Wrong { readonly value: number }
export function Wrong(s: string): Wrong { return s as unknown as Wrong; }
/** @opaque { value: string } */
export interface Other { readonly value: number }
export function Other(o: { value: string }): Other { return o as unknown as Other; }
`;

const VALUES = path.join(__dirname, "fixtures", "opaque-values");

beforeAll(() => {
  dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "typesugar-proofs-")));
  for (const [library, files] of Object.entries(LIBRARIES)) {
    fs.mkdirSync(at(`node_modules/${library}`), { recursive: true });
    for (const [name, text] of Object.entries(files)) {
      fs.writeFileSync(at(`node_modules/${library}/${name}`), text);
    }
  }
  fs.cpSync(VALUES, at("values"), { recursive: true });
  for (const name of ["typesugar", "@typesugar", "@types"]) {
    fs.symlinkSync(path.join(repoRoot, "node_modules", name), at(`node_modules/${name}`), "dir");
  }
  fs.writeFileSync(at("types.ts"), TYPES);
  fs.writeFileSync(at("odd.ts"), ODD);
});
afterAll(() => fs.rmSync(dir, { recursive: true, force: true }));

interface Built {
  /** `r` of the JavaScript, for each of the two routes to it. */
  readonly results: { emitted: unknown; printed: unknown };
  /** The printed expansion of the case. */
  readonly code: string;
  readonly js: string;
}

/** What a module gives, or what it throws. */
function load(out: Record<string, string>, main: string): unknown {
  const modules: Record<string, Record<string, unknown>> = {};
  const require = (id: string): unknown => {
    if (LIBRARIES[id]) {
      if (!modules[id]) {
        new Function("exports", LIBRARIES[id]["index.js"])((modules[id] = {}));
      }
      return modules[id];
    }
    if (!id.startsWith("./")) return {};
    const name = path.basename(id);
    if (!modules[name])
      new Function("exports", "require", out[name])((modules[name] = {}), require);
    return modules[name];
  };
  try {
    return (require(`./${main}`) as { r?: unknown }).r;
  } catch (e) {
    return `${(e as Error).name}: ${(e as Error).message}`;
  }
}

function build(body: string, options: ts.CompilerOptions = {}): Built {
  fs.writeFileSync(
    at("main.ts"),
    `import { Box, Lazy, Num, Five, Sum, Four, Rounded, Pct, Clamp, Or5, Email, Tags, Money, Inherited } from "./types.js";\n${body}\n`
  );
  return buildFiles(["main.ts", "types.ts", "odd.ts"], options);
}

/** Builds `names`, of which the first is the one to run. */
function buildFiles(names: string[], options: ts.CompilerOptions = {}): Built {
  const compilerOptions: ts.CompilerOptions = {
    strict: true,
    skipLibCheck: true,
    target: ts.ScriptTarget.ES2022,
    lib: ["lib.es2022.d.ts"],
    // TypeScript's CommonJS emit doesn't bind an import a macro adds.
    module: ts.ModuleKind.ESNext,
    moduleResolution: ts.ModuleResolutionKind.Bundler,
    types: [],
    ...options,
  };
  const files = names.map(at);
  const main = path.basename(names[0]).replace(/ts$/, "js");
  const program = ts.createProgram(files, compilerOptions);
  const emitted: Record<string, string> = {};
  const { target } = compilerOptions;
  const toCommonJs = (text: string) =>
    ts.transpileModule(text, {
      reportDiagnostics: true,
      compilerOptions: { target, module: ts.ModuleKind.CommonJS },
    });
  const write = (f: string, text: string) =>
    (emitted[path.basename(f)] = toCommonJs(text).outputText);
  program.emit(undefined, write, undefined, false, { before: [typesugar(program)] });
  const pipeline = new TransformationPipeline(compilerOptions, files, {});
  const printed: Record<string, string> = {};
  let code = "";
  for (const file of files) {
    const text = pipeline.transform(file).code;
    if (file === files[0]) code = text;
    const js = toCommonJs(text);
    expect(js.diagnostics, text).toEqual([]);
    printed[path.basename(file).replace(/ts$/, "js")] = js.outputText;
  }
  return {
    results: { emitted: load(emitted, main), printed: load(printed, main) },
    code,
    js: emitted[main],
  };
}

type Case = [name: string, body: string, value: unknown, options?: ts.CompilerOptions];

function itGives(cases: Case[]): void {
  it.each(cases)("%s", (_name, body, value, options) => {
    const { results, code, js } = build(body, options);
    expect(results, `${code}\n// emitted\n${js}`).toEqual({ emitted: value, printed: value });
  });
}

describe("a constant", () => {
  itGives([
    [
      "whose initializer is a call",
      `export const r = [Five, Sum, Five.plus(Sum).value, Five.value];`,
      [5, 5, 10, 5],
    ],
    ["whose initializer is a literal", `export const r = [Four, Four.value];`, [4, 4]],
    [
      "of a library, whose type allows any number",
      `import { Marathon, Km } from "lengths";
const z: Km = Marathon;
export const r = [Marathon.value, Marathon.plus(Km(1)).value, z.value];`,
      [42.195, 43.195, 42.195],
    ],
    [
      "of a library, whose type allows one value",
      `import { None, Absent, Zero } from "lengths";
export const r = [None, Absent, Zero];`,
      [null, undefined, 0],
    ],
  ]);

  it("is replaced only by a literal", () => {
    const { code } = build(`export const r = [Five.value, Four.value];`);
    expect(code).toContain("[Five, 4]");
  });
});

describe("a constructor", () => {
  itGives([
    [
      "that changes its parameter first",
      `export const r = [Rounded(1.6).value, Clamp(-4).value, Email(" A@B.c ").value, Tags(["b", "a"]).value];`,
      [2, 0, "a@b.c", ["a", "b"]],
    ],
    ["that validates", `export const r = Pct(200).value;`, "RangeError: over 100"],
    ["that validates, given nothing to refuse", `export const r = Pct(20).value;`, 20],
    [
      "with a default",
      `const n = undefined as number | undefined;\nexport const r = Or5(n).value;`,
      5,
    ],
    [
      "of a library, whose signature shows a conversion",
      `import { Loose, Wide, Numbers, Blob2 } from "lengths";
export const r = [Loose({ a: "4" }).value, Wide({ a: 1, extra: "x" }).value, Numbers(["1", "2"]).value, Blob2("[3]").value];`,
      [{ a: 4 }, { a: 1 }, [1, 2], [3]],
    ],
    [
      "of a library, that refuses its argument",
      `import { Email as Address } from "lengths";\nexport const r = Address("nobody").value;`,
      "Error: not an email",
    ],
    [
      "of a library, that changes its argument",
      `import { Email as Address } from "lengths";\nexport const r = Address(" a@b.c ").value;`,
      "a@b.c",
    ],
    [
      "of a library, that takes null, without strictNullChecks",
      `import { OrZero } from "lengths";\nexport const r = OrZero(null).value;`,
      0,
      { strict: false },
    ],
  ]);

  itGives([
    [
      "of a library, that takes any type and isn't marked",
      `import { Of, Just, NoNaN, Full, Frozen, Copy, Seen, seen, Half } from "generic";
const none = new Map<string, number>().get("a");
const thrown = (f: () => unknown) => { try { return f(); } catch (e) { return (e as Error).message; } };
const o = { a: 1 };
const copy = Copy(o);
Frozen(o);
const p = { a: 1 };
const other = Copy(p);
p.a = 2;
Seen(1);
Seen("b");
export const r = [Of(none).value, thrown(() => Just(none)), NoNaN(Number("x")).value, Full(null).isSome(),
  Object.isFrozen(o), copy.value, other.value, seen, Half(4).value];`,
      [null, "nothing", null, true, true, { a: 1 }, { a: 1 }, [1, "b"], 8],
    ],
    [
      "whose parameter is optional",
      `export const r = [Inherited().value, Inherited(2).value];`,
      [undefined, 2],
    ],
  ]);

  it("that returns its argument is erased, a library's when it is marked", () => {
    const { code } = build(
      `import { Km, Some } from "lengths";
import { Id } from "generic";
export const r = [Num(1).value, Box("a").value, Some(3).value, Id(4).value, Km(2).value];`
    );
    expect(code).toContain(`[1, "a", 3, 4, Km(2)]`);
  });
});

describe("`value`", () => {
  it("is the value itself, however its type and the tag's are written", { timeout: 60_000 }, () => {
    const names = ["uses", "types", "geo", "geo2"].map((n) => `values/${n}.ts`);
    const { results } = buildFiles(names);
    const values = JSON.parse(fs.readFileSync(path.join(VALUES, "values.json"), "utf-8"));
    expect(results).toEqual({ emitted: values, printed: values });
  });

  itGives([
    [
      "that is a member of the representation",
      `import { Money as Cash } from "lengths";
const m = Money({ value: 5, currency: "AUD" });
const c = Cash({ value: 6, currency: "NZD" });
export const r = [m.value, m.currency, c.value, c.currency];`,
      [5, "AUD", 6, "NZD"],
    ],
    [
      "that is inherited",
      `let k = Inherited(3);\nk.value += 1;\nexport const r = [k, k.value + 1];`,
      [4, 5],
    ],
    [
      "of a value with a `value` of its own",
      `const b = Box({ value: 1 });\nexport const r = [b.value, b.value.value];`,
      [{ value: 1 }, 1],
    ],
  ]);
});

describe("a `value` that is reported where it is declared", () => {
  itGives([
    [
      "is the value itself where the representation has none",
      `import { Page, Bare, Wrong, Other } from "./odd.js";
export const r = [Page({ data: { id: "a" } }).value.data.id, Bare({ y: 2, x: 1 }).value.y, Wrong("s").value, Other({ value: "own" }).value];`,
      ["a", 2, "s", "own"],
    ],
  ]);
});

describe("delete", () => {
  // It would delete the property that holds the value, or a variable.
  itGives([
    [
      "of the accessor leaves the holder alone",
      `const o: { b?: Lazy<number> } = { b: Lazy(1) };
const b = Lazy({ k: 1 });
delete b.value;
delete o.b!.value;
export const r = [o, b];`,
      [{ b: 1 }, { k: 1 }],
    ],
    ...[ts.ScriptTarget.ES2015, ts.ScriptTarget.ES2019, ts.ScriptTarget.ES2022].map(
      (target): Case => [
        `through an optional accessor, target ${ts.ScriptTarget[target]}`,
        `type R = { x?: number; y: number };
const o: { b?: Box<R> } = { b: Box<R>({ x: 1, y: 2 }) };
const b = o.b as Box<Record<string, number>> | undefined;
const k = "z" as string;
const s = { cur: Box<Record<string, number>>({ z: 1 }) } as { cur?: Box<Record<string, number>> };
delete o.b?.value.x;
delete s.cur?.value[k];
export const r = [o, s, delete b?.value["y"], o];`,
        [{ b: {} }, { cur: {} }, true, { b: {} }],
        { target },
      ]
    ),
  ]);
});

describe("a function in a value", () => {
  const holder = `const w = { n: 8, b: Box(function (this: any) { return this === undefined ? "none" : "n" in this ? "holder" : "other"; }) };
const some = { w } as { w?: typeof w };
const none = {} as { w?: typeof w };
`;
  for (const target of [ts.ScriptTarget.ES2015, ts.ScriptTarget.ES2022]) {
    itGives([
      [
        `isn't called with the holder as this, target ${ts.ScriptTarget[target]}`,
        `"use strict";
${holder}export const r = [w.b.value(), w["b"].value(), w.b.value\`\`, (w.b.value)(), w.b?.value(), w.b.value?.(),
  some.w?.b.value(), none.w?.b.value(), some.w?.b.value().length, none.w?.b.value().length];`,
        ["none", "none", "none", "none", "none", "none", "none", undefined, 4, undefined],
        { target },
      ],
      [
        `keeps the this of a method, target ${ts.ScriptTarget[target]}`,
        `class Q { n = 5; m() { return this.n; } }
const q = { b: Box(new Q()) } as { b?: Box<Q> } | undefined;
export const r = [q?.b?.value.m(), (q?.b?.value.m)?.(), (q!.b!.value.m)()];`,
        [5, 5, 5],
        { target },
      ],
    ]);
  }
});

describe("a parameter's default", () => {
  itGives([
    [
      "in a @tailrec function, given undefined",
      `import { tailrec } from "typesugar";
/** @tailrec */
function down(n: number, from: number | undefined = Box(7).value): number {
  if (n === 0) return from;
  return down(n - 1, undefined);
}
export const r = [down(0), down(3), down(0, 1), down(3, 1)];`,
      [7, 7, 1, 7],
    ],
  ]);
});

describe("syntax that a value opens or names", () => {
  itGives([
    [
      "a class or a function as a statement",
      `Box(class { x = 1; });
Box(function () { return 1; });
Box(function () { return 1; }).value();
Box({ a: 1 });
Box({ a: 1 }).value.a;
export const r = 1;`,
      1,
    ],
    ...[ts.ScriptTarget.ES2015, ts.ScriptTarget.ES2022].map(
      (target): Case => [
        `a class member's name, target ${ts.ScriptTarget[target]}`,
        `class A { ["x"] = 1; [Box<1>(1).value] = 2; [Box("m" as const).value]() { return 3; } }
const a = new A();
export const r = [a.x, a[1], a.m()];`,
        [1, 2, 3],
        { target },
      ]
    ),
  ]);

  it("a class as the default export", () => {
    const { js, code } = build(`export default Box(class { static n = 3; }).value.n;`);
    const exports: { default?: unknown } = {};
    new Function("exports", js)(exports);
    expect(exports.default, `${code}\n${js}`).toBe(3);
  });
});

describe("a long expression", () => {
  it.each([
    ["reads", Array.from({ length: 4000 }, (_, i) => `Box(${i % 2}).value`).join(" + "), 2000],
    ["one read and constants", `Box("a").value${` + "b"`.repeat(4000)}`, `a${"b".repeat(4000)}`],
  ])("of 4,000 terms: %s", { timeout: 120_000 }, (_name, sum, value) => {
    fs.writeFileSync(
      at("long.ts"),
      `import { Box } from "./types.js";\nexport const r = ${sum};\n`
    );
    const pipeline = new TransformationPipeline(
      { strict: true, target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS, types: [] },
      [at("long.ts"), at("types.ts")],
      {}
    );
    const { code, checked, diagnostics } = pipeline.transform(at("long.ts"));
    expect(diagnostics).toEqual([]);
    expect(code).not.toContain("Box(");
    expect(checked?.code).toContain(".value + ");
    const { outputText } = ts.transpileModule(code, {
      compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
    });
    expect(load({ "long.js": outputText }, "long.js")).toBe(value);
  });
});
