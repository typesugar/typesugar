/**
 * Visitor-engine regressions from the 1.0 deep review (core group 1):
 * #2, #7, #8, #10, #11, #12, #13, #22 and contracts #6.
 *
 * Each test drives the real `transformCode()` entry point and, where the
 * output is runnable JS, executes it.
 */

import { describe, it, expect, beforeAll } from "vitest";
import * as ts from "typescript";
import {
  defineAttributeMacro,
  defineExpressionMacro,
  globalRegistry,
  type MacroContext,
} from "@typesugar/core";
import { transformCode } from "../src/transform.js";
// Registers the real `pipe`, `implicit`, derive and typeclass macros.
import "@typesugar/macros";

const OPTIONS: ts.CompilerOptions = {
  target: ts.ScriptTarget.ES2022,
  module: ts.ModuleKind.ESNext,
  moduleResolution: ts.ModuleResolutionKind.Bundler,
  experimentalDecorators: true,
  noEmit: true,
  skipLibCheck: true,
};

/** Transform `entry` inside a multi-file in-memory program. */
function run(files: Record<string, string>, entry: string, extraOptions: ts.CompilerOptions = {}) {
  const host: ts.CompilerHost = {
    getSourceFile: (name, lv) => {
      if (name in files) return ts.createSourceFile(name, files[name], lv, true);
      if (name.includes("lib.") && name.endsWith(".d.ts")) return ts.createSourceFile(name, "", lv);
      return undefined;
    },
    getDefaultLibFileName: () => "lib.d.ts",
    writeFile: () => {},
    getCurrentDirectory: () => "/",
    getDirectories: () => [],
    fileExists: (f) => f in files,
    readFile: (f) => files[f],
    getCanonicalFileName: (f) => f,
    useCaseSensitiveFileNames: () => true,
    getNewLine: () => "\n",
  };
  const program = ts.createProgram(Object.keys(files), { ...OPTIONS, ...extraOptions }, host);
  return transformCode(files[entry], { fileName: entry, program });
}

/** Strip TS types and evaluate the module body; returns its exports. */
function execute(code: string, globals: Record<string, unknown> = {}): Record<string, unknown> {
  const js = ts.transpileModule(code, {
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2022,
      experimentalDecorators: true,
    },
  }).outputText;
  const exports: Record<string, unknown> = {};
  const req = (m: string) => {
    throw new Error(`unexpected runtime import of "${m}"`);
  };
  const names = Object.keys(globals);
  new Function("exports", "require", ...names, js)(exports, req, ...names.map((n) => globals[n]));
  return exports;
}

const errorsOf = (r: ReturnType<typeof run>) =>
  r.diagnostics.filter((d) => d.severity === "error").map((d) => d.message);

// ---------------------------------------------------------------------------
// #2 obj.pipe(...) on a third-party type must not become the pipe macro
// ---------------------------------------------------------------------------
describe("#2 method call on a node_modules type that shares a macro's name", () => {
  it("leaves obs.pipe(...) alone when the file imports the pipe macro", () => {
    const r = run(
      {
        "/node_modules/fake-rx/index.d.ts": `
          export interface Observable<T> { pipe(...ops: Array<(x: any) => any>): Observable<any>; }
          export declare function map<A, B>(f: (a: A) => B): (x: any) => any;
        `,
        "/main.ts": `
          import { pipe } from "typesugar";
          import { Observable, map } from "fake-rx";
          declare const obs: Observable<number>;
          export const a = pipe(1, (x: number) => x + 1);
          export const b = obs.pipe(map((x: number) => x * 2), map((y: number) => y + 1));
        `,
      },
      "/main.ts"
    );
    expect(errorsOf(r)).toEqual([]);
    expect(r.code).toContain("obs.pipe(");
  });
});

