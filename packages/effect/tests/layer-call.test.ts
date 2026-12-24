/**
 * `layer<Service, [Requires], Error>(impl)` (PEP-070 D3), and the tag class of
 * `@service` identifying as its interface.
 *
 * Drives the real pipeline over projects held in memory and EXECUTES the
 * output against the installed `effect`; the type tests check the source as
 * written (what plain `tsc` sees) or the expanded output.
 */
import { describe, it, expect } from "vitest";
import * as ts from "typescript";
import * as fs from "fs";
import * as path from "path";
import { createRequire } from "module";
import { fileURLToPath } from "url";
import { Effect, Exit } from "effect";
import "../src/macros.js";
// @ts-ignore -- the transformer is not a dependency of this package; load its built pipeline directly
import { TransformationPipeline } from "../../transformer/dist/pipeline.js";
import { layer as layerPlaceholder } from "../src/index.js";

const packageRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const req = createRequire(import.meta.url);

// Not under `packages/effect`, whose files count as this package's own. The
// repository root has no `effect`, so the project's import of it is pointed at
// this package's copy.
const DIR = path.resolve(packageRoot, "..", "..", "__layer_call__");
const OPTIONS: ts.CompilerOptions = {
  target: ts.ScriptTarget.ES2022,
  module: ts.ModuleKind.ESNext,
  moduleResolution: ts.ModuleResolutionKind.Bundler,
  strict: true,
  skipLibCheck: true,
  noEmit: true,
  types: [],
  paths: {
    effect: [path.join(packageRoot, "node_modules", "effect")],
    "@typesugar/effect/syntax/do": [path.join(packageRoot, "src", "syntax", "do.ts")],
    "@typesugar/effect": [path.join(packageRoot, "src", "index.ts")],
  },
};

let project = new Map<string, string>();
const host = {
  readFile: (f: string) => project.get(f) ?? (f.startsWith(DIR) ? undefined : ts.sys.readFile(f)),
  fileExists: (f: string) => project.has(f) || (!f.startsWith(DIR) && ts.sys.fileExists(f)),
};
const pipelines = new Map<string, any>();

type Files = Record<string, string>;
interface Expanded {
  code: Files;
  errors: string[];
  warnings: string[];
}

/** Expand every file of the project, in the order given; `effect` is another copy of it to use. */
function expand(files: Files, order = Object.keys(files), effect?: string): Expanded {
  project = new Map(Object.entries(files).map(([rel, text]) => [path.join(DIR, rel), text]));
  const roots = [...project.keys()];
  const key = [effect, ...roots].join("\n");
  const options = effect ? { ...OPTIONS, paths: { ...OPTIONS.paths, effect: [effect] } } : OPTIONS;
  const pipeline = pipelines.get(key) ?? new TransformationPipeline(options, roots, host);
  pipelines.set(key, pipeline);
  for (const f of roots) pipeline.invalidate(f);
  const out: Expanded = { code: {}, errors: [], warnings: [] };
  for (const rel of order) {
    const result = pipeline.transform(path.join(DIR, rel));
    out.code[rel] = result.code;
    for (const d of result.diagnostics ?? []) {
      // The warning that `@layer` is a retired form, which is still tested here.
      if (d.code === 9232) continue;
      const list = d.severity === "error" ? out.errors : out.warnings;
      list.push(String(d.message ?? d.messageText));
    }
  }
  return out;
}

const expandOne = (source: string): Expanded => expand({ "a.ts": source });

/** The lib and `effect`, parsed once for every type test. */
const parsed = new Map<string, ts.SourceFile | undefined>();
let previous: ts.Program | undefined;

function programOf(files: Files, options = OPTIONS): ts.Program {
  const texts = new Map(Object.entries(files).map(([rel, text]) => [path.join(DIR, rel), text]));
  const compilerHost = ts.createCompilerHost(OPTIONS);
  const { getSourceFile } = compilerHost;
  compilerHost.fileExists = (f) => texts.has(f) || ts.sys.fileExists(f);
  compilerHost.directoryExists = (d) => d.startsWith(DIR) || ts.sys.directoryExists(d);
  compilerHost.readFile = (f) => texts.get(f) ?? ts.sys.readFile(f);
  compilerHost.getSourceFile = (f, lang) => {
    const text = texts.get(f);
    if (text !== undefined) return ts.createSourceFile(f, text, lang);
    if (!parsed.has(f)) parsed.set(f, getSourceFile(f, lang));
    return parsed.get(f);
  };
  previous = ts.createProgram([...texts.keys()], options, compilerHost, previous);
  return previous;
}

/** The type errors of a project, each as `file: message`. */
function typeErrors(files: Files): string[] {
  const program = programOf(files);
  return Object.keys(files).flatMap((f) =>
    ts
      .getPreEmitDiagnostics(program, program.getSourceFile(path.join(DIR, f)))
      .map((d) => `${path.basename(f)}: ${ts.flattenDiagnosticMessageText(d.messageText, "\n")}`)
  );
}

/** The `.d.ts` that tsc emits for `source`. */
function declarationsOf(source: string): string {
  const options = { ...OPTIONS, noEmit: false, declaration: true, emitDeclarationOnly: true };
  let text = "";
  programOf({ "a.ts": source }, options).emit(undefined, (_file, out) => void (text = out));
  return text;
}

/** Run `entry` of the expanded project; returns its exports. */
function run(code: Files, entry = "a.ts", effect = "effect"): Record<string, any> {
  const loaded = new Map<string, Record<string, any>>();
  const load = (rel: string): Record<string, any> => {
    const cached = loaded.get(rel);
    if (cached) return cached;
    if (code[rel] === undefined) throw new Error(`no output for ${rel}`);
    const exports: Record<string, any> = {};
    loaded.set(rel, exports);
    const js = ts.transpileModule(code[rel], {
      compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
    }).outputText;
    const require = (spec: string): unknown => {
      if (spec === "effect") return req(effect);
      // Nothing of this package is left to call.
      if (spec.startsWith("@typesugar/effect")) return {};
      return load(path.posix.join(path.posix.dirname(rel), spec).replace(/\.js$/, ".ts"));
    };
    new Function("exports", "require", js)(exports, require);
    return exports;
  };
  return load(entry);
}

const HEAD = `import { Context, Effect, Layer, Scope } from "effect";
import { service, layer, layerMake, resolveLayer } from "@typesugar/effect";
`;
const DATABASE = `
/** @service */
export interface Database {
  query(sql: string): Effect.Effect<string>;
}
`;
const USER_REPO = `
/** @service */
export interface UserRepo {
  find(id: string): Effect.Effect<string>;
}
`;
const SERVICES = HEAD + DATABASE + USER_REPO;
const DATABASE_LIVE = `
export const databaseLive = layer<Database>({
  query: (sql) => Effect.succeed("rows for " + sql),
});
`;
const REPO_GEN = `Effect.gen(function* () {
  const db = yield* DatabaseTag;
  return { find: (id: string) => db.query("user " + id) };
})`;
const REPO_LIVE = `
export const userRepoLive = layer<UserRepo, [Database]>(${REPO_GEN});
`;
const PROGRAM = `
export const prog = Effect.flatMap(UserRepoTag, (r) => r.find("42"));
`;

const provided = (m: Record<string, any>, app = "app"): unknown =>
  Effect.runSync(Effect.provide(m.prog, m[app]) as Effect.Effect<unknown>);

