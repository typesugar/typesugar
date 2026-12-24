/**
 * `@service` and `layer<…>(…)` are found by declaration identity, not by name.
 *
 * - Two modules that each declare an `@service Database` with its own
 *   `layer` never collide: `resolveLayer<R>()` and `layerMake<R>()` pick the
 *   layer of the `Database` the consumer actually names.
 * - A renamed import of a service (`Database as Db`), of a layer
 *   (`databaseLive as dbA`) and of the `layer` decorator itself
 *   (`layer as provide`) all work.
 * - The order files are transformed in does not matter: a consumer
 *   transformed before the files that declare its services and layers gets
 *   the same output.
 *
 * Drives the real pipeline over a project held in memory, then transpiles and EXECUTES every output against the installed `effect`.
 */

import { describe, it, expect, afterAll } from "vitest";
import * as ts from "typescript";
import * as path from "path";
import * as fs from "fs";
import * as os from "os";
import { createRequire } from "module";
import { fileURLToPath } from "url";
import { Effect } from "effect";
import "../src/macros.js";
import { serviceTagKey } from "../src/macros/service.js";
// @ts-ignore -- the transformer is not a dependency of this package; load its built pipeline directly
import { TransformationPipeline } from "../../transformer/dist/pipeline.js";

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..", "..");
const req = createRequire(import.meta.url);

/** A module declaring `@service Database` and a layer whose rows are tagged `tag`. */
function databaseModule(tag: string): string {
  return `import { Effect } from "effect";
import { service, layer } from "@typesugar/effect";

/** @service */
export interface Database {
  query(sql: string): Effect.Effect<string>;
}

export const databaseLive = layer<Database>({
  query: (sql: string) => Effect.succeed("${tag}:" + sql),
});
`;
}

const FILES: Record<string, string> = {
  "src/a/db.ts": databaseModule("a"),
  "src/b/db.ts": databaseModule("b"),
  // a's Database through a renamed import; `layer` renamed too.
  "src/repo.ts": `import { Effect } from "effect";
import { service, layer as provide } from "@typesugar/effect";
import { Database as Db } from "./a/db.js";

/** @service */
export interface UserRepo {
  find(id: string): Effect.Effect<string>;
}

export const userRepoLive = provide<UserRepo, [Db]>(Effect.gen(function* () {
  const db = yield* Db.Tag;
  return { find: (id: string) => db.query("user " + id) });
});
`,
  "src/app.ts": `import { Effect } from "effect";
import { resolveLayer, layerMake } from "@typesugar/effect";
import { databaseLive as dbA } from "./a/db.js";
import { databaseLive as dbB, Database as DbB } from "./b/db.js";
import { userRepoLive, UserRepo } from "./repo.js";

// UserRepo requires a's Database: only dbA provides it (dbB provides b's).
export const appLayer = resolveLayer<UserRepo>();
export const prog = Effect.flatMap(UserRepo.Tag, (r) => r.find("42"));

// b's Database, named through a renamed import.
export const bLayer = resolveLayer<DbB>();
export const progB = Effect.flatMap(DbB.Tag, (d) => d.query("x"));

// Explicit wiring: dbB is passed but provides a different Database.
export const made = layerMake<UserRepo>(userRepoLive, dbA);
`,
};

/**
 * Where the in-memory projects live: in the repository, so `effect` resolves,
 * but not under `packages/effect`, whose files count as this package's own.
 */
const DIR = path.join(repoRoot, "__identity__");
const OPTIONS: ts.CompilerOptions = {
  target: ts.ScriptTarget.ES2022,
  module: ts.ModuleKind.ESNext,
  moduleResolution: ts.ModuleResolutionKind.Bundler,
  strict: true,
  skipLibCheck: true,
  types: [],
};

/** The current project's files, by absolute path. */
let project = new Map<string, string>();
const pipelines = new Map<string, any>();