// ---------------------------------------------------------------------------
// neverthrow case study F12: a receiver's own method wins over a same-named
// import, as the extension-methods guide's resolution order says.
// `import { match } from "@typesugar/std"` (a macro) or from ts-pattern (a
// function) made every neverthrow `result.match(onOk, onErr)` in the file
// into `match(result, onOk, onErr)`. #2 above didn't catch it: there `pipe`'s
// module doesn't resolve, so it has no signature to match the receiver
// against.
// ---------------------------------------------------------------------------
describe("a receiver's own method wins over a same-named import", () => {
  beforeAll(() => {
    globalRegistry.register(
      defineExpressionMacro({
        name: "fold",
        module: "fake-fold-macros",
        expand(ctx: MacroContext) {
          return ctx.factory.createNumericLiteral(1);
        },
      })
    );
  });

  it("leaves box.fold(f, g) alone when the file imports a fold macro that accepts any value", () => {
    const r = run(
      {
        "/node_modules/fake-fold-macros/index.d.ts": `
          export declare function fold<T>(value: T, ...rest: unknown[]): unknown;
        `,
        "/main.ts": `
          import { fold } from "fake-fold-macros";
          declare class Box { fold(onOk: (n: number) => number, onErr: () => number): number; }
          declare const box: Box;
          export const viaMacro = fold(box);
          export const viaMethod = box.fold((n) => n, () => 0);
        `,
      },
      "/main.ts"
    );
    expect(errorsOf(r)).toEqual([]);
    expect(r.code).toContain("box.fold(");
    expect(r.code).not.toMatch(/fold\(box, /);
  });

  it("leaves r.match(f, g) alone when the file imports a plain match FUNCTION (ts-pattern beside neverthrow)", () => {
    const r = run(
      {
        "/node_modules/fake-pattern/index.d.ts": `
          export declare function match<T>(value: T): { with(...a: unknown[]): unknown };
        `,
        "/main.ts": `
          import { match } from "fake-pattern";
          declare class Ok { match(onOk: (n: number) => number, onErr: () => number): number; }
          declare const r: Ok;
          export const viaPattern = match(r);
          export const viaMethod = r.match((n) => n, () => 0);
        `,
      },
      "/main.ts"
    );
    expect(errorsOf(r)).toEqual([]);
    expect(r.code).toContain("r.match(");
    expect(r.code).not.toMatch(/match\(r, /);
  });

  // Review of #102: under strictNullChecks an optional method's type is
  // `F | undefined`, which has no call signatures, so the member read as
  // "not callable" and the import replaced it.
  it("leaves box.fold?.(f, g) alone when the method is optional (strict)", () => {
    const r = run(
      {
        "/node_modules/fake-fold-macros/index.d.ts": `
          export declare function fold<T>(value: T, ...rest: unknown[]): unknown;
        `,
        "/main.ts": `
          import { fold } from "fake-fold-macros";
          interface Box { fold?(onOk: (n: number) => number, onErr: () => number): number }
          declare const box: Box;
          export const viaMacro = fold(box);
          export const viaMethod = box.fold?.((n) => n, () => 0);
        `,
      },
      "/main.ts",
      { strict: true }
    );
    expect(errorsOf(r)).toEqual([]);
    expect(r.code).toContain("box.fold?.(");
    expect(r.code).not.toMatch(/fold\(box, /);
  });

  // A union of unrelated function types has no call signatures of its own
  // either; each member of the union is callable.
  it("leaves box.fold(f) alone when the method's type is a union of function types", () => {
    const r = run(
      {
        "/node_modules/fake-fold-macros/index.d.ts": `
          export declare function fold<T>(value: T, ...rest: unknown[]): unknown;
        `,
        "/main.ts": `
          import { fold } from "fake-fold-macros";
          interface Box { fold: ((s: string) => number) | ((n: number, m: number) => string) }
          declare const box: Box;
          export const viaMacro = fold(box);
          export function call(b: Box) { return b.fold("x" as never, 1 as never); }
        `,
      },
      "/main.ts"
    );
    expect(r.code).toContain("b.fold(");
    expect(r.code).not.toMatch(/fold\(b, /);
  });
});

// ---------------------------------------------------------------------------
// neverthrow case study F12, the other half: on a receiver with NO such
// member, `x.countArgs(...)` was dispatched to an imported `countArgs` macro
// by name (the checker has no symbol for a missing property, and that fell
// back to name lookup), and the macro was handed `x.countArgs(...)` itself.
// It is an extension call, `countArgs(x, ...)`, and that is a macro call.
// ---------------------------------------------------------------------------
describe("a missing member is not a macro by name", () => {
  beforeAll(() => {
    globalRegistry.register(
      defineExpressionMacro({
        name: "countArgs",
        module: "fake-count-macros",
        expand(ctx: MacroContext, call) {
          // How the macro was called: `countArgs(x, 1)` has 2 arguments; the
          // by-name dispatch of `x.countArgs(1)` passed the method call (1).
          return ctx.factory.createNumericLiteral(call.arguments.length);
        },
      })
    );
  });

  it("x.countArgs(1) on a value without that member expands as countArgs(x, 1)", () => {
    const r = run(
      {
        "/node_modules/fake-count-macros/index.d.ts": `
          export declare function countArgs<T>(value: T, ...rest: unknown[]): number;
        `,
        "/main.ts": `
          import { countArgs } from "fake-count-macros";
          declare const x: { kind: "a" };
          export const direct = countArgs(x, 1);
          export const viaMethod = x.countArgs(1);
        `,
      },
      "/main.ts"
    );
    // The extension rewrite makes it `countArgs(x, 1)`, and that call is a
    // macro call like any other: expanded, not left as a runtime call.
    expect(r.code).toContain("direct = 2");
    expect(r.code).toContain("viaMethod = 2");
  });

  it("through a namespace import: x.countArgs(1) expands as m.countArgs(x, 1)", () => {
    const r = run(
      {
        "/node_modules/fake-count-macros/index.d.ts": `
          export declare function countArgs<T>(value: T, ...rest: unknown[]): number;
        `,
        "/main.ts": `
          import * as m from "fake-count-macros";
          declare const x: { kind: "a" };
          export const direct = m.countArgs(x, 1);
          export const viaMethod = x.countArgs(1);
        `,
      },
      "/main.ts"
    );
    expect(r.code).toContain("direct = 2");
    expect(r.code).toContain("viaMethod = 2");
    expect(r.code).not.toContain("fake-count-macros");
  });

  // Review of #102: the import the extension call used was never recorded
  // as a macro import, so it stayed in the output when the method form was
  // its only use -- a runtime import of a package with no runtime export.
  it("drops the macro import when x.countArgs(1) is its only use", () => {
    const r = run(
      {
        "/node_modules/fake-count-macros/index.d.ts": `
          export declare function countArgs<T>(value: T, ...rest: unknown[]): number;
        `,
        "/main.ts": `
          import { countArgs } from "fake-count-macros";
          declare const x: { kind: "a" };
          export const viaMethod = x.countArgs(1);
        `,
      },
      "/main.ts"
    );
    expect(r.code).toContain("viaMethod = 2");
    expect(r.code).not.toContain("fake-count-macros");
  });
});

// ---------------------------------------------------------------------------
// #10 expression macro must never be dispatched as an attribute macro
// ---------------------------------------------------------------------------
describe("#10 macro kind is part of symbol->macro resolution", () => {
  const calls: string[] = [];
  beforeAll(() => {
    globalRegistry.register(
      defineExpressionMacro({
        name: "__dualKind",
        module: "test-macros",
        expand(ctx: MacroContext, call) {
          calls.push(`expr:${ts.SyntaxKind[call.kind]}`);
          return ctx.factory.createNumericLiteral(42);
        },
      })
    );
    globalRegistry.register(
      defineAttributeMacro({
        name: "__dualKind",
        module: "test-macros",
        validTargets: ["class"],
        expand(_ctx, _dec, target) {
          calls.push("attr");
          return target;
        },
      })
    );
    globalRegistry.register(
      defineExpressionMacro({
        name: "__exprOnly",
        module: "test-macros",
        expand(ctx: MacroContext) {
          calls.push("exprOnly");
          return ctx.factory.createNumericLiteral(7);
        },
      })
    );
  });

  it("expression then decorator use of the same import keeps the class", () => {
    calls.length = 0;
    const r = run(
      {
        "/node_modules/test-macros/index.d.ts": `export declare function __dualKind(...a: any[]): any;`,
        "/main.ts": `
          import { __dualKind } from "test-macros";
          export const v = __dualKind(1);
          @__dualKind
          export class X { a = 1; }
        `,
      },
      "/main.ts"
    );
    expect(r.code).toContain("class X");
    expect(calls).toEqual(["expr:CallExpression", "attr"]);
  });

  it("module-scoped macro registered as both kinds under one export resolves each kind", () => {
    calls.length = 0;
    for (const kind of ["expression", "attribute"] as const) {
      const def = {
        name: "__dualMod",
        module: "test-dual-mod",
        validTargets: ["class"] as const,
        expand(ctx: MacroContext, node: ts.Node, ...rest: unknown[]) {
          calls.push(`${kind}:${ts.SyntaxKind[node.kind]}`);
          return kind === "expression" ? ctx.factory.createNumericLiteral(1) : (rest[0] as ts.Node);
        },
      };
      globalRegistry.register(
        kind === "expression"
          ? defineExpressionMacro(def as never)
          : defineAttributeMacro({ ...def, validTargets: ["class"] } as never)
      );
    }
    const r = run(
      {
        "/node_modules/test-dual-mod/index.d.ts": `export declare function __dualMod(...a: any[]): any;`,
        "/main.ts": `
          import { __dualMod } from "test-dual-mod";
          @__dualMod
          export class Z { a = 1; }
          export const v = __dualMod(1);
        `,
      },
      "/main.ts"
    );
    expect(r.code).toContain("class Z");
    expect(calls).toEqual(["attribute:Decorator", "expression:CallExpression"]);
  });

  it("an expression-only macro used as a decorator is not invoked with a Decorator", () => {
    calls.length = 0;
    const r = run(
      {
        "/node_modules/test-macros/index.d.ts": `export declare function __exprOnly(...a: any[]): any;`,
        "/main.ts": `
          import { __exprOnly } from "test-macros";
          export const v = __exprOnly();
          @__exprOnly
          export class Y { a = 1; }
        `,
      },
      "/main.ts"
    );
    expect(r.code).toContain("class Y");
    expect(calls).toEqual(["exprOnly"]);
  });
});

// ---------------------------------------------------------------------------
// #13 a throwing attribute macro must report once, not recurse
// ---------------------------------------------------------------------------
describe("#13 throwing attribute macro", () => {
  let calls = 0;
  beforeAll(() => {
    globalRegistry.register(
      defineAttributeMacro({
        name: "__boomAttr",
        module: "test-macros",
        validTargets: ["class"],
        expand() {
          calls++;
          throw new Error("kaboom");
        },
      })
    );
  });

  it("expands once and reports one error", () => {
    calls = 0;
    const r = run(
      {
        "/node_modules/test-macros/index.d.ts": `export declare function __boomAttr(t: any): any;`,
        "/main.ts": `import { __boomAttr } from "test-macros";\n@__boomAttr\nexport class X { a = 1; }\n`,
      },
      "/main.ts"
    );
    expect(calls).toBe(1);
    expect(errorsOf(r).filter((m) => m.includes("kaboom"))).toHaveLength(1);
  });
});

// ---------------------------------------------------------------------------
// #7 arguments of inlined / specialised calls must be visited
// ---------------------------------------------------------------------------
describe("#7 macros inside arguments of an inlined instance call", () => {
  it("expands pipe() in the arguments of an inlined eqPoint.equals", () => {
    const r = run(
      {
        "/main.ts": `
          import { pipe } from "typesugar";
          interface Eq<A> { equals(a: A, b: A): boolean; }
          interface Point { x: number; y: number; }
          const eqPoint: Eq<Point> = { equals: (a: Point, b: Point) => a.x === b.x };
          const p1: Point = { x: 1, y: 2 };
          const f = (p: Point): Point => ({ x: p.x + 1, y: p.y });
          export const same = eqPoint.equals(pipe(p1, f), p1);
          export const other = pipe(1, (n: number) => n + 1);
        `,
      },
      "/main.ts"
    );
    expect(errorsOf(r)).toEqual([]);
    expect(r.code).not.toMatch(/\bpipe\(/);
    const out = execute(r.code);
    expect(out.same).toBe(false);
    expect(out.other).toBe(2);
  });
});

// ---------------------------------------------------------------------------
// #8 block-bodied arrows get implicit-param scope and tryTransform
// ---------------------------------------------------------------------------
describe("#8 block-bodied arrow with implicit params", () => {
  it("fills display(a) from the arrow's implicit parameter like the expression-bodied form", () => {
    const common = `
      import { implicit } from "typesugar";
      interface Show<A> { show(a: A): string; }
      declare function display<A>(a: A, S: Show<A> = implicit()): string;
    `;
    const block = run(
      {
        "/main.ts": `${common}
          export const f = <A,>(a: A, S: Show<A> = implicit()): string => { return display(a); };
        `,
      },
      "/main.ts"
    );
    const expr = run(
      {
        "/main.ts": `${common}
          export const f = <A,>(a: A, S: Show<A> = implicit()): string => display(a);
        `,
      },
      "/main.ts"
    );
    // Sanity: the expression-bodied form is the reference behaviour.
    expect(expr.code).toContain("display(a, S)");
    expect(errorsOf(block)).toEqual(errorsOf(expr));
    expect(block.code).toContain("display(a, S)");
  });
});

// ---------------------------------------------------------------------------
// #11 macro imports still referenced at runtime are kept
// ---------------------------------------------------------------------------
describe("#11 macro import cleanup keeps still-referenced specifiers", () => {
  it("keeps `pipe` imported when a 'use no typesugar' function still calls it", () => {
    const r = run(
      {
        "/main.ts": `
          import { pipe } from "typesugar";
          export const a = pipe(1, (x: number) => x + 1);
          export function raw() {
            "use no typesugar";
            return pipe(1, (x: number) => x * 2);
          }
        `,
      },
      "/main.ts"
    );
    expect(r.code).toMatch(/import\s*\{\s*pipe\s*\}\s*from\s*"typesugar"/);
  });

  it("keeps `pipe` imported when it is used as a value", () => {
    const r = run(
      {
        "/main.ts": `
          import { pipe } from "typesugar";
          export const a = pipe(1, (x: number) => x + 1);
          export const p = pipe;
        `,
      },
      "/main.ts"
    );
    expect(r.code).toMatch(/import\s*\{\s*pipe\s*\}\s*from\s*"typesugar"/);
  });

  it("still removes the import when every use was expanded", () => {
    const r = run(
      {
        "/main.ts": `
          import { pipe } from "typesugar";
          export const a = pipe(1, (x: number) => x + 1);
        `,
      },
      "/main.ts"
    );
    expect(r.code).not.toContain("typesugar");
  });
});

// ---------------------------------------------------------------------------
// #12 JSDoc-macro targets are visited
// ---------------------------------------------------------------------------
describe("#12 nested macros inside a /** @derive */ class", () => {
  it("expands pipe() inside the class body like the decorator form", () => {
    const r = run(
      {
        "/main.ts": `
          import { pipe } from "typesugar";
          /** @derive(Eq) */
          export class P {
            x = 1;
            f() { return pipe(1, (a: number) => a + 1); }
          }
        `,
      },
      "/main.ts"
    );
    expect(r.code).not.toMatch(/\bpipe\(1/);
  });
});

// ---------------------------------------------------------------------------
// #22 `changed` reflects rewrites that do not go through the tracker
// ---------------------------------------------------------------------------
describe("#22 transformCode().changed", () => {
  it("is true when an instance call was inlined", () => {
    const r = transformCode(
      `interface Eq<A> { equals(a: A, b: A): boolean; }
interface Point { x: number; y: number; }
const eqPoint: Eq<Point> = { equals: (a: Point, b: Point) => a.x === b.x };
const p1: Point = { x: 1, y: 2 };
export const same = eqPoint.equals(p1, p1);
`,
      { fileName: "/x/input22.ts" }
    );
    expect(r.code).not.toContain("eqPoint.equals(");
    expect(r.changed).toBe(true);
  });

  it("is false for a file with nothing to rewrite", () => {
    const r = transformCode(`export const x = 1;\n`, { fileName: "/x/plain22.ts" });
    expect(r.changed).toBe(false);
  });
});

// ---------------------------------------------------------------------------
// contracts #6 requires:/ensures: in unsupported positions must not be silent
// ---------------------------------------------------------------------------
describe("contracts #6 trigger labels outside function/method declarations", () => {
  const SYNTAX_MODULE = "__test-unsupported-trigger-label-marker";
  let calls = 0;
  beforeAll(() => {
    globalRegistry.register(
      defineAttributeMacro({
        name: "__testUnsupportedTrigger",
        module: "test-macros",
        validTargets: ["function", "method"],
        triggerLabels: ["__requires6"],
        syntaxModule: SYNTAX_MODULE,
        expand(_ctx, _dec, target) {
          calls++;
          return target;
        },
      })
    );
  });

  for (const [what, body] of [
    ["arrow function", `export const f = (x: number) => { __requires6: { x > 0; } return x; };`],
    [
      "function expression",
      `export const f = function (x: number) { __requires6: { x > 0; } return x; };`,
    ],
    ["constructor", `export class C { constructor(x: number) { __requires6: { x > 0; } } }`],
    ["accessor", `export class C { get v() { __requires6: { true; } return 1; } }`],
  ] as const) {
    it(`reports an error for a trigger label in a(n) ${what}`, () => {
      calls = 0;
      const r = run({ "/main.ts": `import "${SYNTAX_MODULE}";\n${body}\n` }, "/main.ts");
      const errs = errorsOf(r).filter((m) => m.includes("__requires6"));
      expect(errs).toHaveLength(1);
      expect(calls).toBe(0);
    });
  }

  it("still applies to a function declaration without an error", () => {
    calls = 0;
    const r = run(
      {
        "/main.ts": `import "${SYNTAX_MODULE}";\nexport function g(x: number) { __requires6: { x > 0; } return x; }\n`,
      },
      "/main.ts"
    );
    expect(errorsOf(r)).toEqual([]);
    expect(calls).toBe(1);
  });
});

// ---------------------------------------------------------------------------
// #17 bare `// @ts-no-typesugar` line opt-out
// ---------------------------------------------------------------------------
describe("#17 bare line opt-out", () => {
  // `it.fails`: this documents the open bug. The fix belongs in
  // packages/core/src/resolution-scope.ts (`hasInlineOptOut`, other owner);
  // when it lands this test starts failing -- flip it to `it`.
  it("leaves a call on a `// @ts-no-typesugar` line unexpanded", () => {
    const r = run(
      {
        "/main.ts": `
          import { pipe } from "typesugar";
          export const a = pipe(1, (x: number) => x + 1);
          export const b = pipe(2, (x: number) => x + 1); // @ts-no-typesugar
        `,
      },
      "/main.ts"
    );
    expect(r.code).toContain("pipe(2,");
  });
});

// ---------------------------------------------------------------------------
// Regression (orchestrator, std build): a receiver's own native method must
// never be redirected to an imported object's same-named member.
// ---------------------------------------------------------------------------
describe("native method vs imported object member", () => {
  it("leaves arr.map(f) alone when an imported instance has a compatible map(fa, f)", () => {
    const r = run(
      {
        // The in-memory lib is empty; give Array its native map.
        "/globals.d.ts": `interface Array<T> { length: number; map<U>(cb: (v: T) => U): U[]; }`,
        "/inst.ts": `
          export interface ParCombine<F> { map(fa: any, f: (a: any) => any): any; }
          export const parCombinePromise: ParCombine<unknown> = { map: (fa, f) => fa.then(f) };
        `,
        "/main.ts": `
          import { parCombinePromise } from "./inst";
          interface Step { name: string; effect: number; }
          export function build(bindSteps: Step[]) {
            const xs = [bindSteps.map((s) => s.effect)];
            return { xs, p: parCombinePromise };
          }
        `,
      },
      "/main.ts"
    );
    expect(r.code).toContain("bindSteps.map(");
    expect(r.code).not.toContain("parCombinePromise.map(");
  });
});

// ---------------------------------------------------------------------------
// A named import of a typeclass instance serves only receivers of the
// instance's own type (by identity). `number` is assignable to a numeric
// enum, and `n.show()` on `n: number` became `showColor.show(n)`.
// ---------------------------------------------------------------------------
describe("imported typeclass instance as an extension provider", () => {
  const files = (main: string) => ({
    "/inst.ts": `
      /** @typeclass */
      export interface Show<A> { show(a: A): string; }
      export enum Color { Red, Green }
      /** @impl Show<Color> */
      export const showColor: Show<Color> = { show: (c) => Color[c] };
    `,
    "/main.ts": main,
  });

  it("does not serve a number receiver from an instance for a numeric enum", () => {
    const r = run(
      files(`
        import { showColor } from "./inst";
        export function f(n: number) { return n.show(); }
      `),
      "/main.ts"
    );
    expect(r.code).not.toContain("showColor.show(n)");
  });

  it("still serves a receiver of the instance's own type", () => {
    const r = run(
      files(`
        import { Color, showColor } from "./inst";
        export function f(c: Color) { return c.show(); }
        export const g = Color.Red.show();
      `),
      "/main.ts"
    );
    expect(r.code).toContain("showColor.show(c)");
    expect(r.code).toContain("showColor.show(Color.Red)");
  });
});

// ---------------------------------------------------------------------------
// Method sugar reads a `@derive` tag's list, not its prose: a typeclass named
// in the description after the tag is not derived (the regex over the whole
// tag comment made `p.show()` a call on a `Point.Show` that never exists).
// ---------------------------------------------------------------------------
describe("method sugar and a @derive tag followed by prose", () => {
  it("does not treat a typeclass named in the prose as derived", () => {
    const r = run(
      {
        "/main.ts": `
          /** @typeclass */
          export interface Show<A> { show(a: A): string; }
          /**
           * @derive(Eq)
           * Points compare by value; Show them with toString.
           */
          export interface Point { x: number; }
          export function f(p: Point) { return p.show(); }
        `,
      },
      "/main.ts"
    );
    expect(r.code).not.toContain("Point.Show");
  });

  it("still treats a typeclass in the list as derived", () => {
    const r = run(
      {
        "/main.ts": `
          /** @typeclass */
          export interface Show<A> { show(a: A): string; }
          /**
           * @derive Eq, Show
           * Points compare by value.
           */
          export interface Point { x: number; }
          export function f(p: Point) { return p.show(); }
        `,
      },
      "/main.ts"
    );
    expect(r.code).toContain("Point.Show.show(p)");
  });
});

// ---------------------------------------------------------------------------
// A d.ts bundler renames a clashing declaration (`interface Read$1`,
// `export { Read$1 as Read }`, as in @typesugar/sql's dist): the typeclass
// is still `Read`, so `summon<Read<User>>()` finds the `@impl Read<User>`.
// It was TS9001 "No instance found for `Read$1<User>`" for every consumer of
// the published package.
// ---------------------------------------------------------------------------
describe("typeclass declared under a bundler-renamed name in a .d.ts", () => {
  it("summon resolves the instance by the exported name", () => {
    const r = run(
      {
        "/lib.d.ts": `
          interface Read$1<A> { read(row: unknown): A; }
          declare const Read$1: { make<A>(f: (row: unknown) => A): Read$1<A> };
          export { Read$1 as Read };
        `,
        "/main.ts": `
          import { summon } from "typesugar";
          import { Read } from "./lib";
          interface User { id: number; }
          /** @impl Read<User> */
          export const readUser: Read<User> = { read: (row) => row as User };
          export const r = summon<Read<User>>();
        `,
      },
      "/main.ts"
    );
    expect(errorsOf(r)).toEqual([]);
    expect(r.code).toContain("export const r = readUser;");
  });
});

// ---------------------------------------------------------------------------
// Attribute macro returning several statements: every one is visited
// ---------------------------------------------------------------------------
describe("attribute macro results after the first are visited", () => {
  beforeAll(() => {
    globalRegistry.register(
      defineExpressionMacro({
        name: "__twiceInner",
        module: "test-macros",
        expand(ctx: MacroContext, _call, args) {
          return ctx.factory.createArrayLiteralExpression([args[0], args[0]]);
        },
      })
    );
    globalRegistry.register(
      defineAttributeMacro({
        name: "__emitArgAfter",
        module: "test-macros",
        validTargets: ["class"],
        expand(ctx, decorator, target, args) {
          // Second statement carries the decorator's (real) argument, which
          // itself is an expression-macro call.
          void decorator;
          return [
            target,
            ctx.factory.createVariableStatement(
              [ctx.factory.createModifier(ts.SyntaxKind.ExportKeyword)],
              ctx.factory.createVariableDeclarationList(
                [ctx.factory.createVariableDeclaration("after", undefined, undefined, args[0])],
                ts.NodeFlags.Const
              )
            ),
          ];
        },
      })
    );
  });

  it("expands a macro inside result.slice(1)", () => {
    const r = run(
      {
        "/node_modules/test-macros/index.d.ts": [
          "export declare function __twiceInner(...a: any[]): any;",
          "export declare function __emitArgAfter(...a: any[]): any;",
        ].join("\n"),
        "/main.ts": `
          import { __twiceInner, __emitArgAfter } from "test-macros";
          @__emitArgAfter(__twiceInner(3))
          export class W { a = 1; }
        `,
      },
      "/main.ts"
    );
    expect(r.code).toContain("after = [3, 3]");
    expect(r.code).not.toContain("__twiceInner(3)");
  });
});

// ---------------------------------------------------------------------------
// Field / accessor / parameter attribute macros: the expanded decorator is
// removed (updateNodeDecorators handles those kinds), so it never re-expands.
// ---------------------------------------------------------------------------
describe("member and parameter attribute macros", () => {
  const calls: string[] = [];
  beforeAll(() => {
    globalRegistry.register(
      defineAttributeMacro({
        name: "__memberNoop",
        module: "test-macros",
        validTargets: ["property", "accessor", "parameter", "method"],
        expand(_ctx, _dec, target) {
          calls.push(ts.SyntaxKind[target.kind]);
          return target; // returned as-is: the engine must strip the decorator
        },
      })
    );
  });

  it("strips the decorator from a property, accessor and parameter and expands once each", () => {
    calls.length = 0;
    const r = run(
      {
        "/node_modules/test-macros/index.d.ts":
          "export declare function __memberNoop(...a: any[]): any;",
        "/main.ts": `
          import { __memberNoop } from "test-macros";
          export class V {
            @__memberNoop x = 1;
            @__memberNoop get y() { return 2; }
            m(@__memberNoop p: number) { return p; }
          }
        `,
      },
      "/main.ts"
    );
    expect(r.code).not.toContain("@__memberNoop");
    expect(calls.sort()).toEqual(["GetAccessor", "Parameter", "PropertyDeclaration"]);
  });
});

// ---------------------------------------------------------------------------
// Decorator on a `const` (the documented `@layer(Svc) const x = ...` form):
// the attribute macro receives the VariableDeclaration and its result
// replaces it inside the statement.
// ---------------------------------------------------------------------------
describe("attribute macro on a const declaration", () => {
  const seen: string[] = [];
  beforeAll(() => {
    globalRegistry.register(
      defineAttributeMacro({
        name: "__wrapConst",
        module: "test-macros",
        validTargets: ["property"],
        expand(ctx, _dec, target) {
          seen.push(ts.SyntaxKind[target.kind]);
          if (!ts.isVariableDeclaration(target) || !target.initializer) return target;
          return ctx.factory.createVariableDeclaration(
            target.name,
            undefined,
            undefined,
            ctx.factory.createArrayLiteralExpression([target.initializer])
          );
        },
      })
    );
  });

  it("expands `@macro const x = ...` and removes the decorator", () => {
    seen.length = 0;
    const r = run(
      {
        "/node_modules/test-macros/index.d.ts":
          "export declare function __wrapConst(...a: any[]): any;",
        "/main.ts": `
          import { __wrapConst } from "test-macros";
          // @ts-ignore -- decorators are not valid here (typesugar handles them)
          @__wrapConst
          export const v = 1;
        `,
      },
      "/main.ts"
    );
    expect(seen).toEqual(["VariableDeclaration"]);
    expect(r.code).not.toContain("@__wrapConst");
    expect(r.code).toMatch(/export const v = \[1\]/);
  });
});