describe("layer<Service>(impl) gives what @layer(Service) gives", () => {
  // name, implementation, the Layer constructor, what the service then answers
  const cases: [string, string, string, string][] = [
    ["an object", `{ query: (s: string) => Effect.succeed("o " + s) }`, "succeed", "o x"],
    [
      "an object in parentheses, with a cast",
      `({ query: (s: string) => Effect.succeed("c " + s) } as const)`,
      "succeed",
      "c x",
    ],
    ["a value from elsewhere", `plain`, "succeed", "p x"],
    ["Effect.gen", `Effect.gen(function* () { return plain; })`, "effect", "p x"],
    ["another Effect", `Effect.map(Effect.succeed(1), () => plain)`, "effect", "p x"],
    ["a piped Effect", `Effect.succeed(1).pipe(Effect.map(() => plain))`, "effect", "p x"],
    ["a function that makes one", `make()`, "effect", "p x"],
    [
      "Effect.acquireRelease",
      `Effect.acquireRelease(Effect.succeed(plain), () => Effect.void)`,
      "scoped",
      "p x",
    ],
    [
      "a scoped resource inside Effect.gen",
      `Effect.gen(function* () { return yield* Effect.acquireRelease(Effect.succeed(plain), () => Effect.void); })`,
      "scoped",
      "p x",
    ],
    ["Effect.scoped", `Effect.scoped(Effect.succeed(plain))`, "effect", "p x"],
  ];
  const source = (live: string) => `${HEAD}${DATABASE}
const plain = { query: (s: string) => Effect.succeed("p " + s) };
const make = () => Effect.succeed(plain);
${live}
export const app = layerMake<Database>(live);
export const prog = Effect.flatMap(DatabaseTag, (d) => d.query("x"));
`;

  it.each(cases)("%s", (_name, impl, constructor, answer) => {
    const call = expandOne(source(`const live = layer<Database>(${impl});`));
    const decorator = expandOne(source(`@layer(Database)\nconst live = ${impl};`));
    expect(call.errors).toEqual([]);
    expect(decorator.errors).toEqual([]);
    expect(call.code["a.ts"]).toContain(`const live = Layer.${constructor}(Database.Tag, `);
    // Only the call has types to check its output against.
    const compact = (e: Expanded) => e.code["a.ts"].replace(/[\s;]+/g, "");
    const check = `satisfiesimport("@typesugar/effect").LayerFor<Database>`;
    expect(compact(call).replace(check, "")).toBe(compact(decorator));
    expect(compact(call).includes(check)).toBe(constructor !== "succeed");
    expect(typeErrors(call.code)).toEqual([]);
    expect(provided(run(call.code))).toBe(answer);
  });

  it("a function, for a service that is one", () => {
    const e = expandOne(`${HEAD}
/** @service */
export interface Hash { (text: string): number }
const live = layer<Hash>((text) => text.length);
export const app = layerMake<Hash>(live);
export const prog = Effect.map(HashTag, (h) => h("four"));
`);
    expect(e.errors).toEqual([]);
    expect(provided(run(e.code))).toBe(4);
  });

  it("releases a resource that the layer acquires after using a generated tag", () => {
    // The checker can't type the generator (DatabaseTag is not generated yet).
    const e = expandOne(`${SERVICES}${DATABASE_LIVE}
export const log: string[] = [];
const userRepoLive = layer<UserRepo, [Database]>(Effect.gen(function* () {
  const db = yield* DatabaseTag;
  yield* Effect.acquireRelease(
    Effect.sync(() => log.push("open")),
    () => Effect.sync(() => log.push("close"))
  );
  return { find: (id: string) => db.query(id) };
}));
export const app = resolveLayer<UserRepo>();
export const prog = Effect.tap(Effect.flatMap(UserRepoTag, (r) => r.find("1")), () => Effect.sync(() => log.push("used")));
`);
    expect(e.errors).toEqual([]);
    expect(e.code["a.ts"]).toContain("Layer.scoped(UserRepo.Tag");
    const m = run(e.code);
    expect(provided(m)).toBe("rows for 1");
    expect(m.log).toEqual(["open", "used", "close"]);
  });

  it("releases a resource of an Effect that is in a variable", () => {
    const e = expandOne(`${SERVICES}${DATABASE_LIVE}
export const log: string[] = [];
const makeRepo = Effect.gen(function* () {
  const db = yield* DatabaseTag;
  yield* Effect.acquireRelease(
    Effect.sync(() => log.push("open")),
    () => Effect.sync(() => log.push("close"))
  );
  return { find: (id: string) => db.query(id) };
});
const userRepoLive = layer<UserRepo, [Database]>(makeRepo);
export const app = resolveLayer<UserRepo>();${PROGRAM}`);
    expect(e.errors).toEqual([]);
    const m = run(e.code);
    expect(provided(m)).toBe("rows for 42");
    expect(m.log).toEqual(["open", "close"]);
    expect(typeErrors(e.code)).toEqual([]);
  });

  it("an Effect whose type or requirements are not known may need a Scope", () => {
    const e = expandOne(`${HEAD}
class Db extends Context.Tag("Db")<Db, { a: number }>() {}
export const fixed = <F extends Effect.Effect<{ a: number }>>(e: F) => layer<typeof Db>(e);
declare const untyped: any;
export const unknown = layer<typeof Db>(untyped);
export function make<R>(e: Effect.Effect<{ a: number }, never, R>) {
  @layer(Db) const live = e;
  return live;
}
`);
    expect(e.code["a.ts"]).toContain("=> Layer.effect(Db, e)");
    expect(e.code["a.ts"]).toContain("Layer.scoped(Db, untyped)");
    expect(e.code["a.ts"]).toContain("live = Layer.scoped(Db, e)");
  });

  // Each of these values is an Effect, and is the service (from effect 3.8 a Ref is one).
  it.each([
    ["a Ref", "Ref.Ref<number>", "Ref.unsafeMake(7)", "Ref.get(s)"],
    ["a Deferred", "Deferred.Deferred<number>", "done", "Deferred.await(s)"],
    ["an Effect", "Effect.Effect<number>", "Effect.succeed(7)", "s"],
    ["a Ref or null", "Ref.Ref<number> | null", "maybe", "s ? Ref.get(s) : Effect.succeed(0)"],
  ])("a service that is %s takes one as its value", (_name, type, impl, use) => {
    const source = (live: string) => `import { Context, Deferred, Effect, Ref } from "effect";
import { layer } from "@typesugar/effect";
class Svc extends Context.Tag("Svc")<Svc, ${type}>() {}
const done = Effect.runSync(Effect.tap(Deferred.make<number>(), (d) => Deferred.succeed(d, 7)));
const maybe = Math.random() < 2 ? Ref.unsafeMake(7) : null;
${live}
export { live as app };
export const prog = Effect.flatMap(Svc, (s) => ${use});
`;
    for (const live of [
      `const live = layer<typeof Svc>(${impl});`,
      `@layer(Svc)\nconst live = ${impl};`,
    ]) {
      const e = expandOne(source(live));
      expect(e.errors).toEqual([]);
      expect(e.code["a.ts"]).toContain("Layer.succeed(Svc, ");
      expect(provided(run(e.code))).toBe(7);
      expect(typeErrors(e.code)).toEqual([]);
    }
  });

  it.each([
    ["Ref.Ref<number>", "Ref.make(7)", "Effect.flatMap(Svc, (r) => Ref.get(r))"],
    ["any", "Effect.succeed(7)", "Svc"],
    ["{}", "Effect.succeed(7)", "Svc"],
  ])("an Effect that makes a service typed %s is run", (type, impl, prog) => {
    const e = expandOne(`import { Context, Effect, Ref } from "effect";
import { layer } from "@typesugar/effect";
class Svc extends Context.Tag("Svc")<Svc, ${type}>() {}
export const app = layer<typeof Svc>(${impl});
export const prog = ${prog};
`);
    expect(e.errors).toEqual([]);
    expect(e.code["a.ts"]).toContain("Layer.effect(Svc, ");
    expect(provided(run(e.code))).toBe(7);
  });

  it("a value with an EffectTypeId of its own is not an Effect", () => {
    const e = expandOne(`${HEAD}${DATABASE}
const EffectTypeId: unique symbol = Symbol("mine");
const plain = { [EffectTypeId]: 1, query: (s: string) => Effect.succeed(s) };
export const app = layer<Database>(plain);
export const prog = Effect.flatMap(DatabaseTag, (d) => d.query("x"));
`);
    expect(e.errors).toEqual([]);
    expect(provided(run(e.code))).toBe("x");
  });

  it("an Effect that can fail", () => {
    const e = expandOne(`${HEAD}${DATABASE}
class DbError { readonly _tag = "DbError"; }
const live = layer<Database, [], DbError>(Effect.fail(new DbError()));
export const app = layerMake<Database>(live);
export const prog = Effect.flatMap(DatabaseTag, (d) => d.query("x"));
`);
    expect(e.errors).toEqual([]);
    const m = run(e.code);
    const exit = Effect.runSyncExit(Effect.provide(m.prog, m.app) as Effect.Effect<unknown>);
    expect(JSON.stringify(Exit.isFailure(exit) && exit.cause)).toContain("DbError");
  });

  it("macros inside the implementation expand", () => {
    const e = expandOne(`${SERVICES}${DATABASE_LIVE}
const live = layer<UserRepo>(Effect.map(
  Effect.provide(Effect.flatMap(DatabaseTag, (d) => d.query("inner")), layerMake<Database>(databaseLive)),
  (text) => ({ find: (_id: string) => Effect.succeed(text) })
));
export const app = layerMake<UserRepo>(live);
${PROGRAM}`);
    expect(e.errors).toEqual([]);
    expect(provided(run(e.code))).toBe("rows for inner");
  });
});

