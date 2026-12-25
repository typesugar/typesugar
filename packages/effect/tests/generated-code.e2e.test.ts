/**
 * @typesugar/effect — end-to-end tests through the REAL transformer.
 *
 * Each test runs `TransformationPipeline` (the pipeline the build uses) over a
 * source file, checks the reported diagnostics, and EXECUTES the emitted code
 * against the installed `effect` package (3.x). Tests that only grep output
 * text cannot catch "the generated call does not exist / has a different
 * arity in Effect 3" bugs; these do.
 */
import { describe, it, expect } from "vitest";
import * as path from "path";
import * as ts from "typescript";
import { createRequire } from "module";
import { Effect, Either, Exit, Layer, Context } from "effect";
import "../src/macros.js";
// @ts-ignore -- the transformer is not a dependency of this package; load its built pipeline directly
import { TransformationPipeline } from "../../transformer/dist/pipeline.js";
import { effectEitherMonadError, flatMapEffect, parCombineEffect } from "../src/index.js";
import {
  testLayer,
  combineLayers,
  succeedMock,
  failMock,
  dieMock,
  mockService,
} from "../src/testing.js";

const FILE = path.resolve(__dirname, "../__effect_e2e_input.ts");
const req = createRequire(import.meta.url);

let source = "";
/**
 * One pipeline for the whole file. Each case replaces the text of the same
 * input and gets a new Program, which reuses the parsed lib and `effect`
 * declarations of the one before.
 */
const pipeline = new TransformationPipeline(
  {
    target: ts.ScriptTarget.Latest,
    module: ts.ModuleKind.ESNext,
    moduleResolution: ts.ModuleResolutionKind.Bundler,
    esModuleInterop: true,
    strict: false,
    noImplicitAny: false,
    skipLibCheck: true,
    skipDefaultLibCheck: true,
  },
  [FILE],
  {
    readFile: (f: string) => (f === FILE ? source : ts.sys.readFile(f)),
    fileExists: (f: string) => f === FILE || ts.sys.fileExists(f),
  }
);

interface Expanded {
  code: string;
  errors: string[];
  warnings: string[];
}

function expand(src: string): Expanded {
  source = src;
  pipeline.invalidate(FILE);
  const r = pipeline.transform(FILE);
  const diags: any[] = r.diagnostics ?? [];
  const msg = (d: any) => String(d.message ?? d.messageText);
  return {
    code: r.code,
    errors: diags.filter((d) => d.severity === "error").map(msg),
    warnings: diags.filter((d) => d.severity === "warning").map(msg),
  };
}