/**
 * One pipeline for each list of files. Every call gets a new Program, which
 * reuses the parsed SourceFile of each file whose text is unchanged: the lib,
 * `effect`, and a project file that an earlier call had at the same path.
 */
function pipelineFor(files: Record<string, string>): any {
  project = new Map(Object.entries(files).map(([rel, text]) => [path.join(DIR, rel), text]));
  const roots = [...project.keys()];
  const key = roots.join("\n");
  let pipeline = pipelines.get(key);
  if (!pipeline) {
    pipeline = new TransformationPipeline(OPTIONS, roots, {
      readFile: (f: string) =>
        project.get(f) ?? (f.startsWith(DIR) ? undefined : ts.sys.readFile(f)),
      fileExists: (f: string) => project.has(f) || (!f.startsWith(DIR) && ts.sys.fileExists(f)),
    });
    pipelines.set(key, pipeline);
  }
  for (const f of roots) pipeline.invalidate(f);
  return pipeline;
}

interface Output {
  code: string;
  errors: string[];
}

/** Transform the project's files in `order` (one pipeline, one Program). */
function transformInOrder(order: string[], files = FILES): Record<string, Output> {
  return transformFiles(pipelineFor(files), DIR, order);
}

/**
 * Transform one copy of the project per order. Each copy has its own directory
 * and Program, so nothing recorded for a path, a SourceFile or a Program in one
 * order can be found in the next, which would hide a dependence on the order.
 */
function transformInOrders(orders: string[][], files = FILES): Record<string, Output>[] {
  const copies = orders.flatMap((_, i) =>
    Object.entries(files).map(([rel, text]) => [`copy${i}/${rel}`, text])
  );
  const pipeline = pipelineFor(Object.fromEntries(copies));
  return orders.map((order, i) => {
    const dir = path.join(DIR, `copy${i}`);
    pipeline.invalidate(path.join(dir, order[0]));
    return transformFiles(pipeline, dir, order);
  });
}

function transformFiles(pipeline: any, dir: string, order: string[]): Record<string, Output> {
  const out: Record<string, Output> = {};
  for (const rel of order) {
    const result = pipeline.transform(path.join(dir, rel));
    const diags: any[] = result.diagnostics ?? [];
    out[rel] = {
      code: result.code,
      errors: diags
        .filter((d) => d.severity === "error")
        .map((d) => String(d.message ?? d.messageText)),
    };
  }
  return out;
}

/** Transpile every output to CommonJS and run `entry` against the real `effect`. */
function run(outputs: Record<string, Output>, entry: string): Record<string, any> {
  const cache = new Map<string, Record<string, any>>();
  const load = (rel: string): Record<string, any> => {
    const cached = cache.get(rel);
    if (cached) return cached;
    const output = outputs[rel];
    if (!output) throw new Error(`no output for ${rel}`);
    const exports: Record<string, any> = {};
    cache.set(rel, exports);
    const js = ts.transpileModule(output.code, {
      compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
    }).outputText;
    const require = (spec: string): unknown => {
      if (spec === "effect") return req("effect");
      if (spec === "@typesugar/effect") return {};
      if (!spec.startsWith(".")) throw new Error(`unexpected runtime import of '${spec}'`);
      return load(path.posix.join(path.posix.dirname(rel), spec).replace(/\.js$/, ".ts"));
    };
    new Function("exports", "require", js)(exports, require);
    return exports;
  };
  return load(entry);
}

const DEFINING = ["src/a/db.ts", "src/b/db.ts", "src/repo.ts"];
const CONSUMERS = ["src/app.ts"];
const ORDERS: Array<[string, string[]]> = [
  ["defining files first", [...DEFINING, ...CONSUMERS]],
  ["consumer first", [...CONSUMERS, ...DEFINING]],
  ["interleaved", ["src/repo.ts", "src/app.ts", "src/b/db.ts", "src/a/db.ts"]],
];

