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
  baseUrl: DIR,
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
}

/** Expand every file of the project, in the order given. */
function expand(files: Files, order = Object.keys(files)): Expanded {
  project = new Map(Object.entries(files).map(([rel, text]) => [path.join(DIR, rel), text]));
  const roots = [...project.keys()];
  const key = roots.join("\n");
  const pipeline = pipelines.get(key) ?? new TransformationPipeline(OPTIONS, roots, host);
  pipelines.set(key, pipeline);
  for (const f of roots) pipeline.invalidate(f);
  const out: Expanded = { code: {}, errors: [] };
  for (const rel of order) {
    const result = pipeline.transform(path.join(DIR, rel));
    out.code[rel] = result.code;
    for (const d of result.diagnostics ?? []) {
      if (d.severity === "error") out.errors.push(String(d.message ?? d.messageText));
    }
  }
  return out;
}

const expandOne = (source: string): Expanded => expand({ "a.ts": source });

/** The lib and `effect`, parsed once for every type test. */
const parsed = new Map<string, ts.SourceFile | undefined>();
let previous: ts.Program | undefined;

/** The type errors of a project, each as `file: message`. */
function typeErrors(files: Files): string[] {
  const texts = new Map(Object.entries(files).map(([rel, text]) => [path.join(DIR, rel), text]));
  const compilerHost = ts.createCompilerHost(OPTIONS);
  const { getSourceFile } = compilerHost;
  compilerHost.fileExists = (f) => texts.has(f) || ts.sys.fileExists(f);
  compilerHost.readFile = (f) => texts.get(f) ?? ts.sys.readFile(f);
  compilerHost.getSourceFile = (f, lang) => {
    const text = texts.get(f);
    if (text !== undefined) return ts.createSourceFile(f, text, lang);
    if (!parsed.has(f)) parsed.set(f, getSourceFile(f, lang));
    return parsed.get(f);
  };
  const program = ts.createProgram([...texts.keys()], OPTIONS, compilerHost, previous);
  previous = program;
  return [...texts.keys()].flatMap((f) =>
    ts
      .getPreEmitDiagnostics(program, program.getSourceFile(f))
      .map((d) => `${path.basename(f)}: ${ts.flattenDiagnosticMessageText(d.messageText, "\n")}`)
  );
}

/** Run `entry` of the expanded project; returns its exports. */
function run(code: Files, entry = "a.ts"): Record<string, any> {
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
      if (spec === "effect") return req("effect");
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
    ["Effect.scoped", `Effect.scoped(Effect.succeed(plain))`, "scoped", "p x"],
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
    const compact = (e: Expanded) => e.code["a.ts"].replace(/[\s;]+/g, "");
    expect(compact(call)).toBe(compact(decorator));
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
  });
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
    expect(e.code["repo.ts"]).toContain("Layer.effect(UserRepo.Tag, ");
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

    const namespace = expand({
      "a/db.ts": FILES["a/db.ts"],
      "t.ts": live(`import type * as A from "./a/db.js";`, "A.Database"),
    });
    expect(namespace.errors).toHaveLength(1);
    expect(namespace.errors[0]).toMatch(/'A' is imported with 'import type'.*Import 'DatabaseTag'/);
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
});
