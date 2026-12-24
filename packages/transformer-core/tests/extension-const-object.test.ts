/**
 * `@extension` on a `const` object (PEP-070 D6): every function in it is an
 * extension method in the file that declares it, as for a namespace. Runs the
 * real `transformCode` pipeline and executes the output. `errorsLeft` is what
 * `typesugar check` and the editor would still report: TypeScript's errors
 * that no suppression rule hides, so an accepted call has none, and a call
 * that isn't rewritten has its TS2339.
 */

import { describe, it, expect } from "vitest";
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
      `Ambiguous extension method 'tag' for type '${type}'. Several @extension declarations in ` +
      `this file match:\n${names.map((n) => `  - ${n}`).join("\n")}\nCall the one you mean by ` +
      `name (${names[0]}(...)), or take @extension off the others.`;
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

    it.each([
      ["a member that is the tagged function", `const Ops = { tag };`],
      ["registered too", `const Ops = { tag };\nregisterExtensions("number", Ops);`],
    ])("not for one function reached two ways: %s", (_name, ops) => {
      const { code, errors } = transform({
        "/node_modules/typesugar/package.json": `{ "name": "typesugar", "types": "index.d.ts" }`,
        "/node_modules/typesugar/index.d.ts": `export declare function registerExtensions(t: string, o: object): void;`,
        "/main.ts": `import { registerExtensions } from "typesugar";
/** @extension */
function tag(n: number) { return "f" + n; }
/** @extension */
export ${ops}
export const out = (1).tag();
export { registerExtensions };`,
      });
      expect(errors).toEqual([]);
      expect(code).toContain("out = tag((1))");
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
