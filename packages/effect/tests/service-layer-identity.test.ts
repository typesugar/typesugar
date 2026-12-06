/**
 * `@service` / `@layer` are found by declaration identity, not by name.
 *
 * - Two modules that each declare an `@service Database` with its own
 *   `@layer` never collide: `resolveLayer<R>()` and `layerMake<R>()` pick the
 *   layer of the `Database` the consumer actually names.
 * - A renamed import of a service (`Database as Db`), of a layer
 *   (`databaseLive as dbA`) and of the `layer` decorator itself
 *   (`layer as provide`) all work.
 * - The order files are transformed in does not matter: a consumer
 *   transformed before the files that declare its services and layers gets
 *   the same output.
 *
 * Drives the real pipeline over an on-disk project (one Program), then
 * transpiles and EXECUTES every output against the installed `effect`.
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
// @ts-ignore -- the transformer is not a dependency of this package; load its built pipeline directly
import { TransformationPipeline } from "../../transformer/dist/pipeline.js";

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..", "..");
const req = createRequire(import.meta.url);

/** A module declaring `@service Database` and a layer whose rows are tagged `tag`. */
function databaseModule(tag: string): string {
  return `import { Effect } from "effect";
import { service, layer } from "@typesugar/effect";

@service
export interface Database {
  query(sql: string): Effect.Effect<string>;
}

@layer(Database)
export const databaseLive = {
  query: (sql: string) => Effect.succeed("${tag}:" + sql),
};
`;
}

const FILES: Record<string, string> = {
  "src/a/db.ts": databaseModule("a"),
  "src/b/db.ts": databaseModule("b"),
  // a's Database through a renamed import; the layer decorator renamed too.
  "src/repo.ts": `import { Effect } from "effect";
import { service, layer as provide } from "@typesugar/effect";
import { Database as Db } from "./a/db.js";

@service
export interface UserRepo {
  find(id: string): Effect.Effect<string>;
}

@provide(UserRepo, { requires: [Db] })
export const userRepoLive = Effect.gen(function* () {
  const db = yield* Db.Tag;
  return { find: (id: string) => db.query("user " + id) };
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

const dirs: string[] = [];
afterAll(() => {
  for (const d of dirs) fs.rmSync(d, { recursive: true, force: true });
});

function makeProject(files: Record<string, string>): string {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "effect-layer-identity-")));
  dirs.push(dir);
  fs.symlinkSync(path.join(repoRoot, "node_modules"), path.join(dir, "node_modules"), "dir");
  for (const [rel, content] of Object.entries(files)) {
    const p = path.join(dir, rel);
    fs.mkdirSync(path.dirname(p), { recursive: true });
    fs.writeFileSync(p, content);
  }
  return dir;
}

interface Output {
  code: string;
  errors: string[];
}

/** Transform the project's files in `order` (one pipeline, one Program). */
function transformInOrder(order: string[], files = FILES): Record<string, Output> {
  const dir = makeProject(files);
  const roots = Object.keys(files).map((rel) => path.join(dir, rel));
  const pipeline = new TransformationPipeline(
    {
      target: ts.ScriptTarget.ES2022,
      module: ts.ModuleKind.ESNext,
      moduleResolution: ts.ModuleResolutionKind.Bundler,
      strict: true,
      skipLibCheck: true,
      types: [],
    },
    roots,
    {}
  );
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

describe("@service / @layer are resolved by declaration identity", () => {
  for (const [label, order] of ORDERS) {
    it(`each same-named Database gets its own layer (${label})`, () => {
      const outputs = transformInOrder(order);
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
    const first = transformInOrder(ORDERS[0][1]);
    for (const [, order] of ORDERS.slice(1)) {
      const other = transformInOrder(order);
      for (const rel of Object.keys(FILES)) {
        // Temp directories differ; outputs carry no absolute paths.
        expect(other[rel].code, rel).toBe(first[rel].code);
      }
    }
  });

  it("a renamed service import builds the layer on that service's own Tag", () => {
    const outputs = transformInOrder(DEFINING);
    expect(outputs["src/repo.ts"].code).toMatch(
      /const userRepoLive = Layer\.effect\(UserRepo\.Tag,/
    );
    expect(outputs["src/a/db.ts"].code).toMatch(
      /const databaseLive = Layer\.succeed\(Database\.Tag,/
    );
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
});
