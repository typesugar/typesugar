/**
 * `@extension` on a `const` object (PEP-070 D6): every function in it is an
 * extension method in the file that declares it, as for a namespace. Runs the
 * real `transformCode` pipeline and executes the output. `errorsLeft` is what
 * `typesugar check` and the editor would still report: TypeScript's errors
 * that no suppression rule hides, so an accepted call has none, and a call
 * that isn't rewritten has its TS2339.
 */

import { afterAll, describe, it, expect } from "vitest";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import * as ts from "typescript";
import { filterDiagnostics } from "@typesugar/core";
import { registerAllDiagnosticSuppressionRules } from "@typesugar/macros";
import { transformCode } from "../src/transform.js";

registerAllDiagnosticSuppressionRules();

const options: ts.CompilerOptions = {
  target: ts.ScriptTarget.ES2022,
  module: ts.ModuleKind.ESNext,
  moduleResolution: ts.ModuleResolutionKind.Bundler,
  strict: true,
  noUnusedLocals: true,
  noEmit: true,
  esModuleInterop: true,
  skipLibCheck: true,
  types: [],
};
const libs = new Map<string, ts.SourceFile | undefined>();

function transform(files: Record<string, string>, entry = "/main.ts") {
  const host = ts.createCompilerHost(options);
  const fromDisk = host.getSourceFile.bind(host);
  host.getSourceFile = (fn, lang) => {
    if (files[fn] !== undefined) return ts.createSourceFile(fn, files[fn], lang, true);
    if (!libs.has(fn)) libs.set(fn, fromDisk(fn, lang));
    return libs.get(fn);
  };
  host.fileExists = (fn) => fn in files || ts.sys.fileExists(fn);
  host.readFile = (fn) => files[fn] ?? ts.sys.readFile(fn);
  host.directoryExists = (dir) =>
    Object.keys(files).some((fn) => fn.startsWith(`${dir}/`)) || ts.sys.directoryExists(dir);
  const program = ts.createProgram(Object.keys(files), options, host);
  const sf = program.getSourceFile(entry)!;
  const errorsLeft = filterDiagnostics(
    program.getSemanticDiagnostics(sf),
    program.getTypeChecker(),
    (fn) => program.getSourceFile(fn),
    { program }
  ).map((d) => `TS${d.code} ${sf.text.slice(d.start!, d.start! + d.length!)}`);
  const { code, diagnostics } = transformCode(sf.text, { program, fileName: entry });
  return {
    code,
    errorsLeft,
    errors: diagnostics.filter((d) => d.severity === "error").map((d) => d.message),
  };
}