describe("resolveLayer and layerMake read layer<…>(…) from the declaration", () => {
  it.each(["resolveLayer<UserRepo>()", "layerMake<UserRepo>(userRepoLive, databaseLive)"])(
    "%s",
    (wiring) => {
      const e = expandOne(
        `${SERVICES}${DATABASE_LIVE}${REPO_LIVE}export const app = ${wiring};${PROGRAM}`
      );
      expect(e.errors).toEqual([]);
      expect(provided(run(e.code))).toBe("rows for user 42");
    }
  );

  it.each([
    ["a cast", "layer<UserRepo, [Database]>(IMPL) as Layer.Layer<UserRepo, never, Database>"],
    ["satisfies, in parentheses", "(layer<UserRepo, [Database]>(IMPL) satisfies unknown)"],
    ["a non-null assertion", "layer<UserRepo, [Database]>(IMPL)!"],
    ["an alias of the list", "layer<UserRepo, Deps>(IMPL)"],
    ["a spread and a name in the list", "layer<UserRepo, readonly [...Deps, extra: Clock]>(IMPL)"],
    ["an alias of a service in the list", "layer<UserRepo, [Db]>(IMPL)"],
    ["a union in the list", "layer<UserRepo, [Database | Clock]>(IMPL)"],
    ["parentheses", "layer<(UserRepo), ([(Database)])>(IMPL)"],
  ])("with %s", (_name, text) => {
    const e = expandOne(`${SERVICES}${DATABASE_LIVE}
class Clock extends Context.Tag("Clock")<Clock, { now(): number }>() {}
const clockLive = layer<typeof Clock>({ now: () => 1 });
type Db = Database;
type Deps = [Database];
const userRepoLive = ${text.replace("IMPL", REPO_GEN)};
export const app = resolveLayer<UserRepo>();${PROGRAM}`);
    expect(e.errors).toEqual([]);
    expect(provided(run(e.code))).toBe("rows for user 42");
    expect(
      e.code["a.ts"].includes("clockLive.pipe") || /provideMerge\(clockLive/.test(e.code["a.ts"])
    ).toBe(text.includes("Clock"));
  });

  it("several layers in one const statement", () => {
    const e = expandOne(`${SERVICES}
const databaseLive = layer<Database>({ query: (s) => Effect.succeed(s) }),
  userRepoLive = layer<UserRepo, [Database]>(${REPO_GEN});
export const app = resolveLayer<UserRepo>();${PROGRAM}`);
    expect(e.errors).toEqual([]);
    expect(provided(run(e.code))).toBe("user 42");
  });

  it("both spellings in one graph", () => {
    const e = expandOne(`${SERVICES}
@layer(Database)
const databaseLive = { query: (s: string) => Effect.succeed("old " + s) };
${REPO_LIVE}
/** @service */
interface App { run(): Effect.Effect<string> }
@layer(App, { requires: [UserRepo] })
const appLive = Effect.map(UserRepoTag, (r) => ({ run: () => r.find("7") }));
export const app = resolveLayer<App>();
export const made = layerMake<App>(appLive, userRepoLive, databaseLive);
export const prog = Effect.flatMap(AppTag, (a) => a.run());
`);
    expect(e.errors).toEqual([]);
    const m = run(e.code);
    expect(provided(m)).toBe("old user 7");
    expect(provided(m, "made")).toBe("old user 7");
  });

  it("an inline call as an argument of layerMake", () => {
    const e = expandOne(`${SERVICES}
export const app = layerMake<UserRepo>(
  layer<UserRepo, [Database]>(${REPO_GEN}),
  layer<Database>({ query: (s) => Effect.succeed("inline " + s) })
);${PROGRAM}`);
    expect(e.errors).toEqual([]);
    expect(provided(run(e.code))).toBe("inline user 42");
  });

  it("a Scope in the list needs no layer", () => {
    const impl = `Effect.gen(function* () {
  const db = yield* DatabaseTag;
  yield* Effect.addFinalizer(() => Effect.void);
  return { find: (id: string) => db.query(id) };
})`;
    for (const source of [
      `const live = layer<UserRepo, [Database, Scope.Scope]>(${impl});
export const app = resolveLayer<UserRepo>();`,
      `@layer(UserRepo, { requires: [Database, Scope.Scope] }) const live = ${impl};
export const app = resolveLayer<UserRepo>();`,
      `export const app = layerMake<UserRepo>(databaseLive, layer<UserRepo, [Database, Scope.Scope]>(${impl}));`,
    ]) {
      const e = expandOne(SERVICES + DATABASE_LIVE + PROGRAM + source);
      expect(e.errors).toEqual([]);
      expect(provided(run(e.code))).toBe("rows for 42");
      expect(typeErrors(e.code)).toEqual([]);
    }
  });

  it("a requirement no layer provides is EFFECT001", () => {
    const e = expandOne(`${SERVICES}${REPO_LIVE}export const app = resolveLayer<UserRepo>();`);
    expect(e.errors).toHaveLength(1);
    expect(e.errors[0]).toMatch(/\[EFFECT001\] No layer provides `Database`/);
  });

  it("two layers for one service, one in each spelling, are EFFECT003", () => {
    const e = expandOne(`${SERVICES}${DATABASE_LIVE}
@layer(Database)
const other = { query: (s: string) => Effect.succeed(s) };
export const app = resolveLayer<Database>();`);
    expect(e.errors).toHaveLength(1);
    expect(e.errors[0]).toMatch(/\[EFFECT003\] Multiple layers provide `Database`/);
    expect(e.errors[0]).toMatch(/databaseLive .*other /);
  });

  it("a generic service has one tag for every type argument", () => {
    const source = (stores: string, r: string) => `${HEAD}
/** @service */
export interface Store<T> { get(id: string): Effect.Effect<T> }
${stores}
export const app = resolveLayer<${r}>();
export const prog = Effect.flatMap(StoreTag, (s) => s.get("a"));
`;
    const numbers = "const numbers = layer<Store<number>>({ get: () => Effect.succeed(1) });";
    const e = expandOne(source(numbers, "Store<number>"));
    expect(e.errors).toEqual([]);
    expect(provided(run(e.code))).toBe(1);
    expect(typeErrors(e.code)).toEqual([]);
    const names = `const names = layer<Store<string>>({ get: () => Effect.succeed("") });`;
    const two = expandOne(source(`${numbers}\n${names}`, "Store<number>"));
    expect(two.errors.join("\n")).toMatch(/\[EFFECT003\] Multiple layers provide `Store`/);
    const wrong = expandOne(source(numbers, "Store<string>"));
    expect(wrong.errors).toHaveLength(1);
    expect(wrong.errors[0]).toMatch(
      /numbers provides 'Store<number>', and 'Store<string>' is required/
    );
    // As a requirement of a layer; one that isn't used is not asked.
    const user = `/** @service */ interface User { a(): string }
const user = layer<User, [Store<string>]>(Effect.map(StoreTag, () => ({ a: () => "" })));`;
    const inList = source(`${numbers}\n${user}`, "User");
    expect(expandOne(inList).errors.join()).toMatch(/'Store<string>' is required/);
    expect(expandOne(inList.replace("<User>()", "<Store<number>>()")).errors).toEqual([]);
  });

  it.each([
    ["typeof a tag", "typeof Clock"],
    ["typeof a tag in a union", "typeof Clock | Database"],
    ["an alias of a union", "App"],
    ["an alias of an alias", "Again"],
  ])("R as %s", (_name, r) => {
    const live = `${HEAD}${DATABASE}${DATABASE_LIVE}
class Clock extends Context.Tag("Clock")<Clock, { now(): number }>() {}
const clockLive = layer<typeof Clock>({ now: () => 5 });
type App = (Clock | Database);
type Again = App;
export const prog = Effect.map(Clock, (c) => c.now());
`;
    for (const wiring of [`resolveLayer<${r}>()`, `layerMake<${r}>(clockLive, databaseLive)`]) {
      const e = expandOne(`${live}export const app = ${wiring};`);
      expect(e.errors).toEqual([]);
      expect(provided(run(e.code))).toBe(5);
      expect(/databaseLive\W/.test(e.code["a.ts"].split("export const app")[1])).toBe(
        r !== "typeof Clock"
      );
    }
  });

  it.each(["resolveLayer<R>()", "layerMake<R>(databaseLive)"])(
    "a part of R that names no service is an error: %s",
    (wiring) => {
      for (const part of ["typeof plain", "{ a: 1 }", "string"]) {
        const e = expandOne(`${HEAD}${DATABASE}${DATABASE_LIVE}
const plain = 1;
export const app = ${wiring.replace("R", `Database | ${part}`)};`);
        expect(e.errors).toHaveLength(1);
        expect(e.errors[0]).toContain(`'${part}' does not name a service`);
      }
    }
  );
});

describe("in a file with do-notation", () => {
  it("expands, and finds the resource", () => {
    const e = expandOne(`import "@typesugar/effect/syntax/do";
${SERVICES}
const databaseLive = layer<Database>(
  Effect.acquireRelease(Effect.succeed(1), () => Effect.void).pipe(
    Effect.map((n) => ({ query: (s: string) => Effect.succeed(n + s) }))
  )
);
const userRepoLive = layer<UserRepo, [Database]>(Effect.map(DatabaseTag, (db) => ({
  find: (id: string) => db.query(id),
})));
export const app = resolveLayer<UserRepo>();
export const prog = let: {
  repo << UserRepoTag;
  text << repo.find("9");
}
yield: { text }
`);
    expect(e.errors).toEqual([]);
    expect(e.code["a.ts"]).toContain("databaseLive = Layer.scoped(");
    expect(provided(run(e.code))).toBe("19");
  });
});

describe("a tag you wrote", () => {
  it.each([
    [
      "a Context.Tag class",
      `class Clock extends Context.Tag("Clock")<Clock, { now(): number }>() {}`,
      "Clock",
      "typeof Clock",
      "Clock",
    ],
    [
      "a GenericTag const",
      `interface ClockService { now(): number }
const Clock = Context.GenericTag<ClockService>("Clock");`,
      "Clock",
      "typeof Clock",
      "ClockService",
    ],
    [
      "an interface and a tag of one name",
      `interface Clock { now(): number }
const Clock = Context.GenericTag<Clock>("Clock");`,
      "Clock",
      "Clock",
      "Clock",
    ],
    [
      "a type alias and a tag of one name",
      `type Clock = { now(): number };
const Clock = Context.GenericTag<Clock>("Clock");`,
      "Clock",
      "Clock",
      "Clock",
    ],
  ])("%s", (_name, declaration, tag, named, id) => {
    const source = `${HEAD}${declaration}
/** @service */
export interface Greeter { greet(): Effect.Effect<string> }
const clockLive = layer<${named}>({ now: () => 5 });
const greeterLive = layer<Greeter, [${named}]>(Effect.map(${tag}, (c) => ({ greet: () => Effect.succeed("at " + c.now()) })));
export const app = resolveLayer<Greeter>();
export const made: Layer.Layer<${id}> = layerMake<${id}>(clockLive);
export const time: Effect.Effect<number> = Effect.provide(Effect.map(${tag}, (c) => c.now()), clockLive);
export const prog = Effect.flatMap(GreeterTag, (g) => g.greet());
`;
    const e = expandOne(source);
    expect(e.errors).toEqual([]);
    expect(e.code["a.ts"]).toContain(`const clockLive = Layer.succeed(${tag}, `);
    const m = run(e.code);
    expect(provided(m)).toBe("at 5");
    expect(Effect.runSync(m.time)).toBe(5);
    expect(typeErrors(e.code)).toEqual([]);
    // As written, only the tag `@service` generates is missing.
    expect(typeErrors({ "a.ts": source }).filter((m) => !m.includes("GreeterTag"))).toEqual(
      typeErrors({ "a.ts": source }).filter((m) => /'g' is of type 'unknown'/.test(m))
    );
  });
});

describe("a tag for an interface without @service", () => {
  const CLOCK = `${HEAD}
interface Clock { now(): number }
const ClockTag = Context.GenericTag<Clock>("Clock");
class Out extends Context.Tag("Out")<Out, number>() {}
export const prog = Out;
const now = Effect.map(ClockTag, (c) => c.now());
const other: Layer.Layer<Clock> = Layer.succeed(ClockTag, { now: () => 5 });
`;

  it.each([
    [
      "layerMake, from a layer's type",
      `@layer(Out, { requires: [Clock] }) const outLive = now;
export const app = layerMake<typeof Out>(outLive, other);`,
    ],
    [
      "resolveLayer, from a layer of the tag",
      `@layer(ClockTag) const clockLive = { now: () => 5 };
@layer(Out, { requires: [Clock] }) const outLive = now;
export const app = resolveLayer<typeof Out>();`,
    ],
    [
      "for a type alias",
      `type Time = { now(): number };
const TimeTag = Context.GenericTag<Time>("Time");
@layer(TimeTag) const timeLive = { now: () => 5 };
@layer(Out, { requires: [Time] }) const outLive = Effect.map(TimeTag, (c) => c.now());
export const app = resolveLayer<typeof Out>();`,
    ],
    [
      "for an exported interface",
      `export interface Time { now(): number }
const TimeTag = Context.GenericTag<Time>("Time");
@layer(TimeTag) const timeLive = { now: () => 5 };
@layer(Out, { requires: [Time] }) const outLive = Effect.map(TimeTag, (c) => c.now());
export const app = resolveLayer<typeof Out>();`,
    ],
    [
      "for an interface named like a global",
      `interface Cache { now(): number }
const CacheTag = Context.GenericTag<Cache>("Cache");
@layer(CacheTag) const cacheLive = { now: () => 5 };
@layer(Out, { requires: [Cache] }) const outLive = Effect.map(CacheTag, (c) => c.now());
export const app = resolveLayer<typeof Out>();`,
    ],
    [
      "for an alias of the interface",
      `type Watch = Clock;
@layer(ClockTag) const clockLive = { now: () => 5 };
@layer(Out, { requires: [Watch] }) const outLive = now;
export const app = resolveLayer<typeof Out>();`,
    ],
    [
      "the call",
      `const clockLive = layer<typeof ClockTag>({ now: () => 5 });
const outLive = layer<typeof Out, [Clock]>(now);
export const app = resolveLayer<typeof Out>();`,
    ],
  ])("is found by the name of its type, exported or not: %s", (_name, source) => {
    const local = CLOCK + source;
    for (const code of [local, local.replace(/^(?=interface |type )/gm, "export ")]) {
      const e = expandOne(code);
      expect(e.errors).toEqual([]);
      expect(provided(run(e.code))).toBe(5);
    }
  });

  it("and by the name of a generic interface, in a decorator", () => {
    const e = expandOne(`${HEAD}
interface Store<T> { get(): T }
const StoreTag = Context.GenericTag<Store<string>>("Store");
class Out extends Context.Tag("Out")<Out, string>() {}
export const prog = Out;
const storeLive = Layer.succeed(StoreTag, { get: () => "s" });
@layer(Out, { requires: [Store] }) const outLive = Effect.map(StoreTag, (s) => s.get());
export const app = layerMake<typeof Out>(outLive, storeLive);
`);
    expect(e.errors).toEqual([]);
    expect(provided(run(e.code))).toBe("s");
  });

  it.each([
    [
      "with a tag",
      `@layer(BoxTag) const boxLive = { get: () => "b" };`,
      "resolveLayer<typeof Out>()",
    ],
    [
      "with a layer's type",
      `const boxLive: Layer.Layer<Box<string>> = Layer.succeed(BoxTag, { get: () => "b" });`,
      "layerMake<typeof Out>(outLive, boxLive)",
    ],
  ])("and by the name of a generic type alias, %s", (_name, live, wiring) => {
    const e = expandOne(`${HEAD}
type Box<T> = { get(): T };
const BoxTag = Context.GenericTag<Box<string>>("Box");
class Out extends Context.Tag("Out")<Out, string>() {}
export const prog = Out;
${live}
@layer(Out, { requires: [Box] }) const outLive = Effect.map(BoxTag, (b) => b.get());
export const app = ${wiring};
`);
    expect(e.errors).toEqual([]);
    expect(provided(run(e.code))).toBe("b");
  });
});

describe("a tag that is a property", () => {
  const POOLS = `${SERVICES}
interface Pool { name(): string }
const pools = (key: string) => ({ Pool: Context.GenericTag<Pool>(key) });
const Primary = pools("primary"), Replica = pools("replica");
class Holder { static readonly Pool = Context.GenericTag<Pool>("held"); }
const impl = { name: () => "x" };
const repo = Effect.succeed({ find: () => Effect.succeed("") });
`;

  it.each([
    ["layer<S>", "Primary.Pool", `const live = layer<typeof Primary.Pool>(impl);`],
    [
      "layer<S, [R]>",
      "Replica.Pool",
      `const live = layer<UserRepo, [(typeof Replica.Pool)]>(repo);`,
    ],
    ["@layer", "Primary.Pool", `@layer(Primary.Pool) const live = impl;`],
    [
      "requires",
      "Replica.Pool",
      `@layer(UserRepo, { requires: [Replica.Pool] }) const live = repo;
export const app = resolveLayer<UserRepo>();`,
    ],
    ["resolveLayer", "Replica.Pool", `export const app = resolveLayer<typeof Replica.Pool>();`],
    [
      "layerMake",
      "Replica.Pool",
      `export const app = layerMake<typeof Replica.Pool>(Layer.succeed(Primary.Pool, impl));`,
    ],
    ["a static member", "Holder.Pool", `const live = layer<typeof Holder.Pool>(impl);`],
  ])("is refused in %s", (_name, path, source) => {
    const e = expandOne(POOLS + source);
    expect(e.errors).toHaveLength(1);
    expect(e.errors[0]).toContain(`'${path}' is a property`);
    expect(e.errors[0]).toContain("Give the tag a const of its own (const Pool = …)");
  });

  it.each([
    [`{ requires: [Replica["Pool"]] }`, [`Replica["Pool"]`]],
    ["{ requires: [...others, First] }", ["...others"]],
    ["{ requires: others }", ["requires: others"]],
    [`{ "requires": others }`, [`"requires": others`]],
    ["{ ...options }", ["...options"]],
    ["options", ["options"]],
    ["{ requires: [] as const }", []],
    ["{ requires: undefined }", []],
    ["{ requires: null }", []],
    ["undefined", []],
    ["{ requires: [First, , null] }", ["null"]],
    [`{ ["requires"]: [First] }`, [`["requires"]: [First]`]],
    ["{ [key]: [First] }", ["[key]: [First]"]],
  ])("a part of the options that names no service is a warning: %s", (options, parts) => {
    const e = expandOne(`${POOLS}const First = Primary.Pool, others = [First];
const options = { requires: others }, key = "requires";
@layer(UserRepo, ${options}) const live = repo;`);
    expect(e.errors).toEqual([]);
    expect(e.warnings.filter((w) => w.includes("@layer"))).toEqual(
      parts.map((part) => expect.stringContaining(`@layer: '${part}' is ignored`))
    );
  });

  it.each([
    "{ requires: [(First)] }",
    "{ requires: [First as any] }",
    "({ requires: [First] as const })",
    `{ "requires": [First] }`,
  ])("a name under a cast is read: %s", (options) => {
    const e = expandOne(`${POOLS}const First = Primary.Pool;
@layer(First) const firstLive = impl;
@layer(UserRepo, ${options}) const live = repo;
export const app = resolveLayer<UserRepo>();`);
    expect([e.errors, e.warnings.filter((w) => w.includes("@layer"))]).toEqual([[], []]);
    expect(Object.values(e.code).join("\n")).toMatch(/app = .*firstLive/);
  });

  it("can be given a const, and two from one factory are two services", () => {
    const e = expandOne(`${POOLS}
const First = Primary.Pool, Second = Replica.Pool;
const firstLive = layer<typeof First>({ name: () => "first" });
@layer(Second) const secondLive = { name: () => "second" };
export const prog = Effect.map(Replica.Pool, (p) => p.name());
export const app = resolveLayer<typeof Second>();
`);
    expect(e.errors).toEqual([]);
    expect(provided(run(e.code))).toBe("second");
    expect(typeErrors(e.code)).toEqual([]);
  });

  it("another property is no service, with the ordinary message", () => {
    const e = expandOne(`${HEAD}const config = { url: "x" };
export const live = layer<typeof config.url>("y");`);
    expect(e.errors).toHaveLength(1);
    expect(e.errors[0]).toMatch(/'url' is not a service/);
  });
});

describe("a tag that is a member of a namespace", () => {
  const TAGS = `import { Context } from "effect";
export interface Pool { name(): string }
export const Pool = Context.GenericTag<Pool>("pool");
export namespace Inner { export const Pool = Context.GenericTag<{ name(): string }>("inner"); }
`;

  it.each([
    ["an import", `import * as Tags from "./tags.js";`, "Tags.Pool"],
    ["a TypeScript namespace", `import { Inner } from "./tags.js";`, "Inner.Pool"],
  ])("is a service: %s", (_name, imports, tag) => {
    const head = `${HEAD}${imports}
class Out extends Context.Tag("Out")<Out, string>() {}
const make = Effect.map(${tag}, (p) => p.name());
export const prog = Out;
`;
    for (const lives of [
      `const poolLive = layer<typeof ${tag}>({ name: () => "p" });
const outLive = layer<typeof Out, [typeof ${tag}]>(make);`,
      `@layer(${tag}) const poolLive = { name: () => "p" };
@layer(Out, { requires: [${tag}] }) const outLive = make;`,
    ]) {
      const e = expand({
        "tags.ts": TAGS,
        "a.ts": `${head}${lives}\nexport const app = resolveLayer<typeof Out>();\n`,
      });
      expect(e.errors).toEqual([]);
      expect(provided(run(e.code))).toBe("p");
      expect(typeErrors(e.code)).toEqual([]);
    }
  });

  it("is not the module's export of the same name, when its import is type-only", () => {
    const e = expand({
      "tags.ts": TAGS,
      "a.ts": `${HEAD}import { Pool } from "./tags.js";
import type { Inner } from "./tags.js";
export const live = layer<typeof Inner.Pool>({ name: () => "p" });
export const used = Pool;
`,
    });
    expect(e.errors).toHaveLength(1);
    expect(e.errors[0]).toMatch(/'Inner' is imported with 'import type'/);
  });
});

describe("two tags with one identifier are two services", () => {
  const POOLS = `${HEAD}
interface Pool { query(s: string): string }
const Primary = Context.GenericTag<Pool>("Primary");
const Replica = Context.GenericTag<Pool>("Replica");
const primaryLive = layer<typeof Primary>({ query: (s) => "primary " + s });
/** @service */
interface App { run(): string }
export const prog = Effect.map(AppTag, (a) => a.run());
const make = Effect.gen(function* () {
  const p = yield* Primary;
  const r = yield* Replica;
  return { run: () => p.query("w") + "/" + r.query("r") };
});
`;
  const REPLICA = `const replicaLive = layer<typeof Replica>({ query: (s) => "replica " + s });\n`;
  const lives = [
    `const appLive = layer<App, [typeof Primary, typeof Replica]>(make);\n`,
    `@layer(App, { requires: [Primary, Replica] })\nconst appLive = make;\n`,
  ];

  it.each(lives)("each gets its own layer: %s", (live) => {
    for (const wiring of [
      "resolveLayer<App>()",
      "layerMake<App>(appLive, primaryLive, replicaLive)",
    ]) {
      const e = expandOne(`${POOLS}${REPLICA}${live}export const app = ${wiring};`);
      expect(e.errors).toEqual([]);
      expect(provided(run(e.code))).toBe("primary w/replica r");
    }
  });

  it.each(lives)("the one without a layer is EFFECT001: %s", (live) => {
    const e = expandOne(`${POOLS}${live}export const app = resolveLayer<App>();`);
    expect(e.errors).toHaveLength(1);
    expect(e.errors[0]).toMatch(/\[EFFECT001\] No layer provides `Replica`/);
  });

  it("the type they share is ambiguous", () => {
    for (const wiring of ["resolveLayer<Pool>()", "layerMake<Pool>(primaryLive, replicaLive)"]) {
      const e = expandOne(`${POOLS}${REPLICA}export const app = ${wiring};`);
      expect(e.errors).toHaveLength(1);
      expect(e.errors[0]).toMatch(/several tags identify as 'Pool' \(Primary, Replica\)/);
      expect(e.errors[0]).toMatch(/typeof Primary or typeof Replica/);
    }
  });

  it("identifiers of one generic type don't meet", () => {
    const e = expandOne(`${HEAD}
const Names = Context.GenericTag<Array<string>>("Names");
const Ports = Context.GenericTag<Array<number>>("Ports");
const portsLive = layer<typeof Ports>([1]);
const namesLive = layer<typeof Names>(["a"]);
export const app = resolveLayer<Array<string>>();
export const prog = Names;
`);
    expect(e.errors).toEqual([]);
    expect(provided(run(e.code))).toEqual(["a"]);
  });

  it("the type they are for can be an alias", () => {
    const e = expandOne(`${HEAD}
type Time = { now(): number };
const Clock = Context.GenericTag<Time>("Clock");
class Out extends Context.Tag("Out")<Out, number>() {}
const clockLive = layer<typeof Clock>({ now: () => 5 });
const outLive = layer<typeof Out, [Time]>(Effect.map(Clock, (c) => c.now()));
export const app = resolveLayer<Time | Out>();
export const prog = Out;
`);
    expect(e.errors).toEqual([]);
    expect(provided(run(e.code))).toBe(5);
  });

  it("a tag whose identifier has no name", () => {
    const e = expandOne(`${HEAD}
const A = Context.GenericTag<{ a: number }>("A");
const B = Context.GenericTag<{ b: number }>("B");
class Out extends Context.Tag("Out")<Out, number>() {}
const outLive = layer<typeof Out, [typeof A, typeof B]>(Effect.zipWith(A, B, (a, b) => a.a + b.b));
export const app = layerMake<typeof Out>(outLive, layer<typeof A>({ a: 1 }), Layer.succeed(B, { b: 2 }));
export const prog = Out;
`);
    expect(e.errors).toEqual([]);
    expect(provided(run(e.code))).toBe(3);
    expect(typeErrors(e.code)).toEqual([]);
  });
});

describe("effect 3.0, the oldest supported", () => {
  it("reads its tags and Effects", () => {
    // `Tag.Identifier` came in 3.6, and a Ref is an Effect from 3.8.
    const oldEffect = fs.realpathSync(path.join(packageRoot, "node_modules", "effect-3.0"));
    const e = expand(
      {
        "a.ts": `import { Context, Effect, Ref } from "effect";
import { service, layer, resolveLayer } from "@typesugar/effect";
interface ClockService { now(): number }
const Clock = Context.GenericTag<ClockService>("Clock");
class Count extends Context.Tag("Count")<Count, Ref.Ref<number>>() {}
const clockLive = layer<typeof Clock>({ now: () => 5 });
const countLive = layer<typeof Count>(Ref.unsafeMake(2));
/** @service */
interface Sum { get(): Effect.Effect<number> }
const sumLive = layer<Sum, [ClockService, typeof Count]>(Effect.zipWith(Clock, Count, (clock, count) => ({
  get: () => Effect.map(Ref.get(count), (n) => n + clock.now()),
})));
export const app = resolveLayer<Sum>();
export const prog = Effect.flatMap(SumTag, (s) => s.get());
`,
      },
      ["a.ts"],
      oldEffect
    );
    expect(e.errors).toEqual([]);
    expect(e.code["a.ts"]).toContain("sumLive = Layer.effect(");
    const m = run(e.code, "a.ts", "effect-3.0");
    const old = req("effect-3.0").Effect;
    expect(old.runSync(old.provide(m.prog, m.app))).toBe(7);
  });
});

describe("across files", () => {
  const db = (tag: string) => `${HEAD}${DATABASE}
export const databaseLive = layer<Database>({ query: (s) => Effect.succeed("${tag}:" + s) });
`;
  const FILES: Files = {
    "a/db.ts": db("a"),
    "b/db.ts": db("b"),
    "macros.ts": `export { layer as provide } from "@typesugar/effect";\n`,
    "layers.ts": `export { databaseLive as mainDb } from "./a/db.js";\nexport * from "./repo.js";\n`,
    "services.ts": `export { Database as Store } from "./a/db.js";\n`,
    "repo.ts": `import { Effect } from "effect";
import { service } from "@typesugar/effect";
import { provide as make } from "./macros.js";
import { Store as Db } from "./services.js";
${USER_REPO}
export const userRepoLive = make<UserRepo, [Db]>(Effect.gen(function* () {
  const db = yield* Db.Tag;
  return { find: (id: string) => db.query(id) };
}));
`,
    "app.ts": `import { Effect } from "effect";
import * as fx from "@typesugar/effect";
import { mainDb, userRepoLive, UserRepo } from "./layers.js";
import * as B from "./b/db.js";
export const app = fx.resolveLayer<UserRepo>();
export const prog = Effect.flatMap(UserRepo.Tag, (r) => r.find("1"));
export const appB = fx.resolveLayer<B.Database>();
export const progB = Effect.flatMap(B.Database.Tag, (d) => d.query("2"));
`,
    "own.ts": `import { Effect } from "effect";
import * as fx from "@typesugar/effect";
import type { Database } from "./services-b.js";
import * as B from "./b/db.js";
const own = fx.layer<B.Database>({ query: (s) => Effect.succeed("own:" + s) });
export const app = fx.resolveLayer<Database>();
export const prog = Effect.flatMap(B.Database.Tag, (d) => d.query("3"));
`,
    "services-b.ts": `export type { Database } from "./b/db.js";\n`,
  };

  it.each([
    ["defining files first", Object.keys(FILES)],
    ["consumer first", Object.keys(FILES).reverse()],
  ])("renames, re-exports and namespaces resolve to the declaration (%s)", (_name, order) => {
    const e = expand(FILES, order);
    expect(e.errors).toEqual([]);
    expect(e.code["repo.ts"]).toContain("Layer.scoped(UserRepo.Tag, ");
    const m = run(e.code, "app.ts");
    expect(provided(m)).toBe("a:1");
    const runB = (l: any) => Effect.runSync(Effect.provide(m.progB, l) as Effect.Effect<unknown>);
    expect(runB(m.appB)).toBe("b:2");
    // A layer of the file's own wins over an imported one.
    expect(provided(run(e.code, "own.ts"))).toBe("own:3");
  });

  it("a layer the file doesn't import is named, not used", () => {
    const e = expand({
      ...FILES,
      "app.ts": FILES["app.ts"].replace("mainDb, ", ""),
    });
    expect(e.errors).toHaveLength(1);
    expect(e.errors[0]).toMatch(/\[EFFECT001\] No layer provides `Database/);
    expect(e.errors[0]).toMatch(/databaseLive \(.*a\/db\.ts\), which is not imported/);
  });

  it("a type-only import of the service brings in its tag, or is an error", () => {
    const live = (imports: string, name: string) => `import { Effect } from "effect";
import { layer } from "@typesugar/effect";
${imports}
export const live = layer<${name}>({ query: (s) => Effect.succeed("t:" + s) });
`;
    const direct = expand({
      "a/db.ts": FILES["a/db.ts"],
      "t.ts": live(`import type { Database } from "./a/db.js";`, "Database"),
    });
    expect(direct.errors).toEqual([]);
    const { live: layerValue } = run(direct.code, "t.ts");
    const { DatabaseTag } = run(direct.code, "a/db.ts");
    expect(layerValue).toBeDefined();
    expect(DatabaseTag.key).toMatch(/Database$/);
    expect(direct.code["t.ts"]).toContain("Layer.succeed(DatabaseTag, ");

    const listed = expand({
      "tags.ts": `import { Context } from "effect";
const Clock = Context.GenericTag<{ now(): number }>("Clock");
export { Clock };
`,
      "t.ts": `import { layer } from "@typesugar/effect";
import type { Clock } from "./tags.js";
export const live = layer<typeof Clock>({ now: () => 1 });
`,
    });
    expect(listed.errors).toEqual([]);
    expect(listed.code["t.ts"]).toMatch(
      /import \{ Clock as (\w+) \} from "\.\/tags\.js";[^]*Layer\.succeed\(\1, /
    );
    expect(run(listed.code, "t.ts").live).toBeDefined();

    const namespace = expand({
      "a/db.ts": FILES["a/db.ts"],
      "t.ts": live(`import type * as A from "./a/db.js";`, "A.Database"),
    });
    expect(namespace.errors).toHaveLength(1);
    expect(namespace.errors[0]).toMatch(/'A' is imported with 'import type'.*Import 'DatabaseTag'/);

    // The module's `Clock` is another tag than the one it exports as `Watch`.
    const renamed = expand({
      "tags.ts": `import { Context } from "effect";
const Real = Context.GenericTag<{ now(): number }>("Real");
const Clock = Context.GenericTag<{ now(): number }>("Clock");
export { Real as Clock, Clock as Watch };
`,
      "t.ts": `import { layer } from "@typesugar/effect";
import type { Watch } from "./tags.js";
export const live = layer<typeof Watch>({ now: () => 1 });
`,
    });
    expect(renamed.errors).toEqual([
      expect.stringMatching(/tag cannot be referenced\. Import 'Watch' without 'type'\.$/),
    ]);
  });
});

describe("wrong uses say what to write", () => {
  const plain = `{ find: (id: string) => Effect.succeed(id) }`;
  it.each([
    [
      "no type argument",
      `layer(${plain})`,
      /needs its service as a type argument: write layer<Ser/,
    ],
    ["no implementation", `layer<UserRepo>()`, /takes one argument, the implementation/],
    ["two arguments", `layer<UserRepo>(${plain}, 1)`, /takes one argument, the implementation/],
    [
      "an interface without @service",
      `layer<Plain>(${plain})`,
      /'Plain' is not a service.*@service/,
    ],
    ["a value that is no tag", `layer<Config>({ a: 1 })`, /'Config' is not a service/],
    ["a type that names nothing", `layer<{ a: 1 }>({ a: 1 })`, /provides one service, named by/],
    ["two services", `layer<UserRepo | Database>(${plain})`, /provides one service, named by/],
    ["an alias of a service", `layer<Alias>(${plain})`, /'Alias' is not a service/],
    ["a tag class as a type", `layer<Clock>({ now: () => 1 })`, /Write layer<typeof Clock>\(…\)/],
    [
      "a list that isn't one",
      `layer<UserRepo, Database>(${plain})`,
      /'Database' does not name the serv/,
    ],
    [
      "an array",
      `layer<UserRepo, Database[]>(${plain})`,
      /'Database\[\]' does not name the services/,
    ],
    [
      "an Effect or a value",
      `layer<UserRepo>(flag ? ${plain} : Effect.succeed(${plain}))`,
      /an Effect in one case and a plain value in another/,
    ],
  ])("%s", (_name, call, message) => {
    const e = expandOne(`${SERVICES}
interface Plain { find(id: string): Effect.Effect<string> }
interface Config { a: number }
const Config = { a: 1 };
type Alias = UserRepo;
declare const flag: boolean;
class Clock extends Context.Tag("Clock")<Clock, { now(): number }>() {}
export const live = ${call};`);
    expect(e.errors).toHaveLength(1);
    expect(e.errors[0]).toMatch(message);
  });

  it("both spellings on one const", () => {
    const e = expandOne(
      `${SERVICES}\n@layer(Database)${DATABASE_LIVE}`.replace(
        "\nexport const databaseLive",
        "\nconst databaseLive"
      )
    );
    expect(e.errors).toHaveLength(1);
    expect(e.errors[0]).toMatch(/already a layer<…>\(…\): remove the @layer decorator/);
  });

  it.each([
    ["class Live {}", /@layer can only be applied to const declarations/],
    ["const a = {}, b = {};", /needs exactly one declaration/],
  ])("the decorator in a wrong place has only its own error: %s", (target, message) => {
    const e = expandOne(`${SERVICES}\n@layer(Database)\n${target}`);
    expect(e.errors).toHaveLength(1);
    expect(e.errors[0]).toMatch(message);
  });

  it("a declaration without an initializer is no layer", () => {
    const e = expandOne(`${SERVICES}
declare const databaseLive: Layer.Layer<Database>;
export const app = resolveLayer<Database>();`);
    expect(e.errors).toHaveLength(1);
    expect(e.errors[0]).toMatch(/\[EFFECT001\] No layer provides `Database`/);
  });

  it("another function called layer is left alone", () => {
    const e = expand({
      "own.ts": `export function layer<T>(value: T): T { return value; }\n`,
      "other.d.ts": `declare module "other-package" { export function layer<T>(value: T): T; }\n`,
      "b.ts": `import { layer } from "other-package";
export const theirs = layer<{ a: number }>({ a: 1 });
`,
      "a.ts": `import { Effect } from "effect";
import { service, resolveLayer } from "@typesugar/effect";
import { layer } from "./own.js";
${DATABASE}
const runtime = { layer: <T>(value: T): T => value };
export const mine = layer<Database>({ query: (s) => Effect.succeed(s) });
export const method = runtime.layer<Database>({ query: (s) => Effect.succeed(s) });
export const app = resolveLayer<Database>();`,
    });
    expect(e.code["b.ts"]).toContain("theirs = layer<{");
    expect(e.code["a.ts"]).toContain("mine = layer<Database>(");
    expect(e.code["a.ts"]).toContain("method = runtime.layer<Database>(");
    expect(e.errors).toHaveLength(1);
    expect(e.errors[0]).toMatch(/\[EFFECT001\]/);
  });

  it("throws where the transformer did not run", () => {
    expect(() => layerPlaceholder<{ a: number }>({ a: 1 })).toThrow(/not transformed/);
  });
});

describe("types", () => {
  // The tags are declared by hand, as the expanded code has them.
  const declared = `import { Context, Effect, Layer, Scope } from "effect";
import { layer } from "@typesugar/effect";
interface Database { query(sql: string): Effect.Effect<string> }
interface UserRepo { find(id: string): Effect.Effect<string> }
class DatabaseTag extends Context.Tag("Database")<Database, Database>() {}
class DbError { readonly _tag = "DbError"; }
class Clock extends Context.Tag("Clock")<Clock, { now(): number }>() {}
const program = Effect.gen(function* () {
  const db = yield* DatabaseTag;
  return { find: (id: string) => db.query(id) };
});
const failing = Effect.zipRight(Effect.fail(new DbError()), program);
const resource = Effect.acquireRelease(program, () => Effect.void);
`;

  it("plain tsc accepts the form, and types the layer", () => {
    expect(
      typeErrors({
        "a.ts": `${declared}
export const db: Layer.Layer<Database> = layer<Database>({ query: (sql) => Effect.succeed(sql.trim()) });
export const repo: Layer.Layer<UserRepo, never, Database> = layer<UserRepo, [Database]>(program);
export const fails: Layer.Layer<UserRepo, DbError, Database> = layer<UserRepo, [Database], DbError>(failing);
export const scoped: Layer.Layer<UserRepo, never, Database> = layer<UserRepo, [Database]>(resource);
export const clock: Layer.Layer<Clock> = layer<typeof Clock>({ now: () => 1 });
export const done: Effect.Effect<string> = Effect.provide(Effect.flatMap(DatabaseTag, (d) => d.query("")), db);
`,
      })
    ).toEqual([]);
  });

  it("plain tsc takes what typeof a tag identifies as from the wired layer", () => {
    const source = (wiring: string) => `${HEAD}
interface Pool { name(): string }
const Primary = Context.GenericTag<Pool>("Primary");
class Clock extends Context.Tag("Clock")<Clock, { now(): number }>() {}
const poolLive = layer<typeof Primary>({ name: () => "p" });
const clockLive = layer<typeof Clock>({ now: () => 5 });
const both = Effect.zipWith(Primary, Clock, (p, c) => p.name() + c.now());
export const prog: Effect.Effect<string> = Effect.provide(both, ${wiring});
`;
    for (const wiring of [
      "resolveLayer<typeof Primary | typeof Clock>()",
      "layerMake<typeof Primary | typeof Clock>(poolLive, clockLive)",
      "layerMake<Pool | Clock>(poolLive, clockLive)",
    ]) {
      expect(typeErrors({ "a.ts": source(wiring) })).toEqual([]);
      const e = expandOne(source(wiring));
      expect(e.errors).toEqual([]);
      expect(Effect.runSync(run(e.code).prog)).toBe("p5");
    }
    const missing = typeErrors({ "a.ts": source("resolveLayer<typeof Primary>()") });
    expect(missing).toEqual([expect.stringMatching(/Clock/)]);
  });

  it.each([
    ["a missing requirement", "layer<UserRepo>(program)", /'Effect<.*Database>' is not assignable/],
    ["a wrong requirement", "layer<UserRepo, [typeof Clock]>(program)", /is not assignable/],
    ["a missing error", "layer<UserRepo, [Database]>(failing)", /DbError.* is not assignable/s],
    ["a missing member", "layer<UserRepo>({})", /is not assignable/],
    ["a misspelt requirement", "layer<UserRepo, [Databse]>(program)", /Cannot find name 'Databse'/],
    ["a misspelt service", "layer<UserRep>(program)", /Cannot find name 'UserRep'/],
  ])("plain tsc rejects %s", (_name, call, message) => {
    const errors = typeErrors({ "a.ts": `${declared}export const live = ${call};` });
    expect(errors).toHaveLength(1);
    expect(errors[0]).toMatch(message);
  });

  it("an @service tag identifies as its interface in the expanded code", () => {
    const e = expandOne(`${SERVICES}${DATABASE_LIVE}${REPO_LIVE}
export const app: Layer.Layer<UserRepo> = Layer.provide(userRepoLive, databaseLive);
export const needs: Effect.Effect<string, never, UserRepo> = UserRepo.find("1");
export const prog: Effect.Effect<string> = Effect.provide(needs, app);
`);
    expect(e.errors).toEqual([]);
    expect(e.code["a.ts"]).toMatch(/Context\.Tag\("[^"]*UserRepo"\)<UserRepo, /);
    expect(typeErrors(e.code)).toEqual([]);
    expect(Effect.runSync(run(e.code).prog)).toBe("rows for user 1");
  });

  // The Effect uses a generated tag, so only the expanded code has its types.
  it.each([
    ["a missing requirement", "layer<UserRepo>(repo)", /does not satisfy .*Database/s],
    ["a wrong requirement", "layer<UserRepo, [Other]>(repo)", /does not satisfy .*Database/s],
    ["a missing error", "layer<UserRepo, [Database]>(failing)", /does not satisfy .*DbError/s],
    ["a right list", "layer<UserRepo, [Database, Other], DbError>(failing)", undefined],
    ["a list behind an alias", "layer<UserRepo, Deps>(repo)", undefined],
  ])("the expanded code checks %s against the Effect", (_name, call, message) => {
    const e = expandOne(`${SERVICES}
/** @service */
interface Other { query(sql: string): Effect.Effect<string> }
type Deps = [typeof Clock, Database];
class Clock extends Context.Tag("Clock")<Clock, { now(): number }>() {}
class DbError { readonly _tag = "DbError"; }
const repo = ${REPO_GEN};
const failing = Effect.zipRight(Effect.fail(new DbError()), repo);
export const live = ${call};
`);
    expect(e.errors).toEqual([]);
    const errors = typeErrors(e.code);
    expect(errors).toHaveLength(message ? 1 : 0);
    if (message) expect(errors[0]).toMatch(message);
  });

  describe("services with members in common", () => {
    const READER = `${HEAD}
/** @service */
export interface Reader { read(): Effect.Effect<string> }
/** @service */
export interface Store { read(): Effect.Effect<string>; write(s: string): Effect.Effect<void> }
export const readerLive = layer<Reader>({ read: () => Effect.succeed("r") });
export const both = Effect.gen(function* () {
  yield* (yield* StoreTag).write("x");
  return yield* (yield* ReaderTag).read();
});
`;

    it("one does not stand in for the other", () => {
      const e = expandOne(`${READER}
class Out extends Context.Tag("Out")<Out, number>() {}
export const wrong: Effect.Effect<string> = Effect.provide(both, readerLive);
export const list = layer<typeof Out, [Reader]>(Effect.map(StoreTag, () => 1));
`);
      expect(e.errors).toEqual([]);
      const errors = typeErrors(e.code);
      expect(errors).toHaveLength(2);
      expect(errors[0]).toMatch(/'Effect<string, never, Store>' is not assignable/);
      expect(errors[1]).toMatch(/does not satisfy/);
    });

    it("nor do two of one shape in different modules", () => {
      const db = `${HEAD}${DATABASE}${DATABASE_LIVE}`;
      const e = expand({
        "x.ts": db,
        "y.ts": db,
        "a.ts": `import { Effect } from "effect";
import { databaseLive } from "./x.js";
import { Database } from "./y.js";
export const wrong: Effect.Effect<string> = Effect.provide(Database.query(""), databaseLive);
`,
      });
      expect(e.errors).toEqual([]);
      expect(typeErrors(e.code)).toEqual([expect.stringMatching(/Database' is not assignable/)]);
    });

    it("plain objects still implement them, and their keys are the members", () => {
      const e = expandOne(`${READER}
const plain: Store = { read: () => Effect.succeed("s"), write: () => Effect.void };
export const keys: Extract<keyof Store, string>[] = ["read", "write"];
export const app = Layer.merge(readerLive, Layer.succeed(StoreTag, plain));
export const prog: Effect.Effect<string> = Effect.provide(both, app);
`);
      expect(e.errors).toEqual([]);
      expect(typeErrors(e.code)).toEqual([]);
      expect(Effect.runSync(run(e.code).prog)).toBe("r");
    });

    it("one can extend another", () => {
      const e = expand({
        "lib.ts": READER,
        "a.ts": `import { Effect } from "effect";
import { service } from "@typesugar/effect";
import { Reader } from "./lib.js";
interface Mid extends Reader {}
/** @service */
export interface Cache extends Mid { clear(): Effect.Effect<void> }
/** @service */
export interface Log extends Reader { clear(): Effect.Effect<void> }
declare const log: Log;
export const reader: Reader = log;
export const wrong: Cache = log;
`,
      });
      expect(e.errors).toEqual([]);
      const errors = typeErrors(e.code);
      expect(errors).toHaveLength(1);
      expect(errors[0]).toMatch(/'Log' is not assignable to type 'Cache'/);
    });

    it("another declaration of one can be what extends another", () => {
      const e = expandOne(`${READER}
/** @service */
export interface Cache { clear(): Effect.Effect<void> }
export interface Cache extends Reader { size(): Effect.Effect<number> }
declare const cache: Cache, reader: Reader;
export const fits: Reader = cache;
export const wrong: Cache = Object.assign({ clear: () => Effect.void, size: () => Effect.succeed(1) }, null! as Store);
`);
      expect(e.errors).toEqual([]);
      const errors = typeErrors(e.code);
      expect(errors).toHaveLength(1);
      expect(errors[0]).toMatch(/is not assignable to type 'Cache'/);
    });

    it("one can extend a type made from another", () => {
      const e = expandOne(`${READER}
interface Plain { size: number }
/** @service */
export interface Few extends Omit<Store, "write">, Plain { a(): Effect.Effect<void> }
/** @service */
export interface Frozen extends Readonly<Store> { a(): Effect.Effect<void> }
/** @service */
export interface Both extends Reader, Store { a(): Effect.Effect<void> }
/** @service */
export interface Box<T> { get(): Effect.Effect<T> }
/** @service */
export interface OpenBox<T> extends Box<T> { a(): Effect.Effect<void> }
declare const frozen: Frozen, two: Both, box: OpenBox<string>;
export const fits: [Store, Reader, Store, Box<string>] = [frozen, two, two, box];
export const wrong: Few = Object.assign({ size: 1, a: () => Effect.void }, null! as Store);
`);
      expect(e.errors).toEqual([]);
      const errors = typeErrors(e.code);
      expect(errors).toHaveLength(1);
      expect(errors[0]).toMatch(/is not assignable to type 'Few'/);
    });

    it("the implementation of one that extends another has the members of both", () => {
      const e = expandOne(`${READER}
/** @service */
export interface Cache extends Reader { size(): Effect.Effect<number> }
export const app = layer<Cache>({ read: () => Effect.succeed("c"), size: () => Effect.succeed(1) });
export const prog = Effect.flatMap(CacheTag, (c) => Effect.zip(c.read(), c.size()));
`);
      expect(e.errors).toEqual([]);
      expect(typeErrors(e.code)).toEqual([]);
      expect(provided(run(e.code))).toEqual(["c", 1]);
    });

    it("the implementation of one declared twice has the members of both", () => {
      const e = expandOne(`${READER}
/** @service */
export interface Cache { size(): Effect.Effect<number> }
export interface Cache { clear(): Effect.Effect<string> }
export const app = layer<Cache>({ size: () => Effect.succeed(1), clear: () => Effect.succeed("c") });
export const prog = Effect.flatMap(CacheTag, (c) => c.clear());
`);
      expect(e.errors).toEqual([]);
      expect(typeErrors(e.code)).toEqual([]);
      expect(provided(run(e.code))).toBe("c");
      expect(e.code["a.ts"]).toMatch(/Reader"\)<Reader, \{/);
    });

    it("a published one can be extended, and its tag names it", () => {
      const dts = declarationsOf(expandOne(READER).code["a.ts"]);
      const e = expand({
        "lib.d.ts": dts,
        "a.ts": `import { Effect } from "effect";
import { service, layer, layerMake } from "@typesugar/effect";
import { Reader, ReaderTag } from "./lib.js";
/** @service */
export interface Cache extends Reader { clear(): Effect.Effect<void> }
const readerLive = layer<typeof ReaderTag>({ read: () => Effect.succeed("p") });
export const app = layerMake<Reader>(readerLive);
`,
      });
      expect(e.errors).toEqual([]);
      expect(typeErrors({ "a.ts": e.code["a.ts"], "lib.d.ts": dts })).toEqual([]);
      const cache = declarationsOf(e.code["a.ts"].replaceAll("./lib.js", "./a.js"));
      expect(cache).toMatch(/Cache": true;?\s*\} & \(Reader extends/);
    });
  });
});
