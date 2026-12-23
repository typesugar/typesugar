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

  it("the first object in the file wins, and only for a receiver it accepts", () => {
    expect(
      run(`/** @extension */
const Strings = { tag: (s: string) => "s" + s };
/** @extension */
const First = { tag: (n: number) => "first" + n };
/** @extension */
export const Second = { tag: (n: number) => "second" + n };
export const out = ["a".tag(), (1).tag()];`)
    ).toEqual(["sa", "first1"]);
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