/** The `out` export of `source`, which must have no error of any kind. */
function run(source: string): unknown {
  const { code, errorsLeft, errors } = transform({ "/main.ts": source });
  expect({ errorsLeft, errors }).toEqual({ errorsLeft: [], errors: [] });
  const js = ts.transpileModule(code, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText;
  const exports: Record<string, unknown> = {};
  new Function("exports", "require", js)(exports, () => ({}));
  return exports.out;
}

describe("@extension on a const object", () => {
  it("arrow, method, function-reference, quoted and generic members", () => {
    expect(
      run(`const half = (n: number) => n / 2;
function shout(s: string) { return s + "!"; }
/** @extension */
const Ops = {
  double: (n: number) => n * 2,
  clamp(n: number, lo: number, hi: number) { return Math.min(hi, Math.max(lo, n)); },
  viaThis(n: number) { return this.double(n) + 1; },
  half,
  shouted: shout,
  "next": (n: number) => n + 1,
  each<T, U>(xs: readonly T[], f: (x: T) => U): U[] { return xs.map(f); },
};
export const out = [(5).double(), (50).clamp(0, 9), (5).viaThis(), (8).half(), "a".shouted(),
  (1).next(), [1, 2].each((x) => x * 10)];`)
    ).toEqual([10, 9, 11, 4, "a!", 2, [10, 20]]);
  });

  it.each([
    ["as const", `{ inc: (n: number) => n + 1 } as const`],
    ["satisfies", `{ inc: (n) => n + 1 } satisfies Record<string, (n: number) => number>`],
    ["parentheses", `({ inc: (n: number) => n + 1 })`],
    ["Object.freeze", `Object.freeze({ inc: (n: number) => n + 1 })`],
    ["a spread", `{ ...{ inc: (n: number) => n + 1 } }`],
    ["a computed name", `{ ["inc" as const]: (n: number) => n + 1 }`],
  ])("the object through %s", (_name, init) => {
    expect(run(`/** @extension */\nconst Ops = ${init};\nexport const out = (1).inc();`)).toBe(2);
  });

  it("a type annotation that names the members", () => {
    expect(
      run(`interface NumOps { inc(n: number): number }
/** @extension */
const Ops: NumOps = { inc: (n) => n + 1 };
export const out = (1).inc();`)
    ).toBe(2);
  });

  it("objects that share a method name serve the receivers each accepts", () => {
    expect(
      run(`/** @extension */
const Strings = { tag: (s: string) => "s" + s };
/** @extension */
const Numbers = { tag: (n: number) => "n" + n, pad: (n: number, by: number) => n + by };
/** @extension */
const Pads = { pad: (n: number) => -n };
export const out = ["a".tag(), (1).tag(), (1).pad(2), (1).pad()];`)
    ).toEqual(["sa", "n1", 3, -1]);
  });

  describe("two declarations that both serve a call", () => {
    const ambiguous = (type: string, ...names: string[]) =>
      `Ambiguous extension method 'tag' for type '${type}'. Several extensions declared in this ` +
      `file match:\n${names.map((n) => `  - ${n}`).join("\n")}\nCall the one you mean by name ` +
      `(${names[0]}(...)), or make only one of them an extension.`;
    const first = `const First = { tag: (n: number) => "first" + n };`;

    // Both count as used: no TS6133 on either, only the error.
    it.each([
      ["objects", `const Second = { tag: (n: number) => "second" + n };`, "Second.tag"],
      ["one of them generic", `const Any = { tag: <T,>(x: T) => x };`, "Any.tag"],
      ["a namespace", `namespace NS { export function tag(n: number) { return n; } }`, "NS.tag"],
      ["a function", `function tag(n: number) { return n; }`, "tag"],
    ])("%s: an error that names both", (_name, second, name) => {
      const source = `/** @extension */\n${first}\n/** @extension */\n${second}`;
      expect(transform({ "/main.ts": `${source}\nexport const out = (1).tag();` })).toMatchObject({
        errors: [ambiguous("number", "First.tag", name)],
        errorsLeft: [],
      });
    });

    it("once per call, naming each of three, and the first is used", () => {
      const { code, errors } = transform({
        "/main.ts": `/** @extension */
const A = { tag: (n: number) => n }, B = { tag: (n: number) => n };
/** @extension */
const C = { tag: (n: number) => n };
export const out = [1, 2].map((n) => n.tag());
export const again = (3).tag();`,
      });
      const each = ambiguous("number", "A.tag", "B.tag", "C.tag");
      expect(errors).toEqual([each, each]);
      expect(code).toContain("again = A.tag((3))");
    });

    it("not where a local hides one, nor for a call by name", () => {
      expect(
        run(`/** @extension */
${first}
/** @extension */
const Second = { tag: (n: number) => "second" + n };
const f = (First: string, n: number) => First + n.tag();
export const out = [f("x", 1), First.tag(2), Second.tag(3)];`)
      ).toEqual(["xsecond1", "first2", "second3"]);
    });

    // The type of these objects says the same member for both, but each has a function of its own.
    it.each([
      [
        "an interface",
        `interface Format { tag(n: number): string }`,
        `Format = { tag: (n) => "a" + n }`,
        `Format = { tag: (n) => "b" + n }`,
      ],
      [
        "a class",
        `class K { constructor(private p: string) {} tag(n: number) { return this.p + n; } }`,
        `K = new K("a")`,
        `K = new K("b")`,
      ],
      [
        "a factory's result",
        `const make = (p: string) => ({ tag: (n: number) => p + n });\ntype Made = ReturnType<typeof make>;`,
        `Made = make("a")`,
        `Made = make("b")`,
      ],
      [
        "a class's field",
        `class K { ops = { tag: (n: number) => n }; }\ntype Ops = K["ops"];`,
        `Ops = new K().ops`,
        `Ops = new K().ops`,
      ],
    ])("two objects of one type, %s: an error", (_name, type, a, b) => {
      const { errors } = transform({
        "/main.ts": `${type}
/** @extension */
const A: ${a}, B: ${b};
export const out = (1).tag();`,
      });
      expect(errors).toEqual([ambiguous("number", "A.tag", "B.tag")]);
    });

    it.each([
      ["a member that is the tagged function", `function tag`, `{ tag }`, "tag"],
      ["the same with a colon", `function tag`, `{ tag: tag }`, "tag"],
      ["another object's member", `const First =`, `{ tag: First.tag }`, "First.tag"],
      ["the same with its name in quotes", `const First =`, `{ tag: First["tag"] }`, "First.tag"],
      ["another name for the object", `const First =`, `First`, "First.tag"],
      ["a spread", `const First =`, `{ ...First, other: 1 }`, "First.tag"],
      ["frozen", `const First =`, `Object.freeze(First)`, "First.tag"],
      ["another name for an object of a named type", `const First: Format =`, `First`, "First.tag"],
    ])("not for one function reached two ways: %s", (_name, declared, second, used) => {
      const tagged = declared.startsWith("function")
        ? `${declared}(n: number) { return "f" + n; }`
        : `${declared} { tag: (n: number) => "f" + n };`;
      const { code, errors } = transform({
        "/main.ts": `export interface Format { tag(n: number): string }
/** @extension */
${tagged}
/** @extension */
export const Second = ${second};
export const out = (1).tag();`,
      });
      expect(errors).toEqual([]);
      expect(code).toContain(`out = ${used}((1))`);
    });

    it.each([
      ["a name of its own", `const { tag } = First;`, `{ tag }`],
      ["another name", `const { tag: other } = First;`, `{ tag: other }`],
    ])("nor for a member taken out of the object: %s", (_name, taken, second) => {
      const { code, errors } = transform({
        "/main.ts": `/** @extension */
const First = { tag: (n: number) => "f" + n };
${taken}
/** @extension */
export const Second = ${second};
export const out = (1).tag();`,
      });
      expect(errors).toEqual([]);
      expect(code).toContain("out = First.tag((1))");
    });

    it.each([
      ["a spread of an object of a named type", `Format = { tag: (n) => "f" + n }`, `{ ...First }`],
      ["a spread of a factory's result", `Format = make("f")`, `{ ...First, other: 1 }`],
      ["frozen, of a named type", `Format = { tag: (n) => "f" + n }`, `Object.freeze(First)`],
      ["another name with a type", `Format = make("f")`, `First as Format`],
      ["a member of a factory's result", `Format = make("f")`, `{ tag: First.tag }`],
      ["an object in an object", `Format = make("f")`, `{ ops: { ...First } }.ops`],
      ["a spread after one without the member", `Format = make("f")`, `{ ...First, ...{ a: 1 } }`],
      ["and after empty ones", `Format = make("f")`, `{ ...First, ...{}, ...none, ...rest }`],
    ])("nor through a named type: %s", (_name, first, second) => {
      const { code, errors } = transform({
        "/main.ts": `interface Format { tag(n: number): string }
const make = (p: string): Format => ({ tag: (n) => p + n });
const none = {};
export const { a, ...rest } = { a: 1 };
/** @extension */
const First: ${first};
const nested = ${second.endsWith(".ops") ? second.slice(0, -4) : "{ ops: 0 }"};
/** @extension */
export const Second = ${second.endsWith(".ops") ? "nested.ops" : second};
export const out = (1).tag();`,
      });
      expect(errors).toEqual([]);
      expect(code).toContain("out = First.tag((1))");
    });

    // The types say that the second object has the first one's member.
    it.each([
      ["Object.assign", `Object.assign({}, First, { tag: (n: number) => "b" + n })`],
      ["a condition", `Math.random() > 2 ? First : { tag: (n: number) => "b" + n }`],
      [
        "a spread that may replace it",
        `{ ...First, ...(Math.random() > 2 ? { tag: (n: number) => "b" + n } : {}) }`,
      ],
      ["a computed name that may replace it", `{ ...First, [key]: (n: number) => "b" + n }`],
      ["a wrapper with a mapped type", `loud(First)`],
      ["a wrapper that returns the same type", `same(First)`],
      ["a member that is wrapped", `{ tag: same(First.tag) }`],
      ["another member of it", `{ tag: First.other }`],
      ["a member that reads another `this`", `{ ...First, tag: First.prefixed }`],
      ["a spread of an `object`", `{ ...First, ...(First as object) }`],
      ["a spread of a `{}`", `{ ...First, ...(First as {}) }`],
      ["a spread of an empty interface", `{ ...First, ...(First as Nothing) }`],
      ["a name that can be assigned again", `{ tag: assignable }`],
      ["a name with a default", `{ tag: orElse }`],
    ])("two functions that look like one, %s: an error", (_name, second) => {
      const { errors } = transform({
        "/main.ts": `type Fn = (n: number) => string;
declare const key: string;
declare function loud<T extends Record<string, Fn>>(o: T): { [K in keyof T]: T[K] };
declare function same<T>(o: T): T;
interface Nothing {}
interface Ops extends Record<string, Fn> { tag: Fn; other: Fn; prefixed: Fn }
declare const made: Ops;
/** @extension */
const First = made;
let { tag: assignable } = First;
const { tag: orElse = First.other } = First;
/** @extension */
export const Second = ${second};
export const out = (1).tag();`,
      });
      expect(errors).toEqual([ambiguous("number", "First.tag", "Second.tag")]);
    });

    it("two objects that the same spread may give the member are two", () => {
      const { errors } = transform({
        "/main.ts": `declare const custom: { tag?: (n: number) => string };
/** @extension */
const A = { tag: (n: number) => "a" + n, ...custom };
/** @extension */
const B = { tag: (n: number) => "b" + n, ...custom };
export const out = (1).tag();`,
      });
      expect(errors).toEqual([ambiguous("number", "A.tag", "B.tag")]);
    });

    it("a method that reads `this` belongs to its object", () => {
      const twice = (second: string) =>
        transform({
          "/main.ts": `/** @extension */
const First = { p: "a", tag(n: number) { return [n].map((m) => this.p + m); } };
/** @extension */
const Second = ${second};
export const out = (1).tag();`,
        }).errors;
      expect(twice(`{ ...First, p: "b" }`)).toEqual([
        ambiguous("number", "First.tag", "Second.tag"),
      ]);
      expect(twice(`First`)).toEqual([]);
    });

    // As lodash's types are: the named import is a member of the type of `_`.
    it.each([
      ["and its namespace", `import { head } from "lodash";\nimport * as _ from "lodash";`],
      ["and its default import", `/** @extension */\nimport _, { head } from "lodash";`],
      [
        "passed on by a file of the project",
        `import { head } from "./own";\nimport * as _ from "lodash";`,
      ],
      ["and a file for it alone", `import head from "lodash/head";\nimport * as _ from "lodash";`],
      [
        "and the default of a file of the project",
        `import head from "./default";\nimport * as _ from "lodash";`,
      ],
    ])("a function of a package that exports one value, %s: one function", (_name, imports) => {
      const { code, errors, errorsLeft } = transform({
        "/node_modules/lodash/package.json": `{ "name": "lodash", "types": "index.d.ts" }`,
        "/node_modules/lodash/index.d.ts": `export = _;
declare const _: _.LoDashStatic;
declare namespace _ {
  interface LoDashStatic { head<T>(a: T[]): T | undefined }
}`,
        "/node_modules/lodash/head.d.ts": `import { head } from "./index";\nexport = head;`,
        "/own.ts": `export { head } from "lodash";`,
        "/default.ts": `export { head as default } from "lodash";`,
        "/main.ts": `${imports}\nexport const out = [[1].head(), _.head([2])];`,
      });
      expect({ errors, errorsLeft }).toEqual({ errors: [], errorsLeft: [] });
      expect(code).toContain("head([1])");
    });

    it("imported objects of one type are two extensions as well, and two names for one are one", () => {
      const imported = (names: string) =>
        transform({
          "/formats.ts": `interface Format { tag(n: number): string }
export const Hex: Format = { tag: (n) => n.toString(16) };
export const Bin: Format = { tag: (n) => n.toString(2) };
export const Same = Hex;`,
          "/main.ts": `/** @extension */
import { ${names} } from "./formats";
export const out = (5).tag();`,
        });
      expect(imported("Hex, Bin").errors).toEqual([
        expect.stringMatching(/^Ambiguous extension method 'tag'[^]*Hex\.tag[^]*Bin\.tag/),
      ]);
      expect(imported("Hex, Same").errors).toEqual([]);
    });

    it("a member that a file exports as its default is that object's", () => {
      const both = (a: string, b: string) =>
        transform({
          "/formats.ts": `interface Format { tag(n: number): string }
export const Hex: Format = { tag: (n) => n.toString(16) };
export const Bin: Format = { tag: (n) => n.toString(2) };`,
          "/hex.ts": `import { Hex } from "./formats";\nexport default Hex.tag;`,
          "/bin.ts": `import { Bin } from "./formats";\nexport default Bin.tag;`,
          "/again.ts": `export { default as own } from "./hex";`,
          "/main.ts": `${a}\n${b}
/** @extension */
const A = { tag: a };
/** @extension */
const B = { tag: b };
export const out = (5).tag();`,
        }).errors;
      const hex = `import a from "./hex";`;
      expect(both(hex, `import b from "./bin";`)).toEqual([ambiguous("number", "A.tag", "B.tag")]);
      expect(both(hex, `import { own as b } from "./again";`)).toEqual([]);
      expect(both(hex, `import { Hex } from "./formats"; const b = Hex.tag;`)).toEqual([]);
    });

    it("two imported instances with a method of one typeclass are not ambiguous", () => {
      const { code, errors } = transform({
        "/order.ts": `/** @typeclass */
export interface Same<A> { same(a: A, b: A): boolean }
/** @typeclass */
export interface Order<A> extends Same<A> { order(a: A, b: A): number }
/** @impl Same<number> */
export const sameNumber: Same<number> = { same: (a, b) => a === b };
/** @impl Order<number> */
export const orderNumber: Order<number> = { same: (a, b) => a - b === 0, order: (a, b) => a - b };`,
        "/main.ts": `import { orderNumber, sameNumber } from "./order";
export const out = [(1).same(2), (1).order(2)];`,
      });
      expect(errors).toEqual([]);
      expect(code).toContain("[orderNumber.same((1), 2), orderNumber.order((1), 2)]");
    });

    it.each([
      ["an object's", `const h = { get next() { return made(); } };`, `h.next`, `h.next`],
      [
        "a class's",
        `const h = new (class { get next() { return made(); } })();`,
        `h.next`,
        `h.next`,
      ],
      ["taken out", `const h = { get next() { return made(); } };`, `out1`, `out2`],
      [
        "copied by a spread",
        `const h: Format = { get tag() { return made().tag; } };`,
        `{ ...h }`,
        `{ ...h }`,
      ],
    ])("two reads of a getter are two functions: %s", (_name, holder, a, b) => {
      const { errors } = transform({
        "/main.ts": `interface Format { tag(n: number): string }
let calls = 0;
const made = (): Format => { const c = calls++; return { tag: (n) => c + ":" + n }; };
${holder}
${a === "out1" ? "const { next: out1 } = h, { next: out2 } = h;" : ""}
/** @extension */
const A = ${a};
/** @extension */
const B = ${b};
export const out = (1).tag();`,
      });
      expect(errors).toEqual([ambiguous("number", "A.tag", "B.tag")]);
    });

    it("a copy of a variable that changes is a function of its own", () => {
      const { errors } = transform({
        "/main.ts": `let tag = (n: number) => n;
/** @extension */
const A = { tag };
tag = (n) => -n;
/** @extension */
const B = { tag };
export const out = (1).tag();`,
      });
      expect(errors).toEqual([ambiguous("number", "A.tag", "B.tag")]);
    });

    it("names a class by its name for `this`", () => {
      const { errors } = transform({
        "/main.ts": `/** @extension */
const A = { tag: (c: C) => c }, B = { tag: (c: { v: number }) => c };
export class C { v = 1; m() { return this.tag(); } }`,
      });
      expect(errors).toEqual([ambiguous("C", "A.tag", "B.tag")]);
    });

    // On disk: which package a name comes from is read from its package.json.
    describe("registered objects", () => {
      const dir = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), "registered-"));
      const pkg = path.join(dir, "node_modules/typesugar");
      fs.mkdirSync(pkg, { recursive: true });
      fs.writeFileSync(
        path.join(pkg, "package.json"),
        `{ "name": "typesugar", "types": "index.d.ts" }`
      );
      fs.writeFileSync(
        path.join(pkg, "index.d.ts"),
        `export declare function registerExtensions(type: string, object: object): void;`
      );
      afterAll(() => fs.rmSync(dir, { recursive: true, force: true }));
      const main = path.join(dir, "main.ts");
      const registered = (source: string) =>
        transform(
          {
            [main]: `import { registerExtensions } from "typesugar";\n${source}\nexport const out = (1).tag();`,
          },
          main
        );

      it("one that is tagged too is one extension", () => {
        const { code, errors } = registered(
          `/** @extension */\n${first}\nregisterExtensions("number", First);`
        );
        expect(errors).toEqual([]);
        expect(code).toContain("out = First.tag((1))");
      });

      it("two that fit the call: an error", () => {
        const { errors } = registered(
          `${first}\nconst Second = { tag: (n: number) => n };\n` +
            `registerExtensions("number", First);\nregisterExtensions("number", Second);`
        );
        expect(errors).toEqual([ambiguous("number", "First.tag", "Second.tag")]);
      });
    });
  });

  it("a member the receiver has already is left alone", () => {
    expect(
      run(`/** @extension */
export const Ops = { toFixed: (n: number) => "never", length: (s: string) => -1 };
export const out = [(1.25).toFixed(1), "abc".length];`)
    ).toEqual(["1.3", 3]);
  });

  it.each([
    ["a literal", `{ step: (r: R, n: number) => n }`],
    ["Object.freeze", `Object.freeze({ step: (r: R, n: number) => n })`],
  ])("a member that can't be called is not replaced either (%s)", (_name, init) => {
    const { code, errorsLeft } = transform({
      "/main.ts": `interface R { step: number }
/** @extension */
export const Ops = ${init};
export const f = (r: R) => r.step(1);`,
    });
    expect(errorsLeft).toEqual(["TS2349 step"]);
    expect(code).toContain("r.step(1)");
  });

  it("a callback's parameter, and a member that is also called directly", () => {
    expect(
      run(`/** @extension */
const Ops = { double: (n: number) => n * 2 };
export const out = [[1, 2].map((n) => n.double()), Ops.double(4)];`)
    ).toEqual([[2, 4], 8]);
  });

  it("a call in a function above the object runs after it is initialized", () => {
    expect(
      run(`function late() { return (7).triple(); }
class K { field = (8).triple(); }
/** @extension */
const Ops = { triple: (n: number) => n * 3 };
export const out = [late(), new K().field];`)
    ).toEqual([21, 24]);
  });

  it.each([
    ["at the top level", `const x = (7).triple();`],
    ["in a static field", `class K { static field = (7).triple(); }`],
    ["in a function called on the spot", `const x = (() => (7).triple())();`],
    ["in a member's computed name", `class K { [(7).triple()]() {} }`],
    [
      "in a member's decorator",
      `const d = (x: unknown): any => {}; class K { @d((7).triple()) m() {} }`,
    ],
    ["in a class instantiated on the spot", `new (class { v = (7).triple(); })();`],
    ["in a constructor run on the spot", `new (class { constructor() { (7).triple(); } })();`],
  ])("a call above the object %s is an error, not a throw at run time", (_name, call) => {
    const { errors } = transform({
      "/main.ts": `${call}
/** @extension */
const Ops = { triple: (n: number) => n * 3 };
export {};`,
    });
    expect(errors).toEqual([
      expect.stringMatching(/runs before 'Ops' is initialized\. Move the @extension object 'Ops'/),
    ]);
  });

  it.each([
    ["a callback", `const later = [() => (7).triple()];`],
    ["a function", `function later() { return (() => (7).triple())(); }`],
    ["a callback of a call", `const later = [7].map((n) => n.triple());`],
    ["a generator, which hasn't begun", `(function* () { yield (7).triple(); })();`],
    ["an async function, which may wait first", `(async () => { await 0; (7).triple(); })();`],
    ["a member of a class", `class K { v = (7).triple(); m() { return (7).triple(); } }`],
  ])("a call above the object in %s is not reported", (_name, call) => {
    const { errors, code } = transform({
      "/main.ts": `${call}
/** @extension */
const Ops = { triple: (n: number) => n * 3 };
export {};`,
    });
    expect(errors).toEqual([]);
    expect(code).toMatch(/Ops\.triple\(/);
  });

  it("an object declared with `declare` is there before the file runs", () => {
    const { errors, errorsLeft, code } = transform({
      "/main.ts": `export const a = (7).triple();
/** @extension */
declare const Ops: { triple(n: number): number };`,
    });
    expect({ errors, errorsLeft }).toEqual({ errors: [], errorsLeft: [] });
    expect(code).toContain("Ops.triple((7))");
  });

  it.each([
    [
      "Object.assign",
      `Object.assign((s: string) => s.toLowerCase(), { debug: (x: unknown) => "no" })`,
    ],
    ["a memoizer", `memo((s: string) => s.toLowerCase())`],
  ])("a function's own properties are not extensions (%s)", (_name, init) => {
    const { code, errorsLeft, errors } = transform({
      "/main.ts": `interface User { name: string }
export function memo<F extends (s: string) => string>(f: F) {
  return f as F & { debug(key?: unknown): string };
}
/** @extension */
const slug = ${init};
export const f = (u: User) => u.debug();
export const out = "A".slug();`,
    });
    expect({ errors, errorsLeft }).toEqual({ errors: [], errorsLeft: ["TS2339 debug"] });
    expect(code).toContain("u.debug()");
    expect(code).toContain(`slug("A")`);
  });

  it.each([
    ["Object.assign", `Object.assign((s: string) => s, { debug: (x: unknown) => "no" });`],
    ["an assignment", `(s: string) => s;\ndebug.debug = (x: unknown) => "no";`],
  ])("nor is a property with the function's own name, from %s", (_name, value) => {
    const { code, errorsLeft } = transform({
      "/main.ts": `interface User { name: string }
/** @extension */
const debug = ${value}
export const f = (u: User) => u.debug();
export const out = "A".debug();`,
    });
    expect(errorsLeft).toEqual(["TS2339 debug"]);
    expect(code).toContain("u.debug()");
    expect(code).toContain(`debug("A")`);
  });

  it("no rewrite, and TS2339, for what the object doesn't supply", () => {
    const { code, errorsLeft } = transform({
      "/main.ts": `/** @extension */
export const Ops = {
  PI: 3,
  nested: { deep: (n: number) => n },
  now: () => 1,
  double: (n: number) => n * 2,
};
export const Untagged = { plain: (n: number) => n };
export const out = [(1).PI(), (1).nested(), (1).deep(), (1).now(), "a".double(), (1).plain()];
export function f(Ops: string) { return [Ops, (1).double()]; }`,
    });
    expect(errorsLeft).toEqual([
      "TS2339 PI",
      "TS2339 nested",
      "TS2339 deep",
      "TS2339 now",
      "TS2339 double",
      "TS2339 plain",
      "TS2339 double", // the parameter hides the object
    ]);
    expect(code).not.toMatch(/Ops\./);
  });

  it.each([
    ["let", `let Ops = { inc: (n: number) => n };`, /declared with const.*`const Ops = \.\.\.`/],
    ["var", `var Ops = { inc: (n: number) => n };`, /declared with const/],
    [
      "destructuring",
      `const { inc } = { inc: (n: number) => n };`,
      /not a destructuring pattern\. Put \/\*\* @extension \*\/ on the object itself/,
    ],
    [
      "an annotation without names",
      `const Ops: Record<string, (n: number) => number> = { inc: (n) => n };`,
      /write `\{ \.\.\. \} satisfies T`/,
    ],
    ["no functions", `const Ops = { a: 1 };`, /must be a function or an object of functions/],
    ["an array", `const Ops = [1];`, /must be a function or an object of functions/],
    ["no receiver", `const Ops = { inc: () => 1 };`, /has a parameter \(the receiver type\)/],
  ])("%s is one error of the macro's, and supplies nothing", (_name, decl, message) => {
    const { code, errors, errorsLeft } = transform({
      "/main.ts": `/** @extension */\n${decl}\nexport const out = (1).inc();`,
    });
    expect(errors).toEqual([expect.stringMatching(message)]);
    expect(errorsLeft).toContain("TS2339 inc");
    expect(code).toContain("(1).inc()");
  });

  // Under `noUnusedLocals`: TypeScript doesn't see `(1).once()` use `Ops`.
  it.each([
    ["object", `const Ops = { once: (n: number) => n };`, "Ops"],
    ["namespace", `namespace Ops { export function once(n: number) { return n; } }`, "Ops"],
    ["function", `function once(n: number) { return n; }`, "once"],
  ])("a tagged %s is unused only when no call uses it", (_form, decl, name) => {
    const left = (rest: string) =>
      transform({ "/main.ts": `/** @extension */\n${decl}\n${rest}\nexport {};` }).errorsLeft;
    expect(left(`(1).once();`)).toEqual([]);
    expect(left(``)).toEqual([`TS6133 ${name}`]);
    expect(left(`"a".once();`)).toEqual([`TS6133 ${name}`, "TS2339 once"]);
    expect(left(`export function f() { "use no typesugar extensions"; (1).once(); }`)).toContain(
      `TS6133 ${name}`
    );
  });

  it("two objects in one statement are unused unless calls use both", () => {
    const left = (use: string) =>
      transform({
        "/main.ts": `/** @extension */
const A = { aa: (n: number) => n }, B = { bb: (n: number) => n };
export const out = ${use};`,
      }).errorsLeft.map((e) => e.slice(0, 6));
    expect(left(`[(1).aa(), (2).bb()]`)).toEqual([]);
    expect(left(`(1).aa()`)).toEqual(["TS6199"]);
  });

  it("an object whose member serves no call is unused beside one that does", () => {
    const { errors, errorsLeft } = transform({
      "/main.ts": `/** @extension */
const A = { go: (n: number) => n };
/** @extension */
const B = { go: (s: string) => s };
export const out = (1).go();`,
    });
    expect({ errors, errorsLeft }).toEqual({ errors: [], errorsLeft: ["TS6133 B"] });
  });

  it("no signature of an overloaded function is unused when a call uses it", () => {
    const decl = `/** @extension */
function dbl(n: number): number;
function dbl(n: string): string;
function dbl(n: any): any { return n + n; }`;
    expect(run(`${decl}\nexport const out = [(1).dbl(), "a".dbl()];`)).toEqual([2, "aa"]);
    expect(transform({ "/main.ts": `${decl}\nexport {};` }).errorsLeft).toContain("TS6133 dbl");
  });

  it.each([
    ["on an imported extension's result", `(1).inc().triple()`],
    ["through a variable", `r.triple()`],
  ])("a call %s uses the object", (_name, call) => {
    const { code, errorsLeft, errors } = transform({
      "/lib.ts": `export const inc = (n: number) => n + 1;`,
      "/main.ts": `import { inc } from "./lib";
/** @extension */
const Ops = { triple: (n: number) => n * 3 };
export const r = (1).inc();
export const out = ${call};`,
    });
    expect(code).toMatch(/out = Ops\.triple\(/);
    expect({ errors, errorsLeft }).toEqual({ errors: [], errorsLeft: [] });
  });

  it("a call inside the object doesn't use it", () => {
    const { errorsLeft } = transform({
      "/main.ts": `/** @extension */
const Ops = { down(n: number): number { return n > 0 ? (n - 1).down() : 0; } };
export {};`,
    });
    expect(errorsLeft).toEqual(["TS6133 Ops"]);
  });

  it("another file needs the tag on its import", () => {
    const lib = `/** @extension */
export const Ops = { double: (n: number) => n * 2 };
export const here = (1).double();`;
    const use = `import { Ops } from "./lib";\nexport const out = (2).double();\nexport { Ops };`;
    const tagged = transform({ "/lib.ts": lib, "/main.ts": `/** @extension */\n${use}` });
    expect(tagged.errorsLeft).toEqual([]);
    expect(tagged.code).toContain("Ops.double((2))");
    const untagged = transform({ "/lib.ts": lib, "/main.ts": use });
    expect(untagged.errorsLeft).toEqual(["TS2339 double"]);
    expect(untagged.code).not.toContain("Ops.double(");
  });

  it("optional chaining and chains behave as for a function and a namespace", () => {
    const uses = `export function f(o: number | undefined) { return o?.twice(); }
export const chained = (1).twice().twice();`;
    const forms = {
      "function f0": `/** @extension */ function twice(n: number) { return n * 2; }`,
      namespace: `/** @extension */ namespace Ops { export function twice(n: number) { return n * 2; } }`,
      object: `/** @extension */ const Ops = { twice: (n: number) => n * 2 };`,
    };
    const [fn, ns, obj] = Object.values(forms).map((decl) => {
      const { code, errorsLeft } = transform({ "/main.ts": `${decl}\n${uses}` });
      return { errorsLeft, uses: code.slice(code.indexOf("export function f(")) };
    });
    expect(obj).toEqual(ns);
    expect(obj.errorsLeft).toEqual(fn.errorsLeft);
    expect(obj.uses.replaceAll("Ops.", "")).toBe(fn.uses);
  });
});