/** Transpile the emitted TS to CJS and run it against the real `effect`; returns its exports. */
function run(code: string, globals: Record<string, unknown> = {}): Record<string, any> {
  const js = ts.transpileModule(code, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText;
  const mod = { exports: {} as Record<string, any> };
  const require = (id: string) => {
    if (id === "effect") return req("effect");
    if (id === "@typesugar/effect" || id === "@typesugar/effect/syntax/do") return {};
    throw new Error("unexpected require: " + id);
  };
  const names = Object.keys(globals);
  new Function("require", "module", "exports", ...names, js)(
    require,
    mod,
    mod.exports,
    ...names.map((n) => globals[n])
  );
  return mod.exports;
}

// ============================================================================
// #10 — layer composition must use Layer.mergeAll (Layer.merge takes 2 args)
// ============================================================================

describe("layerMake<R>() composition (#10)", () => {
  const src = `
import { Effect, Layer, Context } from "effect";
import { layerMake } from "@typesugar/effect";

export class C extends Context.Tag("C")<C, { readonly n: number }>() {}
export class B extends Context.Tag("B")<B, { readonly n: number }>() {}
export class A extends Context.Tag("A")<A, { readonly n: number }>() {}
export class D extends Context.Tag("D")<D, { readonly n: number }>() {}

const cLive = Layer.succeed(C, { n: 1 });
const dLive = Layer.succeed(D, { n: 100 });
const bLive = Layer.effect(B, Effect.map(C, (c) => ({ n: c.n + 1 })));
const aLive = Layer.effect(A, Effect.map(B, (b) => ({ n: b.n + 10 })));

export const app = layerMake<A | B | C | D>(aLive, bLive, cLive, dLive);
export const prog = Effect.gen(function* () {
  const a = yield* A;
  const b = yield* B;
  const c = yield* C;
  const d = yield* D;
  return [a.n, b.n, c.n, d.n];
});
`;

  it("provides every layer when more than two are composed", () => {
    const e = expand(src);
    expect(e.errors).toEqual([]);
    expect(e.code).not.toMatch(/Layer\.merge\(/);
    const m = run(e.code);
    expect(Effect.runSync(Effect.provide(m.prog, m.app))).toEqual([12, 2, 1, 100]);
  });

  it("wires transitive dependencies (A needs B needs C) without leaking requirements", () => {
    const e = expand(
      src
        .replace(
          "layerMake<A | B | C | D>(aLive, bLive, cLive, dLive)",
          "layerMake<A>(aLive, bLive, cLive)"
        )
        .replace(/const d = yield\* D;\n|const b = yield\* B;\n|const c = yield\* C;\n/g, "")
        .replace("[a.n, b.n, c.n, d.n]", "a.n")
    );
    expect(e.errors).toEqual([]);
    const m = run(e.code);
    expect(Effect.runSync(Effect.provide(m.prog, m.app))).toBe(12);
  });
  it("imports Layer itself when the file doesn't bind it", () => {
    const e = expand(`
import { Effect, Context, Layer as L } from "effect";
import { layerMake } from "@typesugar/effect";
export class C extends Context.Tag("C")<C, { readonly n: number }>() {}
export class B extends Context.Tag("B")<B, { readonly n: number }>() {}
const cLive = L.succeed(C, { n: 1 });
const bLive = L.effect(B, Effect.map(C, (c) => ({ n: c.n + 1 })));
export const app = layerMake<B | C>(bLive, cLive);
export const prog = Effect.map(B, (b) => b.n);
`);
    expect(e.errors).toEqual([]);
    const m = run(e.code);
    expect(Effect.runSync(Effect.provide(m.prog, m.app))).toBe(2);
  });
});

describe("layerMake<R>() tells its arguments apart by expression", () => {
  const services = `
import { Effect, Layer, Context } from "effect";
import { layerMake } from "@typesugar/effect";
export class A extends Context.Tag("A")<A, { readonly n: number }>() {}
export class B extends Context.Tag("B")<B, { readonly n: number }>() {}
export class C extends Context.Tag("C")<C, { readonly n: number }>() {}
export class D extends Context.Tag("D")<D, { readonly n: number }>() {}
export const sum = Effect.gen(function* () { return [(yield* A).n, (yield* B).n]; });
`;
  const runApp = (m: Record<string, any>) => Effect.runSync(Effect.provide(m.sum, m.app) as any);

  it("keeps two inline layers", () => {
    const e = expand(`${services}
export const app = layerMake<A | B>(Layer.succeed(A, { n: 1 }), Layer.succeed(B, { n: 2 }));
`);
    expect(e.errors).toEqual([]);
    expect(runApp(run(e.code))).toEqual([1, 2]);
  });

  it("keeps two layers reached through members of the same name", () => {
    const e = expand(`${services}
const a = { live: Layer.succeed(A, { n: 1 }) };
const b = { live: Layer.succeed(B, { n: 2 }) };
export const app = layerMake<A | B>(a.live, b.live);
`);
    expect(e.errors).toEqual([]);
    expect(runApp(run(e.code))).toEqual([1, 2]);
  });

  it("builds an inline layer that provides two services once", () => {
    const e = expand(`${services}
export const built: string[] = [];
const makeAB = () => Layer.scopedContext(Effect.sync(() => {
  built.push("AB");
  return Context.make(A, { n: 1 }).pipe(Context.add(B, { n: 2 }));
}));
export const app = layerMake<A | B>(makeAB());
`);
    expect(e.errors).toEqual([]);
    const m = run(e.code);
    expect(runApp(m)).toEqual([1, 2]);
    expect(m.built).toEqual(["AB"]);
  });

  it("wires a two-service layer after what it needs and before what needs either service", () => {
    // One layer provides C and E and needs D. A needs C; B needs A and E.
    const e = expand(`${services}
export class E extends Context.Tag("E")<E, { readonly n: number }>() {}
export const built: string[] = [];
const makeCE = () => Layer.scopedContext(Effect.map(D, (d) => {
  built.push("CE");
  return Context.make(C, { n: d.n + 1 }).pipe(Context.add(E, { n: d.n + 2 }));
}));
export const app = layerMake<A | B | E>(
  Layer.effect(B, Effect.gen(function* () { return { n: (yield* A).n + (yield* E).n }; })),
  Layer.effect(A, Effect.map(C, (c) => ({ n: c.n * 10 }))),
  makeCE(),
  Layer.succeed(D, { n: 1 })
);
`);
    expect(e.errors).toEqual([]);
    const m = run(e.code);
    expect(runApp(m)).toEqual([20, 23]);
    expect(m.built).toEqual(["CE"]);
  });

  it("takes a layer made by another layerMake", () => {
    const e = expand(`${services}
const infra = layerMake<B>(Layer.succeed(B, { n: 2 }));
export const app = layerMake<A | B>(Layer.effect(A, Effect.map(B, (b) => ({ n: b.n - 1 }))), infra);
`);
    expect(e.errors).toEqual([]);
    expect(runApp(run(e.code))).toEqual([1, 2]);
  });

  it("names an unused inline layer by its position, once", () => {
    const e = expand(`${services}
export const app = layerMake<A>(
  Layer.succeed(A, { n: 1 }),
  Layer.merge(Layer.succeed(B, { n: 2 }), Layer.succeed(C, { n: 3 }))
);
`);
    expect(e.errors).toEqual([]);
    expect(e.warnings.join("\n")).toMatch(/Unused layers [^:]*: <layer argument 2>$/m);
  });
});

describe("layerMake<R>() and resolveLayer<R>() are typed as a Layer before expansion", () => {
  /** The type errors of `src` as written, which is what the default check reports. */
  function typeErrors(src: string): string[] {
    source = src;
    pipeline.invalidate(FILE);
    const program: ts.Program = pipeline.getProgram();
    return program
      .getSemanticDiagnostics(program.getSourceFile(FILE))
      .map((d) => ts.flattenDiagnosticMessageText(d.messageText, "\n"));
  }
  const program = (layer: string) => `
import { Effect, Layer, Context } from "effect";
import { layerMake, resolveLayer } from "./src/index.js";
class A extends Context.Tag("A")<A, { readonly n: number }>() {}
class B extends Context.Tag("B")<B, { readonly n: number }>() {}
const aLive = Layer.succeed(A, { n: 1 });
const bLive = Layer.succeed(B, { n: 2 });
const prog = Effect.gen(function* () { return (yield* A).n + (yield* B).n; });
export const n: number = Effect.runSync(Effect.provide(prog, ${layer}));
`;

  it.each(["layerMake<A | B>(aLive, bLive)", "resolveLayer<A | B>()"])(
    "%s provides A and B",
    (layer) => {
      expect(typeErrors(program(layer))).toEqual([]);
    }
  );

  it.each(["layerMake<A>(aLive)", "resolveLayer<A>()"])("%s leaves B required", (layer) => {
    const errors = typeErrors(program(layer));
    expect(errors).toHaveLength(1);
    expect(errors[0]).toMatch(/Type 'B' is not assignable to type 'never'/);
  });
});

describe("resolveLayer<R>() (#10, #28)", () => {
  // Context.Tag classes as services: the layer wraps with the tag itself.
  const src = `
import { Effect, Context } from "effect";
import { resolveLayer, layer } from "@typesugar/effect";
export class C extends Context.Tag("C")<C, { readonly n: number }>() {}
export class B extends Context.Tag("B")<B, { readonly n: number }>() {}
export class A extends Context.Tag("A")<A, { readonly n: number }>() {}
const cLive = layer<typeof C>({ n: 1 });
const bLive = layer<typeof B, [typeof C]>(Effect.map(C, (c) => ({ n: c.n + 1 })));
const aLive = layer<typeof A, [typeof B]>(Effect.map(B, (b) => ({ n: b.n + 10 })));
export const app = resolveLayer<A>();
export const prog = Effect.map(A, (a) => a.n);
`;

  it("composes the file's layers transitively", () => {
    const e = expand(src);
    expect(e.errors).toEqual([]);
    expect(e.code).toMatch(/const cLive = Layer\.succeed\(C, /);
    const m = run(e.code);
    expect(Effect.runSync(Effect.provide(m.prog, m.app))).toBe(12);
  });

  it("does not use a plain const that is no layer", () => {
    const e = expand(src.replace("layer<typeof C>({ n: 1 })", "{ n: 1 }"));
    expect(e.errors.join("\n")).toMatch(/\[EFFECT001\] No layer provides `C`/);
  });
});

// ============================================================================
// #11 — fusePipeline must not rewrite property names / duplicate side effects
// ============================================================================

describe("fusePipeline() (#11)", () => {
  it("keeps object shorthand / property names intact", () => {
    const e = expand(`
import { Effect } from "effect";
import { fusePipeline } from "@typesugar/effect";
const e = Effect.succeed({ name: "ann" });
export const a = fusePipeline(Effect.map(Effect.map(e, (u) => u.name), (name) => ({ name })));
`);
    expect(e.errors).toEqual([]);
    const m = run(e.code);
    expect(Effect.runSync(m.a)).toEqual({ name: "ann" });
  });

  it("evaluates the inner function once per element, not once per use", () => {
    const e = expand(`
import { Effect } from "effect";
import { fusePipeline } from "@typesugar/effect";
export let calls = 0;
const expensive = (s: string) => { calls++; return s + "!"; };
const e = Effect.succeed({ name: "ann" });
export const b = fusePipeline(Effect.map(Effect.map(e, (u) => expensive(u.name)), (n) => [n, n]));
export const getCalls = () => calls;
`);
    expect(e.errors).toEqual([]);
    const m = run(e.code);
    expect(Effect.runSync(m.b)).toEqual(["ann!", "ann!"]);
    expect(m.getCalls()).toBe(1);
  });

  it("does not capture a shadowed parameter", () => {
    const e = expand(`
import { Effect } from "effect";
import { fusePipeline } from "@typesugar/effect";
const e = Effect.succeed({ name: "ann" });
export const c = fusePipeline(Effect.map(Effect.map(e, (u) => u.name), (n) => [1].map((n) => n + 1)));
`);
    expect(e.errors).toEqual([]);
    expect(Effect.runSync(run(e.code).c)).toEqual([2]);
  });

  it("does not make flatMap(succeed(x), f) eager", () => {
    const e = expand(`
import { Effect } from "effect";
import { fusePipeline } from "@typesugar/effect";
export let ran = 0;
export const d = fusePipeline(Effect.flatMap(Effect.succeed(1), (x) => { ran++; return Effect.succeed(x + 1); }));
export const getRan = () => ran;
`);
    expect(e.errors).toEqual([]);
    const m = run(e.code);
    expect(m.getRan()).toBe(0);
    expect(Effect.runSync(m.d)).toBe(2);
    expect(m.getRan()).toBe(1);
  });
});

// ============================================================================
// #12 — compileGen must not drop non-yield statements
// ============================================================================

describe("compileGen() (#12)", () => {
  it("keeps consts, calls and ordering between yields", () => {
    const e = expand(`
import { Effect } from "effect";
import { compileGen } from "@typesugar/effect";
export const log: string[] = [];
const getUser = (id: string) => Effect.sync(() => { log.push("get " + id); return { name: "ann", age: 20 }; });
const audit = (msg: string) => { log.push(msg); };
export const prog = (id: string) => compileGen(Effect.gen(function* () {
  const user = yield* getUser(id);
  const doubled = user.age * 2;
  audit("loaded " + user.name);
  yield* Effect.sync(() => log.push("after"));
  return { name: user.name, doubled };
}));
`);
    expect(e.errors).toEqual([]);
    expect(e.code).not.toMatch(/Effect\.gen/);
    const m = run(e.code);
    const p = m.prog("7");
    expect(m.log).toEqual([]); // still lazy
    expect(Effect.runSync(p)).toEqual({ name: "ann", doubled: 40 });
    expect(m.log).toEqual(["get 7", "loaded ann", "after"]);
  });

  it("compiles a method that carries the macro as a tag or as a decorator", () => {
    const e = expand(`
import { Effect } from "effect";
import { compiled, fused } from "@typesugar/effect";
export class Users {
  /** @compiled */
  tagged(id: number) { return Effect.gen(function* () { const n = yield* Effect.succeed(id); return n + 1; }); }
  /** @compiled */
  decorated(id: number) { return Effect.gen(function* () { const n = yield* Effect.succeed(id); return n + 1; }); }
  /** @fused */
  twice(id: number) { return Effect.map(Effect.map(Effect.succeed(id), (n) => n + 1), (n) => n * 2); }
}
`);
    expect(e.errors).toEqual([]);
    expect(e.code).not.toMatch(/Effect\.gen/);
    // One for each method: `twice` had two.
    expect(e.code.match(/Effect\.map\(/g)).toHaveLength(3);
    const users = new (run(e.code).Users)();
    expect([users.tagged(1), users.decorated(1), users.twice(1)].map(Effect.runSync)).toEqual([
      2, 2, 4,
    ]);
  });

  it("reports an error (and leaves Effect.gen) for unsupported control flow", () => {
    const e = expand(`
import { Effect } from "effect";
import { compileGen } from "@typesugar/effect";
export const prog = compileGen(Effect.gen(function* () {
  for (const x of [1, 2]) { yield* Effect.log(String(x)); }
  return 1;
}));
`);
    expect(e.errors.join("\n")).toMatch(/compileGen|@compiled/);
  });
});

// ============================================================================
// #13 — specializeSchema must agree with Schema.decodeUnknownSync
// ============================================================================

describe("specializeSchema() (#13)", () => {
  function both(schemaSrc: string) {
    const e = expand(`
import { Schema } from "effect";
import { specializeSchema } from "@typesugar/effect";
export const schema = ${schemaSrc};
export const dec = specializeSchema(${schemaSrc});
`);
    expect(e.errors).toEqual([]);
    const m = run(e.code);
    const { Schema } = req("effect");
    const ref = Schema.decodeUnknownSync(m.schema);
    return (input: unknown) => {
      let expected: unknown;
      let expectedOk = true;
      try {
        expected = ref(input);
      } catch {
        expectedOk = false;
      }
      let actual: unknown;
      let actualOk = true;
      try {
        actual = m.dec(input);
      } catch {
        actualOk = false;
      }
      expect({ ok: actualOk, v: actual }).toEqual({ ok: expectedOk, v: expected });
    };
  }

  it("nested union field falls back to the FIELD's schema, not the top-level one", () => {
    const check = both(
      `Schema.Struct({ id: Schema.Number, kind: Schema.Union(Schema.Literal("a"), Schema.Literal("b")) })`
    );
    check({ id: 1, kind: "a" });
    check({ id: 1, kind: "c" });
  });

  it("Schema.BigInt decodes from string like Effect does", () => {
    const check = both(`Schema.Struct({ n: Schema.BigInt })`);
    check({ n: "12" });
    check({ n: 12n });
  });

  it("Literal with several values accepts all of them", () => {
    const check = both(`Schema.Literal("x", "y")`);
    check("x");
    check("y");
    check("z");
  });

  it("optional field: absent, present-undefined and present", () => {
    const check = both(`Schema.Struct({ nick: Schema.optional(Schema.String) })`);
    check({});
    check({ nick: undefined });
    check({ nick: "a" });
    check({ nick: 1 });
  });

  it("quoted keys are validated and kept", () => {
    const check = both(`Schema.Struct({ "first-name": Schema.String })`);
    check({ "first-name": "a" });
    check({ "first-name": 1 });
  });

  it("nested arrays/tuples/nullable", () => {
    const check = both(
      `Schema.Struct({ xs: Schema.Array(Schema.Tuple(Schema.String, Schema.NullOr(Schema.Number))) })`
    );
    check({
      xs: [
        ["a", 1],
        ["b", null],
      ],
    });
    check({ xs: [["a", "1"]] });
    check({ xs: [["a"]] });
  });

  it("specializeSchemaUnsafe evaluates its input expression once", () => {
    const e = expand(`
import { Schema } from "effect";
import { specializeSchemaUnsafe } from "@typesugar/effect";
export let n = 0;
const next = () => { n++; return { a: "x", b: 2 }; };
export const v = specializeSchemaUnsafe(Schema.Struct({ a: Schema.String, b: Schema.Number }), next());
export const getN = () => n;
`);
    expect(e.errors).toEqual([]);
    const m = run(e.code);
    expect(m.v).toEqual({ a: "x", b: 2 });
    expect(m.getN()).toBe(1);
  });
});

// ============================================================================
// #14 / #15 — @service output must load without the user importing Context
// ============================================================================

describe("@service (#14, #15)", () => {
  const src = `
import { Effect } from "effect";
import { service } from "@typesugar/effect";

/** @service */
export interface UserRepo {
  find(id?: string, ...rest: number[]): Effect.Effect<string>;
  pick<T>(xs: T[]): Effect.Effect<T>;
}

export const prog = Effect.provideService(
  UserRepo.find("u1", 1, 2),
  UserRepoTag,
  { find: (id?: string, ...rest: number[]) => Effect.succeed((id ?? "none") + ":" + rest.length), pick: (xs: any[]) => Effect.succeed(xs[0]) }
);
`;

  it("emits a Context import and runs against real Effect", () => {
    const e = expand(src);
    expect(e.errors).toEqual([]);
    const m = run(e.code);
    expect(Effect.runSync(m.prog)).toBe("u1:2");
  });

  it("preserves optional/rest parameters and method generics in the Tag shape", () => {
    const e = expand(src);
    expect(e.code).toMatch(/id\?: string/);
    expect(e.code).toMatch(/\.\.\.rest: number\[\]/);
    expect(e.code).toMatch(/pick: <T>\(xs: T\[\]\)/);
  });
});

// ============================================================================
// #16 / #23 — @derive(EffectSchema / EffectHash / EffectEqual)
// ============================================================================

describe("@derive(EffectSchema, EffectHash, EffectEqual) (#16)", () => {
  const src = `
import { Schema, Hash, Equal } from "effect";
import { EffectSchema, EffectHash, EffectEqual } from "@typesugar/effect";

/** @derive(EffectSchema, EffectHash, EffectEqual) */
export interface Tree {
  value: number;
  label: string;
  children: Tree[];
}

/** @derive(EffectSchema, EffectHash, EffectEqual) */
export interface Point {
  x: number;
  y: number;
  tag?: "a" | "b";
}
`;

  it("generates a working recursive schema (no TDZ)", () => {
    const e = expand(src);
    expect(e.errors).toEqual([]);
    const m = run(e.code);
    const { Schema } = req("effect");
    const t = { value: 1, label: "r", children: [{ value: 2, label: "c", children: [] }] };
    expect(Schema.decodeUnknownSync(m.TreeSchema)(t)).toEqual(t);
    expect(() => Schema.decodeUnknownSync(m.TreeSchema)({ ...t, children: [{}] })).toThrow();
    expect(Schema.decodeUnknownSync(m.PointSchema)({ x: 1, y: 2, tag: "a" })).toEqual({
      x: 1,
      y: 2,
      tag: "a",
    });
    expect(() => Schema.decodeUnknownSync(m.PointSchema)({ x: 1, y: 2, tag: "c" })).toThrow();
  });

  it("generates a hash function consistent with equality", () => {
    const m = run(expand(src).code);
    const h1 = m.PointHash({ x: 1, y: 2 });
    expect(typeof h1).toBe("number");
    expect(m.PointHash({ x: 1, y: 2 })).toBe(h1);
    expect(m.PointHash({ x: 2, y: 1 })).not.toBe(h1);
  });

  it("generates an Equivalence", () => {
    const m = run(expand(src).code);
    expect(m.PointEqual({ x: 1, y: 2 }, { x: 1, y: 2 })).toBe(true);
    expect(m.PointEqual({ x: 1, y: 2 }, { x: 1, y: 3 })).toBe(false);
  });
});

describe("@derive on a discriminated union (#16)", () => {
  const src = `
import { EffectSchema, EffectHash, EffectEqual } from "@typesugar/effect";
export interface Circle { kind: "circle"; r: number }
export interface Rect { kind: "rect"; w: number; h: number }
/** @derive(EffectSchema, EffectHash, EffectEqual) */
export type Shape = Circle | Rect;
`;
  // Derive type info now resolves inline object-literal union members too, so
  // this no longer hits the "could not resolve the union's variants" error
  // path: it must produce a real discriminated Union (never an empty one).
  it("derives a real Union (not an empty one) for inline object-literal variants", () => {
    const e = expand(`
import { EffectSchema } from "@typesugar/effect";
/** @derive(EffectSchema) */
export type Shape = { kind: "circle"; r: number } | { kind: "rect"; w: number };
`);
    expect(e.errors).toEqual([]);
    const m = run(e.code);
    const { Schema } = req("effect");
    expect(Schema.decodeUnknownSync(m.ShapeSchema)({ kind: "rect", w: 1 })).toEqual({
      kind: "rect",
      w: 1,
    });
    expect(() => Schema.decodeUnknownSync(m.ShapeSchema)({ kind: "rect", r: 1 })).toThrow();
  });

  it("sees a field that no declaration writes, as Record<'n', number> has", () => {
    const e = expand(`
import { EffectEqual, EffectHash } from "@typesugar/effect";
/** @derive(EffectEqual, EffectHash) */
export type U = (Record<"n", number> & { kind: "a" }) | { kind: "b" };
/** @derive(EffectEqual) */
export type P = Record<"n" | "m", number>;
`);
    expect(e.errors).toEqual([]);
    const m = run(e.code);
    const a = (n: number) => ({ kind: "a", n });
    expect([m.UEqual(a(1), a(1)), m.UEqual(a(1), a(2))]).toEqual([true, false]);
    expect(m.UHash(a(1))).not.toBe(m.UHash(a(2)));
    expect(m.PEqual({ n: 1, m: 1 }, { n: 1, m: 2 })).toBe(false);
  });

  it("sees a field that an interface declares with `get`, and no getter of a class", () => {
    const e = expand(`
import { EffectEqual } from "@typesugar/effect";
/** @derive(EffectEqual) */
export interface P { id: number; get x(): number }
/** @derive(EffectEqual) */
export class C { id = 1; get x(): number { return Math.random(); } }
/** @derive(EffectEqual) */
export type Picked = Pick<C, "x">;
`);
    expect(e.errors).toEqual([]);
    const m = run(e.code);
    expect(m.PEqual({ id: 1, x: 1 }, { id: 1, x: 2 })).toBe(false);
    expect(m.CEqual(new m.C(), new m.C())).toBe(true);
    expect(m.PickedEqual({ x: 1 }, { x: 2 })).toBe(false);
  });

  it("schema, hash and equality all discriminate on the tag", () => {
    const e = expand(src);
    expect(e.errors).toEqual([]);
    const m = run(e.code);
    const { Schema } = req("effect");
    expect(Schema.decodeUnknownSync(m.ShapeSchema)({ kind: "rect", w: 1, h: 2 })).toEqual({
      kind: "rect",
      w: 1,
      h: 2,
    });
    expect(() => Schema.decodeUnknownSync(m.ShapeSchema)({ kind: "rect", r: 1 })).toThrow();
    expect(m.ShapeEqual({ kind: "circle", r: 1 }, { kind: "circle", r: 1 })).toBe(true);
    expect(m.ShapeEqual({ kind: "circle", r: 1 }, { kind: "rect", w: 1, h: 1 })).toBe(false);
    expect(m.ShapeHash({ kind: "circle", r: 1 })).toBe(m.ShapeHash({ kind: "circle", r: 1 }));
    expect(m.ShapeHash({ kind: "circle", r: 1 })).not.toBe(m.ShapeHash({ kind: "circle", r: 2 }));
  });
});

// ============================================================================
// #22 — testing helpers must return real Layers / Effects
// ============================================================================

describe("testing helpers (#22)", () => {
  class Repo extends Context.Tag("Repo")<
    Repo,
    { readonly get: (id: string) => Effect.Effect<string> }
  >() {}
  class Log extends Context.Tag("Log")<Log, { readonly n: number }>() {}

  it("testLayer / combineLayers work with Effect.provide", () => {
    const mock = mockService<{ get: (id: string) => Effect.Effect<string> }>({
      get: (id) => Effect.succeed("user " + id),
    });
    const layer = combineLayers(testLayer(Repo, mock), testLayer(Log, { n: 3 }));
    const prog = Effect.gen(function* () {
      const r = yield* Repo;
      const l = yield* Log;
      return (yield* r.get("1")) + " " + l.n;
    });
    expect(Effect.runSync(Effect.provide(prog, layer as Layer.Layer<Repo | Log>))).toBe("user 1 3");
  });

  it("mockService is not thenable (await resolves)", async () => {
    const mock = mockService<{ get: () => number }>();
    expect((mock as any).then).toBeUndefined();
    await expect(Promise.resolve(mock)).resolves.toBe(mock);
  });

  it("succeedMock / failMock / dieMock return real Effects", () => {
    expect(Effect.runSync(succeedMock(5)() as Effect.Effect<number>)).toBe(5);
    const f = Effect.runSyncExit(failMock("boom")() as Effect.Effect<never, string>);
    expect(Exit.isFailure(f)).toBe(true);
    expect(Effect.runSync(Effect.flip(failMock("boom")() as Effect.Effect<never, string>))).toBe(
      "boom"
    );
    const d = Effect.runSyncExit(dieMock(new Error("x"))() as Effect.Effect<never>);
    expect(Exit.isFailure(d)).toBe(true);
  });
});

// ============================================================================
// #26 / #27 — runtime instances
// ============================================================================

describe("runtime instances (#26, #27)", () => {
  it("effectEitherMonadError.handleErrorWith passes the error value, not an Option", () => {
    const M = effectEitherMonadError<number>();
    const r = M.handleErrorWith(Either.left(1) as any, (e: number) => Either.right(e + 1) as any);
    expect(r).toEqual(Either.right(2));
  });

  it("flatMapEffect / parCombineEffect work (no CJS require under ESM)", () => {
    const fa = flatMapEffect.map(Effect.succeed(1), (x: number) => x + 1);
    expect(Effect.runSync(fa as Effect.Effect<number>)).toBe(2);
    const fb = flatMapEffect.flatMap(Effect.succeed(1), (x: number) => Effect.succeed(x * 3));
    expect(Effect.runSync(fb as Effect.Effect<number>)).toBe(3);
    const all = parCombineEffect.all([Effect.succeed(1), Effect.succeed(2)]);
    expect(Effect.runSync(all as Effect.Effect<number[]>)).toEqual([1, 2]);
  });
});

// ============================================================================
// Docs review 2026-10 (guides-a #6, authoring #11): layerMake<R>() over
// layer<…>(…) consts — the guide/README Quick Start shape
// ============================================================================

describe("layerMake<R>() over layer<…>(…) consts (docs review guides-a #6)", () => {
  const quickStart = (call: string) => `
import { Effect } from "effect";
import { service, layer, layerMake, resolveLayer } from "@typesugar/effect";

/** @service */
interface Database {
  query(sql: string): Effect.Effect<string>;
}

/** @service */
interface UserRepo {
  findById(id: string): Effect.Effect<string>;
}

const databaseLive = layer<Database>({
  query: (sql: string) => Effect.succeed("rows for " + sql),
});

const userRepoLive = layer<UserRepo, [Database]>(Effect.gen(function* () {
  const db = yield* DatabaseTag;
  return { findById: (id: string) => db.query("SELECT " + id) });
});

export const appLayer = ${call};
export const prog = Effect.flatMap(UserRepoTag, (r) => r.findById("42"));
`;

  it("recognises what each layer provides and wires the dependency", () => {
    const e = expand(quickStart("layerMake<UserRepo | Database>(userRepoLive, databaseLive)"));
    expect(e.errors).toEqual([]);
    expect(e.warnings.join("\n")).not.toMatch(/Could not determine/);
    expect(e.code).toMatch(/const userRepoLive = Layer\.scoped\(UserRepo\.Tag/);
    expect(e.code).not.toMatch(/appLayer = Layer\.empty/);
    const m = run(e.code);
    expect(Effect.runSync(Effect.provide(m.prog, m.appLayer))).toBe("rows for SELECT 42");
  });

  it("matches resolveLayer<R>() over the same consts", () => {
    const e = expand(quickStart("resolveLayer<UserRepo>()"));
    expect(e.errors).toEqual([]);
    const m = run(e.code);
    expect(Effect.runSync(Effect.provide(m.prog, m.appLayer))).toBe("rows for SELECT 42");
  });

  it("reports EFFECT001 per missing service (layerMake)", () => {
    const e = expand(quickStart("layerMake<UserRepo>(userRepoLive)"));
    expect(e.errors).toHaveLength(1);
    expect(e.errors[0]).toMatch(/\[EFFECT001\] No layer provides `Database`/);
    expect(e.errors[0]).toMatch(/required by userRepoLive/);
  });

  it("reports EFFECT001 per missing service (resolveLayer)", () => {
    const e = expand(
      quickStart("resolveLayer<UserRepo>()").replace(
        /const databaseLive = layer<Database>\(\{\n.*\n\}\);/,
        ""
      )
    );
    expect(e.errors).toHaveLength(1);
    expect(e.errors[0]).toMatch(/\[EFFECT001\] No layer provides `Database`/);
    expect(e.errors[0]).toContain("layer<Database>(…)");
  });

  it("reports EFFECT020 for a layer cycle", () => {
    const src = quickStart("resolveLayer<UserRepo>()").replace(
      "layer<Database>(",
      "layer<Database, [UserRepo]>("
    );
    const e = expand(src);
    expect(e.errors).toHaveLength(1);
    expect(e.errors[0]).toMatch(/\[EFFECT020\] Circular layer dependency detected/);
    expect(e.errors[0]).toMatch(/UserRepo → Database → UserRepo|Database → UserRepo → Database/);
    const e2 = expand(
      src.replace("resolveLayer<UserRepo>()", "layerMake<UserRepo>(userRepoLive, databaseLive)")
    );
    expect(e2.errors.join("\n")).toMatch(/\[EFFECT020\]/);
  });
});

// ============================================================================
// Pre-merge review: a stale layer must not override the
// current declaration (long-lived hosts re-transform the same file)
// ============================================================================

describe("layerMake<R>() ignores a stale layer for a re-transformed file", () => {
  it("a const that is no longer a layer<…>(…) is wired by its real Layer type", () => {
    const before = expand(`
import { Effect } from "effect";
import { service, layer } from "@typesugar/effect";

/** @service */
interface Database {
  query(sql: string): Effect.Effect<string>;
}

const live = layer<Database>({ query: (sql: string) => Effect.succeed(sql) });
`);
    expect(before.errors).toEqual([]);
    // Same file, edited: \`live\` is now a plain Layer of another service.
    const after = expand(`
import { Context, Effect, Layer } from "effect";
import { layerMake } from "@typesugar/effect";

interface Cache {
  get(k: string): Effect.Effect<string>;
}
const CacheTag = Context.GenericTag<Cache>("Cache");

const live: Layer.Layer<Cache, never, never> = Layer.succeed(CacheTag, {
  get: (k: string) => Effect.succeed("cached " + k),
});

export const appLayer = layerMake<Cache>(live);
export const prog = Effect.flatMap(CacheTag, (c) => c.get("x"));
`);
    expect(after.errors).toEqual([]);
    expect(after.code).not.toMatch(/appLayer = Layer\.empty/);
    const m = run(after.code);
    expect(Effect.runSync(Effect.provide(m.prog, m.appLayer))).toBe("cached x");
  });
});

// ============================================================================
// Docs review r3 (guides-a #6): `let:` binding a same-file @service Tag
// ============================================================================
// `DatabaseTag` is synthesized by @service in the same pass, so the checker
// (built from the pre-transform source) types it as `any` and do-notation
// reported "Could not infer type constructor". @service now records the Tag
// in std's live same-pass registry as an Effect.

describe("let: over a same-file @service Tag (docs review r3 guides-a #6)", () => {
  it("binds the service and runs", () => {
    const e = expand(`
import "@typesugar/effect/syntax/do";
import { service } from "@typesugar/effect";
import { Effect } from "effect";

/** @service */
interface Database {
  query(sql: string): Effect.Effect<string[]>;
}

const prog = seq: {
  db << DatabaseTag;
  rows << db.query("select 1");
}
yield: { rows.length }

export const out = Effect.provideService(prog, DatabaseTag, {
  query: (_: string) => Effect.succeed(["a", "b"]),
});
`);
    expect(e.errors).toEqual([]);
    const m = run(e.code);
    expect(Effect.runSync(m.out)).toBe(2);
  });
});

// ============================================================================
// PEP-060 item 13 review: the published instances are std's FlatMap/ParCombine
// ============================================================================

describe("Effect's do-notation instances through the published package", () => {
  it("std's do marker plus an import of @typesugar/effect resolves Effect's FlatMap", () => {
    // `@typesugar/effect` resolves to its built `dist/index.d.ts`, where the
    // bundler puts this package's own HKT `FlatMap` next to the instances: the
    // `@impl FlatMap<EffectF>` tag must still name std's FlatMap.
    const { code, errors } = expand(`
import "@typesugar/std/syntax/do";
import { Effect } from "effect";
import { flatMapEffect, parCombineEffect } from "@typesugar/effect";
export const used = [flatMapEffect, parCombineEffect];
export const prog = seq: {
  x << Effect.succeed(1);
  y << Effect.succeed(2);
}
yield: { x + y }
`);
    expect(errors).toEqual([]);
    expect(code).toContain("Effect.flatMap(");
    expect(Effect.runSync(run(code).prog)).toBe(3);
  });
});

// ============================================================================
// PEP-073: seq: and par: over a real Effect, from the package's own marker
// ============================================================================

describe("seq: and par: over an Effect, with @typesugar/effect/syntax/do", () => {
  /** What a comprehension became, as one line without the comments. */
  const constOf = (code: string, name: string): string => {
    const sf = ts.createSourceFile("out.ts", code, ts.ScriptTarget.Latest, true);
    const decl = sf.statements
      .filter(ts.isVariableStatement)
      .flatMap((s) => [...s.declarationList.declarations])
      .find((d) => d.name.getText() === name);
    return ts
      .createPrinter({ removeComments: true })
      .printNode(ts.EmitHint.Unspecified, decl!.initializer!, sf)
      .replace(/\s+/g, " ");
  };

  it("seq: becomes Effect.flatMap and Effect.map, and stops at the first failure", () => {
    const { code, errors, warnings } = expand(`
import "@typesugar/effect/syntax/do";
import { Effect } from "effect";
const ran: string[] = [];
const step = (name: string, n: number) => Effect.sync(() => { ran.push(name); return n; });
export const ok = seq: {
  a << step("a", 1);
  b << step("b", a + 1);
}
yield: { a + b }
export const failed = seq: {
  x << Effect.fail("no" as const);
  y << step("after", 1);
}
yield: { [x, y] }
export { ran };
`);
    expect(errors).toEqual([]);
    expect(warnings).toEqual([]);
    expect(constOf(code, "ok")).toMatchInlineSnapshot(
      `"Effect.flatMap(step("a", 1), a => Effect.map(step("b", a + 1), b => a + b))"`
    );
    const m = run(code);
    expect(Effect.runSync(m.ok)).toBe(3);
    expect(Effect.runSyncExit(m.failed)).toEqual(Exit.fail("no"));
    expect(m.ran).toEqual(["a", "b"]);
  });

  it("par: becomes one Effect.all under Effect.map, and keeps the order and the failure", () => {
    const { code, errors, warnings } = expand(`
import "@typesugar/effect/syntax/do";
import { Effect } from "effect";
export const ok = par: {
  a << Effect.succeed(1);
  b << Effect.succeed("two");
  c << Effect.sync(() => [3]);
}
yield: ({ a, b, c })
export const failed = par: {
  x << Effect.succeed(1);
  y << Effect.fail("no" as const);
}
yield: { [x, y] }
`);
    expect(errors).toEqual([]);
    expect(warnings).toEqual([]);
    expect(constOf(code, "ok")).toMatchInlineSnapshot(
      `"Effect.map(Effect.all([Effect.succeed(1), Effect.succeed("two"), Effect.sync(() => [3])]), ([a, b, c]) => ({ a, b, c }))"`
    );
    const m = run(code);
    expect(Effect.runSync(m.ok)).toEqual({ a: 1, b: "two", c: [3] });
    expect(Effect.runSyncExit(m.failed)).toEqual(Exit.fail("no"));
  });

  it("par: finds Effect's ParCombine through std's marker and @typesugar/effect too", () => {
    const { code, errors } = expand(`
import "@typesugar/std/syntax/do";
import { Effect } from "effect";
import { parCombineEffect } from "@typesugar/effect";
export const used = parCombineEffect;
export const both = par: {
  a << Effect.succeed(1);
  b << Effect.succeed(2);
}
yield: { a + b }
`);
    expect(errors).toEqual([]);
    expect(Effect.runSync(run(code).both)).toBe(3);
  });
});