describe("@service and layer are resolved by declaration identity", () => {
  let inEachOrder: Record<string, Output>[] | undefined;
  const outputsOf = (i: number): Record<string, Output> =>
    (inEachOrder ??= transformInOrders(ORDERS.map(([, order]) => order)))[i];

  for (const [i, [label]] of ORDERS.entries()) {
    it(`each same-named Database gets its own layer (${label})`, () => {
      const outputs = outputsOf(i);
      for (const [rel, o] of Object.entries(outputs)) expect(o.errors.join("\n"), rel).toBe("");
      const app = run(outputs, "src/app.ts");
      expect(Effect.runSync(Effect.provide(app.prog, app.appLayer))).toBe("a:user 42");
      expect(Effect.runSync(Effect.provide(app.progB, app.bLayer))).toBe("b:x");
      expect(Effect.runSync(Effect.provide(app.prog, app.made))).toBe("a:user 42");
      // Layers are referenced by the names the consumer imported them under.
      expect(outputs["src/app.ts"].code).toMatch(/appLayer = userRepoLive\.pipe\(.*dbA/s);
      expect(outputs["src/app.ts"].code).toMatch(/bLayer = dbB;/);
    });
  }

  it("transform order does not change any output", () => {
    for (const rel of Object.keys(FILES)) {
      // A service's key names its module, so it differs by the copy's directory alone.
      const codeOf = (i: number) => outputsOf(i)[rel].code.replaceAll(`/copy${i}/`, "/copy/");
      const first = codeOf(0);
      expect(first, rel).not.toContain(repoRoot);
      for (let i = 1; i < ORDERS.length; i++) expect(codeOf(i), rel).toBe(first);
    }
  });

  it("a renamed service import builds the layer on that service's own Tag", () => {
    const outputs = transformInOrder(DEFINING);
    expect(outputs["src/repo.ts"].code).toMatch(
      /const userRepoLive = Layer\.scoped\(UserRepo\.Tag,/
    );
    expect(outputs["src/a/db.ts"].code).toMatch(
      /const databaseLive = Layer\.succeed\(Database\.Tag,/
    );
  });

  it("a program that uses both same-named services gets each one's own implementation", () => {
    const outputs = transformInOrder(ORDERS[0][1], {
      ...FILES,
      "src/app.ts": `import { Effect } from "effect";
import { layerMake } from "@typesugar/effect";
import { databaseLive as liveA, Database as DbA } from "./a/db.js";
import { databaseLive as liveB, Database as DbB } from "./b/db.js";
export const live = layerMake<DbA | DbB>(liveA, liveB);
export const prog = Effect.gen(function* () {
  const a = yield* DbA.Tag;
  const b = yield* DbB.Tag;
  return [yield* a.query("x"), yield* b.query("x")];
});
`,
    });
    const app = run(outputs, "src/app.ts");
    expect(Effect.runSync(Effect.provide(app.prog, app.live))).toEqual(["a:x", "b:x"]);
  });

  it("does not use a layer the consumer does not import", () => {
    const files = {
      ...FILES,
      "src/app.ts": `import { resolveLayer } from "@typesugar/effect";
import { userRepoLive, UserRepo } from "./repo.js";
export const appLayer = resolveLayer<UserRepo>();
export const keep = userRepoLive;
`,
    };
    for (const order of [
      [...DEFINING, "src/app.ts"],
      ["src/app.ts", ...DEFINING],
    ]) {
      const outputs = transformInOrder(order, files);
      const errors = outputs["src/app.ts"].errors.join("\n");
      expect(errors).toMatch(/\[EFFECT001\] No layer provides `Database`/);
      // Names the provider of a's Database only: b's is a different service.
      expect(errors).toMatch(/databaseLive \(.*[\\/]a[\\/]db\.ts\)/);
      expect(errors).not.toMatch(/[\\/]b[\\/]db\.ts/);
    }
  });

  it("another module's resolveLayer and layerMake stay calls", () => {
    const calls = ["layerMake", "resolveLayer"].map((n) => `export const ${n}d = ${n}<Db>();`);
    const { code, errors } = transformInOrder(["src/app.ts"], {
      ...FILES,
      "src/own.ts": `export const layerMake = <T>() => 1;\nexport const resolveLayer = <T>() => 2;\n`,
      "src/app.ts": `import { layerMake, resolveLayer } from "./own.js";
import { type Database as Db, databaseLive } from "./a/db.js";
${calls.join("\n")}
void databaseLive;
`,
    })["src/app.ts"];
    expect(errors).toEqual([]);
    for (const call of calls) expect(code).toContain(call);
  });
});

describe("serviceTagKey", () => {
  const keyIn = (cwd: string, file: string, files: string[] = [file]) =>
    serviceTagKey(file, "Database", {
      getCurrentDirectory: () => cwd,
      getSourceFiles: () => files.map((f) => ts.createSourceFile(f, "", ts.ScriptTarget.Latest)),
      isSourceFileFromExternalLibrary: () => false,
    });
  const dirs: string[] = [];
  afterAll(() => {
    for (const d of dirs) fs.rmSync(d, { recursive: true, force: true });
  });
  /** A directory on disk with a package.json of this name in each listed subdirectory. */
  function withPackages(names: Record<string, string | undefined>): string {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "effect-service-key-"));
    dirs.push(dir);
    for (const [rel, name] of Object.entries(names)) {
      fs.mkdirSync(path.join(dir, rel), { recursive: true });
      fs.writeFileSync(path.join(dir, rel, "package.json"), JSON.stringify({ name }));
    }
    return dir;
  }

  it("is the package, the module's path in it and the name, wherever the build runs", () => {
    const dir = withPackages({ ".": "my-app", "src/esm": undefined });
    expect(keyIn("/elsewhere", `${dir}/src/db/index.ts`)).toBe("my-app/src/db/index/Database");
    // A package.json without a name is not a package of its own.
    expect(keyIn(dir, `${dir}/src/esm/db.mts`)).toBe("my-app/src/esm/db/Database");
  });

  it("is the same in a checkout nested in another checkout of the package", () => {
    const dir = withPackages({ ".": "my-app", "worktrees/f1": "my-app" });
    expect(keyIn(dir, `${dir}/worktrees/f1/src/db.ts`)).toBe("my-app/src/db/Database");
  });

  it("starts at the directory the program's files share when no package has a name", () => {
    const files = [
      "/no-package/app/a/db.ts",
      "/no-package/app/b/db.ts",
      "/no-package/types/global.d.ts",
    ];
    expect(files.slice(0, 2).map((f) => keyIn("/elsewhere", f, files))).toEqual([
      "a/db/Database",
      "b/db/Database",
    ]);
    expect(keyIn("/no-package/app", "a/db.ts", ["a/db.ts", "b/db.ts"])).toBe("a/db/Database");
    expect(keyIn("/", "input.ts")).toBe("input/Database");
    expect(keyIn("/", "/a/db.ts", ["/a/db.ts", "/b/db.ts"])).toBe("a/db/Database");
    expect(keyIn("C:/", "C:/a/db.ts", ["C:/a/db.ts", "D:/b/db.ts"])).toBe("a/db/Database");
    expect(keyIn("C:\\p", "C:\\p\\a\\db.ts", ["C:\\p\\a\\db.ts", "C:\\p\\main.ts"])).toBe(
      "a/db/Database"
    );
  });
});

describe("messages name a service by its own name", () => {
  it("when a module the consumer never imports declares another of that name", () => {
    const files = {
      // Before b's in the program's order, and unrelated to the consumer.
      "src/a/db.ts": databaseModule("a"),
      "src/b/db.ts": databaseModule("b"),
      "src/repo.ts": FILES["src/repo.ts"].replace("./a/db.js", "./b/db.js"),
      "src/app.ts": `import { resolveLayer } from "@typesugar/effect";
import { userRepoLive, UserRepo } from "./repo.js";
export const appLayer = resolveLayer<UserRepo>();
export const keep = userRepoLive;
`,
    };
    const errors = transformInOrder(["src/app.ts"], files)["src/app.ts"].errors.join("\n");
    expect(errors).toMatch(/\[EFFECT001\] No layer provides `Database`/);
    expect(errors).toMatch(/databaseLive \(.*[\\/]b[\\/]db\.ts\)/);
  });
});

/** A module declaring `@service Database` and its layer, importing the decorators with `importLine`. */
function databaseWith(importLine: string, tag = "a"): string {
  return `import { Effect } from "effect";
${importLine}

/** @service */
export interface Database {
  query(sql: string): Effect.Effect<string>;
}

export const databaseLive = layer<Database>({
  query: (sql: string) => Effect.succeed("${tag}:" + sql),
});
`;
}

const CONSUME_DATABASE = `import { Effect } from "effect";
import { resolveLayer } from "@typesugar/effect";
import { databaseLive, Database } from "./a/db.js";
export const live = resolveLayer<Database>();
export const prog = Effect.flatMap(Database.Tag, (d) => d.query("x"));
void databaseLive;
`;

/** No errors in any file, and `prog` provided with `live` runs to `expected`. */
function expectRuns(files: Record<string, string>, expected = "a:x"): Record<string, Output> {
  const outputs = transformInOrder(Object.keys(files), files);
  for (const [rel, o] of Object.entries(outputs)) expect(o.errors.join("\n"), rel).toBe("");
  const app = run(outputs, "src/app.ts");
  expect(Effect.runSync(Effect.provide(app.prog, app.live))).toBe(expected);
  return outputs;
}

describe("@service and layer are resolved through the checker", () => {
  it("through the project's own re-export of @typesugar/effect", () => {
    const outputs = expectRuns({
      "src/fx.ts": `export { service, layer } from "@typesugar/effect";\n`,
      "src/a/db.ts": databaseWith(
        `import "@typesugar/effect";\nimport { service, layer } from "../fx.js";`
      ),
      "src/app.ts": CONSUME_DATABASE,
    });
    expect(outputs["src/app.ts"].code).toMatch(/export const live = databaseLive;/);
  });

  it("through an export * barrel, renamed on import", () => {
    expectRuns({
      "src/fx.ts": `export * from "@typesugar/effect";\n`,
      "src/a/db.ts": databaseWith(
        `import "@typesugar/effect";\nimport { service, layer as provide } from "../fx.js";`
      ).replace("= layer<Database>(", "= provide<Database>("),
      "src/app.ts": CONSUME_DATABASE,
    });
  });

  it("a function named layer that the project declares itself makes no layer", () => {
    const files = {
      "src/a/db.ts": `import { Effect } from "effect";
import { service } from "@typesugar/effect";
function layer<T>(impl: T): T { return impl; }
/** @service */
export interface Database { query(sql: string): Effect.Effect<string>; }
export const databaseLive = layer<Database>({ query: (sql: string) => Effect.succeed("a:" + sql) });
`,
      "src/app.ts": CONSUME_DATABASE,
    };
    const outputs = transformInOrder(Object.keys(files), files);
    expect(outputs["src/app.ts"].errors.join("\n")).toMatch(
      /\[EFFECT001\] No layer provides `Database`/
    );
  });
});

describe("resolveLayer reaches layers through a namespace import", () => {
  it("composes `A.databaseLive`", () => {
    const outputs = expectRuns({
      "src/a/db.ts": databaseWith(`import { service, layer } from "@typesugar/effect";`),
      "src/app.ts": `import { Effect } from "effect";
import { resolveLayer } from "@typesugar/effect";
import * as A from "./a/db.js";
export const live = resolveLayer<A.Database>();
export const prog = Effect.flatMap(A.Database.Tag, (d) => d.query("x"));
`,
    });
    expect(outputs["src/app.ts"].code).toMatch(/export const live = A\.databaseLive;/);
  });
});

describe("a layer of a service imported with import type", () => {
  const SERVICE = `import { Effect } from "effect";
import { service } from "@typesugar/effect";
/** @service */
export interface Database {
  query(sql: string): Effect.Effect<string>;
}
`;
  const consumer = (imports: string) => `import { Effect } from "effect";
import { layer, resolveLayer } from "@typesugar/effect";
${imports}

export const databaseLive = layer<Database>({ query: (sql: string) => Effect.succeed("a:" + sql) });
export const live = resolveLayer<Database>();
`;

  it("builds the layer on the tag value the file imports (under its own name)", () => {
    const outputs = expectRuns({
      "src/a/svc.ts": SERVICE,
      "src/app.ts":
        consumer(`import type { Database } from "./a/svc.js";
import { DatabaseTag as DbTag } from "./a/svc.js";`) +
        `export const prog = Effect.flatMap(DbTag, (d) => d.query("x"));\n`,
    });
    expect(outputs["src/app.ts"].code).toMatch(/Layer\.succeed\(DbTag,/);
    expect(outputs["src/app.ts"].code).not.toMatch(/Database\.Tag/);
  });

  it("imports the tag from the service's module when the file has no value import of it", () => {
    for (const imports of [
      `import type { Database } from "./a/svc.js";`,
      `import { type Database } from "./a/svc.js";`,
    ]) {
      const outputs = expectRuns({
        "src/a/svc.ts": SERVICE,
        "src/app.ts":
          consumer(imports) +
          `export const prog = Effect.flatMap(Effect.context<never>(), () => Effect.succeed("a:x"));\n`,
      });
      const code = outputs["src/app.ts"].code;
      expect(code).toMatch(/Layer\.succeed\(DatabaseTag,/);
      expect(code).toMatch(/import \{[^}]*\bDatabaseTag\b[^}]*\} from "\.\/a\/svc\.js"/);
      // The layer really is built on the service's tag.
      const app = run(outputs, "src/app.ts");
      const svc = run(outputs, "src/a/svc.ts");
      expect(
        Effect.runSync(
          Effect.provide(
            Effect.flatMap(svc.DatabaseTag, (d: any) => d.query("y")),
            app.live
          )
        )
      ).toBe("a:y");
    }
  });

  it("reports an error, not a dangling reference, when no tag value is reachable", () => {
    const files = {
      "src/a/svc.ts": SERVICE,
      "src/types.ts": `export type { Database } from "./a/svc.js";\n`,
      "src/app.ts": consumer(`import { Database } from "./types.js";`),
    };
    const out = transformInOrder(["src/app.ts"], files)["src/app.ts"];
    expect(out.errors.join("\n")).toMatch(
      /layer<Database>\(…\): 'Database' is imported with 'import type'/
    );
    expect(out.code).not.toMatch(/Database\.Tag/);
  });
});

describe("EFFECT003: several layers for one service", () => {
  const SERVICE = `import { Effect } from "effect";
import { service } from "@typesugar/effect";
/** @service */
export interface Database { query(sql: string): Effect.Effect<string>; }
`;
  const impl = (t: string) => `import { Effect } from "effect";
import { layer } from "@typesugar/effect";
import { Database } from "./svc.js";
export const ${t}Live = layer<Database>({ query: (sql: string) => Effect.succeed("${t}:" + sql) });
`;
  const APP = `import { Effect } from "effect";
import { resolveLayer, layerMake } from "@typesugar/effect";
import { Database } from "./svc.js";
import { prodLive } from "./prod.js";
import { testLive } from "./test.js";
export const live = resolveLayer<Database>();
`;

  it("resolveLayer reports both candidates whatever the program's file order, and picks neither", () => {
    for (const roots of [
      ["src/svc.ts", "src/prod.ts", "src/test.ts", "src/app.ts"],
      ["src/svc.ts", "src/test.ts", "src/prod.ts", "src/app.ts"],
    ]) {
      const source: Record<string, string> = {
        "src/svc.ts": SERVICE,
        "src/prod.ts": impl("prod"),
        "src/test.ts": impl("test"),
        "src/app.ts": APP,
      };
      const files = Object.fromEntries(roots.map((r) => [r, source[r]]));
      const out = transformInOrder(["src/app.ts"], files)["src/app.ts"];
      const errors = out.errors.join("\n");
      expect(errors).toMatch(/\[EFFECT003\] Multiple layers provide `Database`/);
      expect(errors).toMatch(/prodLive \(.*prod\.ts\)/);
      expect(errors).toMatch(/testLive \(.*test\.ts\)/);
      expect(out.code).toMatch(/export const live = Layer\.empty;/);
    }
  });

  it("a layer declared in the consumer's own file wins over an imported one", () => {
    const files = {
      "src/svc.ts": SERVICE,
      "src/prod.ts": impl("prod"),
      "src/app.ts": `import { Effect } from "effect";
import { layer, resolveLayer } from "@typesugar/effect";
import { Database } from "./svc.js";
import { prodLive } from "./prod.js";
export const localLive = layer<Database>({ query: (sql: string) => Effect.succeed("local:" + sql) });
export const live = resolveLayer<Database>();
void prodLive;
`,
    };
    const out = transformInOrder(["src/app.ts"], files)["src/app.ts"];
    expect(out.errors).toEqual([]);
    const live = out.code.match(/export const live = ([^;]*);/)?.[1] ?? "";
    expect(live).toMatch(/\blocalLive\b/);
    expect(live).not.toMatch(/\bprodLive\b/);
  });

  it("two layers declared in the consumer's own file are still EFFECT003", () => {
    const files = {
      "src/svc.ts": SERVICE,
      "src/app.ts": `import { Effect } from "effect";
import { layer, resolveLayer } from "@typesugar/effect";
import { Database } from "./svc.js";
export const oneLive = layer<Database>({ query: (sql: string) => Effect.succeed("one:" + sql) });
export const twoLive = layer<Database>({ query: (sql: string) => Effect.succeed("two:" + sql) });
export const live = resolveLayer<Database>();
`,
    };
    const out = transformInOrder(["src/app.ts"], files)["src/app.ts"];
    const errors = out.errors.join("\n");
    expect(errors).toMatch(/\[EFFECT003\]/);
    expect(errors).toMatch(/oneLive/);
    expect(errors).toMatch(/twoLive/);
  });

  it("layerMake<R>(oneOfThem) disambiguates; passing both is EFFECT003", () => {
    const files = {
      "src/svc.ts": SERVICE,
      "src/prod.ts": impl("prod"),
      "src/test.ts": impl("test"),
      "src/app.ts": `import { Effect } from "effect";
import { layerMake } from "@typesugar/effect";
import { Database } from "./svc.js";
import { prodLive } from "./prod.js";
import { testLive } from "./test.js";
export const live = layerMake<Database>(testLive);
export const both = layerMake<Database>(prodLive, testLive);
export const prog = Effect.flatMap(Database.Tag, (d) => d.query("x"));
void prodLive;
`,
    };
    const outputs = transformInOrder(Object.keys(files), files);
    const errors = outputs["src/app.ts"].errors.join("\n");
    expect(errors).toMatch(/\[EFFECT003\] Multiple layers provide `Database`/);
    expect(errors).toMatch(/Candidates: prodLive, testLive/);
    expect(outputs["src/app.ts"].code).toMatch(/export const live = testLive;/);
    const app = run(outputs, "src/app.ts");
    expect(Effect.runSync(Effect.provide(app.prog, app.live))).toBe("test:x");
  });
});
