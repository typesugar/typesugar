/**
 * Small projects built, edited and rebuilt by the real bundlers.
 *
 * Rollup and Vite come from Vitest's own dependencies. webpack isn't installed
 * in this repository, so its cases call the plugin's hooks.
 */

import { describe, it, expect, afterAll, beforeAll, vi } from "vitest";
import * as fs from "fs";
import * as path from "path";
import { createRequire } from "module";
import { pathToFileURL } from "url";
import * as esbuild from "esbuild";
import { unplugin, unpluginFactory, type TypesugarPluginOptions } from "../unplugin.js";

// The package's own Vitest config keeps the 5 s default.
vi.setConfig({ testTimeout: 30_000 });

const dirs: string[] = [];
afterAll(() => {
  for (const dir of dirs) fs.rmSync(dir, { recursive: true, force: true });
});

const TSCONFIG = {
  compilerOptions: {
    target: "ES2022",
    module: "ESNext",
    moduleResolution: "Bundler",
    lib: ["ES2022"],
    strict: true,
    skipLibCheck: true,
    types: [],
    // The fixtures import "./user.ts": Rollup looks for the name as written.
    allowImportingTsExtensions: true,
    noEmit: true,
  },
  include: ["src"],
};

/** A project inside the repository, so that `typesugar` resolves. */
function project(files: Record<string, string>) {
  const dir = fs.mkdtempSync(path.join(__dirname, "__fixture_bundlers_"));
  dirs.push(dir);
  const write = (rel: string, text: string) => {
    fs.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true });
    fs.writeFileSync(path.join(dir, rel), text);
  };
  write("tsconfig.json", JSON.stringify(TSCONFIG));
  for (const [rel, text] of Object.entries(files)) write(rel, text);
  return { dir, write, file: (rel: string) => path.join(dir, rel) };
}

const user = (fields: string) => `export interface User { ${fields} }\nexport const version = 1;\n`;

/** Imports a value and a type from user.ts, so user.ts is in the bundle too. */
const NAMES = `import { fieldNames } from "typesugar";
import { version, type User } from "./user.ts";
export const names = fieldNames<User>();
export { version };
`;

const TWO_ERRORS = `import { comptime } from "typesugar";
export const x = comptime(() => { throw new Error("boom"); });
export const y = comptime(() => { throw new Error("bang"); });
`;

/** `src/index.ts` calls a method whose function it can only import while `src/b.ts` imports it. */
function usesImportOfAnother() {
  const money = "node_modules/money";
  const entry = (name: string) => ({ types: `./${name}.d.ts`, default: `./${name}.js` });
  const exports = { ".": entry("index"), "./extra": entry("extra") };
  const others = `export const one = 1;\n`;
  const { write, file, dir } = project({
    "src/index.ts": `import { load } from "money";\nexport { one } from "./b.ts";\nexport const all = load.doubled();\n`,
    "src/b.ts": `export type {} from "money/extra";\n${others}`,
    [`${money}/package.json`]: JSON.stringify({ name: "money", type: "module", exports }),
    [`${money}/index.js`]: `export const load = 1;\n`,
    [`${money}/index.d.ts`]: `import type { Weight } from "./weight.js";\nexport declare const load: Weight;\n`,
    [`${money}/extra.js`]: `export const doubled = (self) => self * 2;\n`,
    [`${money}/extra.d.ts`]: `export { doubled } from "./weight.js";\n`,
    [`${money}/weight.d.ts`]: `/** @opaque number */
export interface Weight { doubled(): number }
export declare function doubled(self: Weight): number;\n`,
  });
  const isMoney = /^money(?:\/extra)?$/;
  const resolveId = (id: string) =>
    isMoney.test(id) ? file(`${money}/${id === "money" ? "index" : "extra"}.js`) : null;
  return { dir, file, write, resolveId, dropImport: () => write("src/b.ts", others) };
}

// Vite 7 is the one of Vitest 3, which other packages here use.
const vitest3 = createRequire(path.join(__dirname, "../../../collections/package.json"));
const vite7 = createRequire(vitest3.resolve("vitest/package.json"));

/** The exports of a bundle, by running it. */
async function run(code: string): Promise<Record<string, unknown>> {
  return import(/* @vite-ignore */ `data:text/javascript,${encodeURIComponent(code)}`);
}

describe("esbuild", () => {
  async function context(dir: string, options: TypesugarPluginOptions = {}) {
    const ctx = await esbuild.context({
      absWorkingDir: dir,
      entryPoints: ["src/index.ts"],
      bundle: true,
      write: false,
      format: "esm",
      logLevel: "silent",
      plugins: [unplugin.esbuild({ tsconfig: path.join(dir, "tsconfig.json"), ...options })],
    });
    const build = async () => run((await ctx.rebuild()).outputFiles[0].text);
    return { ctx, build };
  }

  it("a rebuild sees edits to a bundled file that a macro reads a type from", async () => {
    const { dir, write } = project({
      "src/index.ts": NAMES,
      "src/user.ts": user("id: number"),
    });
    const { ctx, build } = await context(dir, { strict: true });
    try {
      expect((await build()).names).toEqual(["id"]);
      write("src/user.ts", user("id: number; name: string"));
      expect((await build()).names).toEqual(["id", "name"]);
      write("src/user.ts", user("id: number; name: string; email: string"));
      expect((await build()).names).toEqual(["id", "name", "email"]);

      // `strict` checks the edited text as well.
      write("src/user.ts", `${user("id: number")}export const n: number = "text";\n`);
      await expect(build()).rejects.toThrow(/not assignable/);
      write("src/user.ts", user("id: number"));
      expect((await build()).names).toEqual(["id"]);
    } finally {
      await ctx.dispose();
    }
  });

  it("a rebuild reads the tsconfig again, after an error and after an edit", async () => {
    const { dir, write, file } = project({
      "src/index.ts": `import { cfg } from "typesugar";\nexport const mode = cfg("debug", () => "debug", () => "release");\n`,
      "base.json": `{ "compilerOptions": { "target": "nope" } }`,
    });
    fs.rmSync(file("tsconfig.json"));
    vi.spyOn(console, "error").mockImplementation(() => {});
    const { ctx, build } = await context(dir, { cfgConfig: { debug: true } });
    try {
      await expect(build()).rejects.toThrow(/Cannot read file/);
      write("tsconfig.json", `{ "extends": "./base.json", "include": ["src"] }`);
      await expect(build()).rejects.toThrow(/target/);
      write("base.json", JSON.stringify({ compilerOptions: TSCONFIG.compilerOptions }));
      expect((await build()).mode).toBe("debug");
      write("base.json", `{ "compilerOptions": { "target": "nope" } }`);
      await expect(build()).rejects.toThrow(/target/);
    } finally {
      vi.restoreAllMocks();
      await ctx.dispose();
    }
  });

  it("a rebuild reads the typesugar config file again after an edit", async () => {
    const { dir, write } = project({
      "src/index.ts": `import { comptime } from "typesugar";\nexport const x = comptime(() => 1);\n`,
      ".typesugarrc.json": `{ "requiredGuard": "warn" }`,
    });
    const { ctx } = await context(dir);
    const warnings = async () => (await ctx.rebuild()).warnings.map((w) => w.text);
    try {
      // TS9705: the file has no `import "typesugar/required"`.
      expect(await warnings()).toEqual([expect.stringContaining("typesugar/required")]);
      write(".typesugarrc.json", `{ "requiredGuard": "off" }`);
      expect(await warnings()).toEqual([]);
      // Not the defaults, which would build something else.
      write(".typesugarrc.json", `{ "requiredGuard": "off"`);
      await expect(ctx.rebuild()).rejects.toThrow(/typesugarrc\.json did not load/);
      write(".typesugarrc.json", `{ "requiredGuard": "off" }`);
      expect(await warnings()).toEqual([]);
    } finally {
      await ctx.dispose();
    }
  });

  it("a file that meets a broken config names the config files to watch", () => {
    const { dir, file } = project({ "src/index.ts": NAMES, "tsconfig.json": "{" });
    const hooks = unpluginFactory({ tsconfig: path.join(dir, "tsconfig.json") }, {
      framework: "esbuild",
    } as never) as Record<string, any>;
    const ctx = { addWatchFile: vi.fn(), error: vi.fn() };
    expect(hooks.transform.call(ctx, NAMES, file("src/index.ts"))).toBeNull();
    expect(ctx.addWatchFile).toHaveBeenCalledWith(file("tsconfig.json"));
    expect(ctx.error).toHaveBeenCalledWith(expect.stringContaining("failed to initialise"));
  });

  it("expands macros in .mts and .cts files, with the tsconfig of absWorkingDir", async () => {
    const paths = { "@/*": ["./src/*"] };
    const { dir } = project({
      "tsconfig.json": JSON.stringify({
        ...TSCONFIG,
        compilerOptions: { ...TSCONFIG.compilerOptions, paths },
      }),
      "src/index.ts": `export { names } from "./names.mts";\nexport { answer } from "./answer.cts";\n`,
      "src/names.mts": `import { fieldNames } from "typesugar";\nimport type { User } from "@/user.ts";\nexport const names = fieldNames<User>();\n`,
      "src/answer.cts": `import { comptime } from "typesugar";\nexport const answer = comptime(() => 6 * 7);\n`,
      "src/user.ts": user("id: number"),
    });
    const { ctx, build } = await context(dir, { tsconfig: undefined });
    try {
      expect(await build()).toMatchObject({ names: ["id"], answer: 42 });
    } finally {
      await ctx.dispose();
    }
  });

  it("matches relative globs under a symlinked absWorkingDir", async () => {
    const { dir } = project({
      "src/index.ts": `${NAMES}export { raw } from "./skipped.ts";\n`,
      "src/user.ts": user("id: number"),
      "src/skipped.ts": `export const raw: number = 1;\n`,
    });
    const link = `${dir}_link`;
    fs.symlinkSync(dir, link);
    dirs.push(link);
    const seen: string[] = [];
    const plugin = unplugin.raw({ include: ["src/**/*.ts"], exclude: ["src/skipped.ts"] }, {
      framework: "esbuild",
    } as never) as Record<string, any>;
    plugin.esbuild.config({ absWorkingDir: link });
    for (const root of [dir, link]) {
      for (const rel of ["src/index.ts", "src/skipped.ts", "other/a.ts"]) {
        if (plugin.transformInclude(path.join(root, rel))) seen.push(path.join(root, rel));
      }
    }
    expect(seen).toEqual([path.join(dir, "src/index.ts"), path.join(link, "src/index.ts")]);

    const { ctx, build } = await context(link, {
      tsconfig: undefined,
      include: ["src/**/*.ts"],
      exclude: ["src/skipped.ts"],
    });
    try {
      expect(await build()).toMatchObject({ names: ["id"], raw: 1 });
    } finally {
      await ctx.dispose();
    }
  });

  it("refuses one plugin object for builds with different working directories", async () => {
    const files = { "src/index.ts": NAMES, "src/user.ts": user("id: number") };
    const plugin = unplugin.esbuild();
    const build = (dir: string) =>
      esbuild.build({
        absWorkingDir: dir,
        entryPoints: ["src/index.ts"],
        bundle: true,
        write: false,
        format: "esm",
        logLevel: "silent",
        plugins: [plugin],
      });
    const { dir } = project(files);
    await build(dir);
    const link = `${dir}_link`;
    fs.symlinkSync(dir, link);
    dirs.push(link);
    await build(link);
    await expect(build(project(files).dir)).rejects.toThrow(
      /Call typesugar\(\) once for each build/
    );
  });

  it("reports each macro error with its position", async () => {
    const { dir } = project({ "src/index.ts": TWO_ERRORS });
    const { ctx } = await context(dir);
    const failure = await ctx.rebuild().then(
      () => undefined,
      (e: esbuild.BuildFailure) => e
    );
    await ctx.dispose();
    expect(failure?.errors.map((e) => [e.location?.line, e.location?.column])).toEqual([
      [2, 17],
      [3, 17],
    ]);
    expect(failure?.errors[0].text).toMatch(/boom/);
    expect(failure?.errors[0].location?.file).toMatch(/src\/index\.ts$/);
  });
});

// Neither is a dependency of this package: Vite is Vitest's, and Rollup is Vite's.
const vitestRequire = createRequire(createRequire(import.meta.url).resolve("vitest/package.json"));
const viteRequire = createRequire(vitestRequire.resolve("vite/package.json"));

describe("Rollup", () => {
  type Warning = { message: string };
  type Rollup = {
    rollup(options: Record<string, unknown>): Promise<{
      cache?: unknown;
      generate(o: Record<string, unknown>): Promise<{ output: Array<{ code: string; map: any }> }>;
    }>;
  };
  let rollup: Rollup["rollup"];
  beforeAll(async () => {
    ({ rollup } = (await import(
      pathToFileURL(viteRequire.resolve("rollup")).href
    )) as unknown as Rollup);
  });

  const bundle = (
    dir: string,
    options: TypesugarPluginOptions = {},
    later: unknown[] = [],
    earlier: unknown[] = []
  ) =>
    rollup({
      input: path.join(dir, "src/index.ts"),
      plugins: [
        ...earlier,
        unplugin.rollup({ tsconfig: path.join(dir, "tsconfig.json"), ...options }),
        ...later,
      ],
      onwarn: (_: Warning) => {},
    });

  it("bundles TypeScript files with and without macros, with a source map", async () => {
    const { dir, file } = project({
      "src/index.ts": `${NAMES}export { add } from "./add.ts";\n`,
      "src/user.ts": user("id: number; name: string"),
      "src/add.ts": `type N = number;\n\nexport function add(a: N, b: N): N {\n  return a + b;\n}\n`,
    });
    const { output } = await (await bundle(dir)).generate({ format: "es", sourcemap: true });
    const { names, add } = await run(output[0].code);
    expect(names).toEqual(["id", "name"]);
    expect((add as (a: number, b: number) => number)(2, 3)).toBe(5);
    const source = output[0].map.sources.findIndex((s: string) => s.endsWith("add.ts"));
    expect(output[0].map.sourcesContent[source]).toBe(fs.readFileSync(file("src/add.ts"), "utf8"));
  });

  /** Builds as Rollup's watch does: it says which file changed, and gives what the last build kept. */
  function watching(dir: string, earlier: unknown[] = []) {
    const input = path.join(dir, "src/index.ts");
    const tsconfig = path.join(dir, "tsconfig.json");
    const typesugar = unplugin.rollup({ tsconfig }) as unknown as {
      watchChange(id: string): void;
    };
    const transformed: string[] = [];
    const last = {
      name: "last",
      transform: (_: string, id: string) => void transformed.push(path.basename(id)),
    };
    const plugins = [...earlier, typesugar, last];
    let cache: unknown;
    return async (changed?: string): Promise<Record<string, unknown>> => {
      if (changed) typesugar.watchChange(changed);
      transformed.length = 0;
      const built = await rollup({ input, plugins, cache, onwarn: () => {} });
      cache = built.cache;
      const { output } = await built.generate({ format: "es" });
      return { ...(await run(output[0].code)), transformed: [...transformed] };
    };
  }

  it("a watch expands again after an edit to another file's import that it rests on", async () => {
    const { dir, file, resolveId, dropImport } = usesImportOfAnother();
    const build = watching(dir, [{ name: "money", resolveId }]);
    expect(await build()).toMatchObject({ all: 2 });
    expect(await build()).toMatchObject({ all: 2, transformed: [] });
    dropImport();
    await expect(build(file("src/b.ts"))).rejects.toThrow(/TS9228/);
  });

  it("a watch expands again once a package is there that a type comes from", async () => {
    const { dir, write } = project({
      "src/index.ts": NAMES,
      "src/user.ts": `import type { Id } from "ids";\nexport interface User extends Id { name: string }\nexport const version = 1;\n`,
    });
    const build = watching(dir);
    expect(await build()).toMatchObject({ names: ["name"] });
    expect(await build()).toMatchObject({ names: ["name"], transformed: [] });
    write("node_modules/ids/package.json", `{ "name": "ids", "types": "index.d.ts" }`);
    write("node_modules/ids/index.d.ts", `export interface Id { id: number }\n`);
    expect((await build()).names).toContain("id");
  });

  it("a watch expands again what only a build that failed had expanded", async () => {
    const { dir, write, file } = project({
      "src/index.ts": `export { names } from "./names.ts";\nexport { other } from "./other.ts";\n`,
      "src/names.ts": NAMES,
      "src/user.ts": `import type { Id } from "ids";\nexport interface User extends Id { name: string }\nexport const version = 1;\n`,
      "src/other.ts": "export const other = 1;\n",
    });
    const build = watching(dir);
    expect(await build()).toMatchObject({ names: ["name"] });
    write("node_modules/ids/package.json", `{ "name": "ids", "types": "index.d.ts" }`);
    write("node_modules/ids/index.d.ts", `export interface Id { id: number }\n`);
    write("src/other.ts", "export const other = ;\n");
    await expect(build(file("src/other.ts"))).rejects.toThrow();
    write("src/other.ts", "export const other = 2;\n");
    expect((await build(file("src/other.ts"))).names).toContain("id");
    expect((await build()).transformed).toEqual([]);
  });

  it("a watch keeps what it had of a JavaScript file, of one outside the tsconfig, and of many", async () => {
    const many = Array.from({ length: 1000 }, (_, i) => i);
    const { dir, write, file } = project({
      "src/index.ts": `import "./plain.js";\nexport { names } from "../outside/names.ts";\n${many.map((i) => `import "./many/${i}.js";\n`).join("")}`,
      "src/plain.js": "globalThis.isPlain = true;\n",
      "outside/names.ts": NAMES,
      "outside/user.ts": user("id: number"),
      ...Object.fromEntries(many.map((i) => [`src/many/${i}.js`, `globalThis.last = ${i};\n`])),
    });
    write(
      "tsconfig.json",
      JSON.stringify({ ...TSCONFIG, include: ["src/none.ts"], files: ["src/none.ts"] })
    );
    write("src/none.ts", "export {};\n");
    const build = watching(dir);
    expect(await build()).toMatchObject({ names: ["id"] });
    write("src/plain.js", "globalThis.isPlain = 1;\n");
    // A file rests on those that it imports.
    expect((await build(file("src/plain.js"))).transformed).toEqual(["index.ts", "plain.js"]);
    write("outside/user.ts", user("id: number; name: string"));
    const { names, transformed } = await build(file("outside/user.ts"));
    expect(names).toEqual(["id", "name"]);
    expect(transformed).not.toContain("plain.js");
    expect(transformed).not.toContain("0.js");
    expect(transformed).not.toContain("999.js");
  });

  it("gives later plugins a file's types, and Rollup the import paths as written", async () => {
    const compilerOptions = {
      ...TSCONFIG.compilerOptions,
      rewriteRelativeImportExtensions: true,
    };
    const { dir } = project({
      "tsconfig.json": JSON.stringify({ ...TSCONFIG, compilerOptions }),
      "src/index.ts": NAMES,
      "src/user.ts": user("id: number"),
    });
    const seen: string[] = [];
    const later = (edit: (code: string) => string) => ({
      name: "later",
      transform: (code: string) => {
        seen.push(code);
        return { code: edit(code), map: null };
      },
    });
    for (const edit of [(c: string) => c, (c: string) => `${c}\n// edited`]) {
      const built = await bundle(dir, {}, [later(edit)]);
      const { output } = await built.generate({ format: "es", sourcemap: true });
      expect(await run(output[0].code)).toMatchObject({ names: ["id"], version: 1 });
      const source = output[0].map.sources.findIndex((s: string) => s.endsWith("index.ts"));
      expect(output[0].map.sourcesContent[source]).toBe(NAMES);
    }
    expect(seen.filter((code) => code === user("id: number"))).toHaveLength(2);
  });

  it("expands macros that are members in a file whose text is rewritten, as written and as an earlier plugin left it", async () => {
    const { dir } = project({
      "src/index.ts": `import { config } from "typesugar";
import * as T from "typesugar";
/** @typeclass */
export interface Functor<F> { map<A, B>(fa: F<A>, f: (a: A) => B): F<B> }
export const members = [config.when("no.such.setting", "on", "off"), T.comptime(() => 6 * 7)];
`,
    });
    const earlier = {
      name: "earlier",
      transform: (code: string) => ({ code: `// edited\n${code}`, map: null }),
    };
    for (const before of [[], [earlier]]) {
      const { output } = await (await bundle(dir, {}, [], before)).generate({ format: "es" });
      expect(await run(output[0].code)).toMatchObject({ members: ["off", 42] });
    }
  });

  it("keeps the exports of a .cts file, and expands .mjs files under allowJs", async () => {
    const { dir, file } = project({
      "tsconfig.json": JSON.stringify({
        ...TSCONFIG,
        compilerOptions: { ...TSCONFIG.compilerOptions, allowJs: true },
      }),
      "src/index.ts": `export { answer } from "./answer.cts";\nexport { add } from "./add.cts";\nexport { js } from "./js.mjs";\n`,
      "src/answer.cts": `import { comptime } from "typesugar";\ntype N = number;\n\nexport const answer: N = comptime(() => 6 * 7);\nexport const last: N = 1;\n`,
      "src/add.cts": `export function add(a: number, b: number): number {\n  return a + b;\n}\n`,
      "src/js.mjs": `import { comptime } from "typesugar";\nexport const js = comptime(() => 1 + 1);\n`,
    });
    const { output } = await (await bundle(dir)).generate({ format: "es", sourcemap: true });
    const { answer, add, js } = await run(output[0].code);
    expect([answer, js]).toEqual([42, 2]);
    expect((add as (a: number, b: number) => number)(2, 3)).toBe(5);
    for (const name of ["answer.cts", "add.cts"]) {
      const source = output[0].map.sources.findIndex((s: string) => s.endsWith(name));
      expect(output[0].map.sourcesContent[source]).toBe(
        fs.readFileSync(file(`src/${name}`), "utf8")
      );
    }
  });

  it("strict adds nothing to the error of a build that has failed", async () => {
    const { dir } = project({
      "src/index.ts": `import { nope } from "./missing.ts";\nexport const x: number = nope;\n`,
    });
    const error: Error = await bundle(dir, { strict: true }).then(
      () => new Error("built"),
      (e) => e
    );
    expect(error.message).toMatch(/Could not resolve/);
    expect(error.message).not.toMatch(/Strict mode/);
  });
});

describe("Vite", () => {
  type Vite = {
    createServer(options: Record<string, unknown>): Promise<{
      transformRequest(url: string): Promise<{ code: string } | null>;
      watcher: { getWatched(): Record<string, string[]> };
      close(): Promise<void>;
    }>;
  };
  let vite: Vite;
  beforeAll(async () => {
    vite = (await import(pathToFileURL(viteRequire.resolve("vite")).href)) as unknown as Vite;
  });

  it("?raw, ?url and ?worker imports leave the file's types alone", async () => {
    const { dir } = project({
      "src/index.ts": NAMES,
      "src/user.ts": user("id: number; name: string"),
    });
    const server = await vite.createServer({
      root: dir,
      configFile: false,
      logLevel: "silent",
      server: { middlewareMode: true, watch: null, ws: false },
      optimizeDeps: { noDiscovery: true },
      plugins: [unplugin.vite()],
    });
    try {
      // Before index.ts, so that nothing has read user.ts as code yet.
      for (const query of ["raw", "url", "worker"]) {
        await server.transformRequest(`/src/user.ts?${query}`);
      }
      const index = await server.transformRequest("/src/index.ts");
      expect(index?.code).toContain(`["id", "name"]`);
    } finally {
      await server.close();
    }
  });

  it("a .cts file with a macro stays an ES module", async () => {
    const { dir } = project({
      "src/answer.cts": `import { comptime } from "typesugar";\nexport const answer = comptime(() => 6 * 7);\n`,
    });
    const server = await vite.createServer({
      root: dir,
      configFile: false,
      logLevel: "silent",
      server: { middlewareMode: true, watch: null, ws: false },
      optimizeDeps: { noDiscovery: true },
      plugins: [unplugin.vite()],
    });
    try {
      const answer = await server.transformRequest("/src/answer.cts");
      expect(answer?.code).toMatch(/export const answer = (\/\*.*\*\/ *)?42/);
    } finally {
      await server.close();
    }
  });

  it("the dev server expands again after an edit to a macro's dependency", async () => {
    const { dir, write } = project({
      "src/index.ts": NAMES,
      "src/user.ts": user("id: number"),
    });
    const server = await vite.createServer({
      root: dir,
      configFile: false,
      logLevel: "silent",
      server: { middlewareMode: true, ws: false },
      optimizeDeps: { noDiscovery: true },
      plugins: [unplugin.vite()],
    });
    const names = async () => (await server.transformRequest("/src/index.ts"))?.code;
    try {
      expect(await names()).toContain(`["id"]`);
      await vi.waitFor(
        async () => {
          // Each time: the watcher misses an edit made before it is ready.
          write("src/user.ts", user("id: number; name: string"));
          expect(await names()).toContain(`["id", "name"]`);
        },
        { timeout: 20_000, interval: 200 }
      );
    } finally {
      await server.close();
    }
  });

  it.each([
    { version: "5", from: viteRequire, change: "edit" },
    { version: "7", from: vite7, change: "edit" },
    { version: "7", from: vite7, change: "deletion" },
  ])(
    "$version's dev server expands again after a file's $change takes an import away that it rests on",
    async ({ version, from, change }) => {
      const { createServer } = (await import(pathToFileURL(from.resolve("vite")).href)) as Vite;
      const { dir, write, file, resolveId, dropImport } = usesImportOfAnother();
      expect(from("vite/package.json").version).toMatch(new RegExp(`^${version}\\.`));
      write(
        "src/index.ts",
        fs.readFileSync(file("src/index.ts"), "utf8").replace(/export \{.*\n/, "")
      );
      const server = await createServer({
        root: dir,
        configFile: false,
        logLevel: "silent",
        server: { middlewareMode: true, ws: false },
        optimizeDeps: { noDiscovery: true },
        plugins: [{ name: "money", enforce: "pre", resolveId }, unplugin.vite()],
      });
      const all = async () => (await server.transformRequest("/src/index.ts"))?.code;
      try {
        expect(await all()).toContain("doubled(load)");
        // The watcher misses an edit made before it has the file.
        const watched = () => server.watcher.getWatched()[path.dirname(file("src/b.ts"))];
        await vi.waitFor(() => expect(watched()).toContain("b.ts"), { timeout: 10_000 });
        if (change === "edit") dropImport();
        else fs.rmSync(file("src/b.ts"));
        await vi.waitFor(() => expect(all()).rejects.toThrow(/TS9228/), { timeout: 10_000 });
      } finally {
        await server.close();
      }
    }
  );
});

describe("Vite's hot updates", () => {
  const PART = (n: number) =>
    `export const part: number = ${n};\nif (import.meta.hot) import.meta.hot.accept();\n`;

  interface Environment {
    transformRequest(url: string): Promise<{ code: string } | null>;
    hot: { send(payload: { type: string }): void };
    moduleGraph: { invalidateAll(): void };
  }
  async function createServer(
    root: string,
    resolveId: (id: string) => string | null,
    plugin: object = unplugin.vite(),
    server = {}
  ) {
    const vite = (await import(pathToFileURL(vite7.resolve("vite")).href)) as {
      createServer(options: Record<string, unknown>): Promise<{
        transformRequest(url: string): Promise<{ code: string } | null>;
        watcher: { getWatched(): Record<string, string[]> };
        environments: { client: Environment; ssr: Environment };
        close(): Promise<void>;
      }>;
    };
    return vite.createServer({
      root,
      configFile: false,
      logLevel: "silent",
      server: { middlewareMode: true, ws: false, ...server },
      optimizeDeps: { noDiscovery: true },
      plugins: [{ name: "money", enforce: "pre", resolveId }, plugin],
    });
  }

  interface ViteHooks {
    hotUpdate(
      this: { environment: object },
      edit: { file: string; timestamp: number; modules: object[] }
    ): Array<{ id: string }> | undefined;
  }
  /** The files whose modules the plugin adds to those of `file`, which was edited at `timestamp`. */
  const namedAfter = (plugin: ViteHooks, environment: object, file: string, timestamp: number) =>
    plugin.hotUpdate
      .call({ environment }, { file, timestamp, modules: [] })
      ?.map(({ id }) => path.normalize(id));

  /** A server for a page that `main.ts` loads, and one that isn't open: `index.ts`. Gives what an edit sends. */
  async function serve(tsconfig: "listed" | "only references") {
    const { dir, file, write, resolveId } = usesImportOfAnother();
    write(
      "src/main.ts",
      `import { part } from "./part.ts";\nimport "./s.css";\nconsole.log(part);\n`
    );
    write("src/part.ts", PART(1));
    write("src/s.css", "a { width: 1px }\n");
    write("src/vite.d.ts", "interface ImportMeta { hot?: { accept(): void } }\n");
    if (tsconfig === "only references") {
      write("tsconfig.app.json", fs.readFileSync(file("tsconfig.json"), "utf8"));
      const { compilerOptions } = TSCONFIG;
      const references = [{ path: "./tsconfig.app.json" }];
      write("tsconfig.json", JSON.stringify({ files: [], references, compilerOptions }));
    }
    const server = await createServer(dir, resolveId);
    const { hot } = server.environments.client;
    const sent: string[] = [];
    hot.send = (payload) => void sent.push(payload.type);
    const open = async (...files: string[]) => {
      for (const f of files) await server.transformRequest(`/src/${f}`);
    };
    const page = ["main.ts", "part.ts", "s.css"];
    await open("b.ts", "index.ts", ...page);
    const watched = () => server.watcher.getWatched()[path.dirname(file("src/b.ts"))] ?? [];
    await vi.waitFor(() => expect(watched()).toEqual(expect.arrayContaining(["b.ts", "part.ts"])), {
      timeout: 10_000,
    });
    const edit = async (rel: string, text: string) => {
      sent.length = 0;
      write(rel, text);
      await vi.waitFor(() => expect(sent).not.toEqual([]), { timeout: 10_000 });
      await open(...page);
      return [...sent];
    };
    return { server, edit };
  }

  it.each(["listed", "only references"] as const)(
    "load the page again only for a file whose output changed, with a tsconfig with its files %s",
    async (tsconfig) => {
      const { server, edit } = await serve(tsconfig);
      try {
        // `main.ts` imports it, and doesn't accept updates itself.
        expect(await edit("src/part.ts", PART(2))).toEqual(["update"]);
        // `index.ts` loses the import that it rests on.
        expect(await edit("src/b.ts", `export const one = 1;\n`)).toEqual(["full-reload"]);
        // Nothing has asked for `index.ts` since.
        expect(await edit("src/s.css", "a { width: 2px }\n")).toEqual(["update"]);
        expect(await edit("src/part.ts", PART(3))).toEqual(["update"]);
      } finally {
        await server.close();
      }
    }
  );

  const RESTING = `import { load } from "money";\nexport const all = load.doubled();\n`;

  it("tell a page whose file fails that an edit elsewhere mends it", async () => {
    const { dir, file, write, resolveId, dropImport } = usesImportOfAnother();
    write("src/a.ts", RESTING);
    const before = fs.readFileSync(file("src/b.ts"), "utf8");
    const plugin = unplugin.vite() as object as ViteHooks;
    const server = await createServer(dir, resolveId, plugin, { watch: null });
    try {
      const { client } = server.environments;
      const named = (timestamp: number) => namedAfter(plugin, client, file("src/b.ts"), timestamp);
      const open = () => {
        client.moduleGraph.invalidateAll(); // As Vite does with the modules that a hook names.
        return client.transformRequest("/src/a.ts");
      };
      await open();
      dropImport();
      expect(named(1)).toEqual([file("src/a.ts")]);
      await expect(open()).rejects.toThrow("TS9228");
      write("src/b.ts", before);
      expect(named(2)).toEqual([file("src/a.ts")]);
      expect((await open())?.code).toContain("doubled(load)");
    } finally {
      await server.close();
    }
  });

  it("name a file for each environment, when two edits are asked about in turns", async () => {
    const { dir, file, write, resolveId, dropImport } = usesImportOfAnother();
    write("src/a.ts", RESTING);
    write("src/c.ts", `export const c = 1;\n`);
    const plugin = unplugin.vite() as object as ViteHooks;
    const server = await createServer(dir, resolveId, plugin, { watch: null });
    try {
      const { client, ssr } = server.environments;
      for (const environment of [client, ssr]) await environment.transformRequest("/src/a.ts");
      dropImport();
      write("src/c.ts", `export const c = 2;\n`);
      expect(namedAfter(plugin, client, file("src/b.ts"), 1)).toEqual([file("src/a.ts")]);
      namedAfter(plugin, client, file("src/c.ts"), 1);
      expect(namedAfter(plugin, ssr, file("src/b.ts"), 1)).toEqual([file("src/a.ts")]);
    } finally {
      await server.close();
    }
  });
});

describe("webpack", () => {
  function plugin(options: TypesugarPluginOptions, framework = "webpack") {
    return unpluginFactory(options, { framework } as never) as Record<string, any>;
  }

  it("reports a macro error once, and says where a warning is", () => {
    const { dir, file } = project({
      "src/index.ts": TWO_ERRORS,
      "src/warn.ts": `\nimport { comptime } from "typesugar";\nexport const x = comptime(() => 1);\n`,
    });
    const hooks = plugin({ tsconfig: path.join(dir, "tsconfig.json") });
    const ctx = { error: vi.fn(), warn: vi.fn(), addWatchFile: vi.fn() };
    const transform = (rel: string) =>
      hooks.transform.call(ctx, fs.readFileSync(file(rel), "utf8"), file(rel));
    hooks.buildStart.call(ctx);

    // The loader reports what transform() throws; this.error() would add another.
    expect(() => transform("src/index.ts")).toThrow(
      /index\.ts:2:18: [\s\S]*boom[\s\S]*index\.ts:3:18: [\s\S]*bang/
    );
    expect(ctx.error).not.toHaveBeenCalled();

    ctx.warn.mockClear();
    transform("src/warn.ts");
    // TS9705: the file uses a macro without `import "typesugar/required"`.
    expect(ctx.warn.mock.calls.map(([w]) => w.message)).toEqual([
      expect.stringMatching(/warn\.ts:\d+:\d+: \[typesugar\]/),
    ]);
  });

  it("doesn't print information, such as a skipped specialization (TS9602)", () => {
    const { dir, file } = project({
      "src/index.ts": `import "typesugar/required";
import { comptime } from "typesugar";
import { ordNumber, type Ord } from "@typesugar/std";
const max = <A>(a: A, b: A, O: Ord<A>): A => (O.compare(a, b) < 0 ? b : a);
export const m = max(comptime(() => 1), 2, ordNumber);
`,
    });
    const hooks = plugin({ tsconfig: path.join(dir, "tsconfig.json") });
    const ctx = { error: vi.fn(), warn: vi.fn(), addWatchFile: vi.fn() };
    hooks.buildStart.call(ctx);
    const index = file("src/index.ts");
    const { code } = hooks.transform.call(ctx, fs.readFileSync(index, "utf8"), index);
    expect(code).toContain("max(1, 2, ordNumber)");
    expect(ctx.warn).not.toHaveBeenCalled();
  });

  it("a broken tsconfig fails the build, and a watch goes on to the next one", () => {
    const { dir, write, file } = project({ "src/index.ts": NAMES, "src/user.ts": user("id: 1") });
    const hooks = plugin({ tsconfig: path.join(dir, "tsconfig.json") });
    const build = (watchMode: boolean) => {
      const watched: string[] = [];
      const errors: Error[] = [];
      const ctx = {
        addWatchFile: (f: string) => watched.push(f),
        getNativeBuildContext: () => ({
          framework: "webpack",
          compiler: { watchMode },
          compilation: { errors },
        }),
      };
      hooks.buildStart.call(ctx);
      return { watched, errors: errors.map((e) => e.message) };
    };
    expect(build(true).errors).toEqual([]);
    write("tsconfig.json", "{");
    const broken = build(true);
    expect(broken.errors).toHaveLength(1);
    expect(broken.watched).toEqual([file("tsconfig.json")]);
    expect(() => build(false)).toThrow(broken.errors[0]);
    write("tsconfig.json", JSON.stringify(TSCONFIG));
    expect(build(true).errors).toEqual([]);
  });

  it.each(["webpack", "rspack"])("looks for the tsconfig in %s's context", (framework) => {
    const { dir, file } = project({ "src/index.ts": NAMES, "src/user.ts": user("id: number") });
    const hooks = plugin({ tsconfig: "tsconfig.app.json" }, framework);
    fs.writeFileSync(file("tsconfig.app.json"), JSON.stringify(TSCONFIG));
    hooks[framework]({ context: dir, options: { cache: false } });
    expect(() => hooks.buildStart.call({})).not.toThrow();
  });

  it.each([
    ["a constant", "comptime(() => 1)", true],
    ["a fixed date", 'comptime(() => new Date("2020-01-01").getTime())', true],
    ["the clock", "comptime(() => Date.now())", false],
    ["a random number", "comptime(() => Math.random())", false],
    ["a variable", 'comptime({ env: "read" }, () => process.env.TS_TEST_TARGET ?? "")', false],
    ["a file that isn't there", 'comptime({ fs: "read" }, () => fs.existsSync("no.txt"))', false],
  ])(
    "webpack may keep a file that reads %s only if it is the same each time",
    (_what, call, kept) => {
      const { dir, file } = project({
        "src/index.ts": `import "typesugar/required";
import { comptime } from "typesugar";
declare const fs: { existsSync(path: string): boolean };
declare const process: { env: Record<string, string | undefined> };
export const x = ${call};
`,
      });
      const hooks = plugin({ tsconfig: path.join(dir, "tsconfig.json") });
      const cacheable = vi.fn();
      const ctx = {
        error: vi.fn(),
        warn: vi.fn(),
        addWatchFile: vi.fn(),
        getNativeBuildContext: () => ({
          framework: "webpack",
          loaderContext: { cacheable, addMissingDependency: vi.fn() },
        }),
      };
      hooks.buildStart.call(ctx);
      const index = file("src/index.ts");
      const { code } = hooks.transform.call(ctx, fs.readFileSync(index, "utf8"), index);
      expect(code).not.toContain("comptime(");
      expect(cacheable.mock.calls).toEqual(kept ? [] : [[false]]);
      // The macros here are linked packages: webpack compares their files itself.
      expect(ctx.addWatchFile.mock.calls.flat()).toContainEqual(
        expect.stringMatching(/packages\/macros\/dist\/index\.c?js$/)
      );
    }
  );

  /** {@link NAMES}, with only a type from another file, which `specifier` leads to. */
  const namesOfTypeFrom = (specifier: string): string =>
    NAMES.replace("version, type User", "type User")
      .replace("./user.ts", specifier)
      .replace("export { version };", "");

  /** The missing files that webpack is told to watch for `src/index.ts`. */
  function missingFor({ dir, file }: ReturnType<typeof project>): string[] {
    const hooks = plugin({ tsconfig: path.join(dir, "tsconfig.json") });
    const addMissingDependency = vi.fn<(missing: string) => void>();
    const loaderContext = { cacheable: vi.fn(), addMissingDependency };
    const ctx = {
      error: vi.fn(),
      warn: vi.fn(),
      addWatchFile: vi.fn(),
      getNativeBuildContext: () => ({ framework: "webpack", loaderContext }),
    };
    hooks.buildStart.call(ctx);
    const index = file("src/index.ts");
    hooks.transform.call(ctx, fs.readFileSync(index, "utf8"), index);
    return addMissingDependency.mock.calls.map(([missing]) => missing);
  }

  it("a file that would take the place of an imported one is watched", () => {
    const p = project({
      "src/index.ts": namesOfTypeFrom("./user.js"),
      "src/user.d.ts": "export interface User { id: number }\n",
    });
    // TypeScript would take it before `user.d.ts`; webpack has never looked for it.
    expect(missingFor(p)).toContain(p.file("src/user.ts"));
  });

  it("a package that another one imports, and that isn't there, is watched", () => {
    const p = project({
      "src/index.ts": namesOfTypeFrom("users"),
      "node_modules/users/package.json": `{ "name": "users", "version": "1.0.0", "types": "i.d.ts" }`,
      "node_modules/users/i.d.ts": `export * from "people";\nexport interface User { id: number }\n`,
    });
    const missing = missingFor(p);
    expect(missing).toContain(p.file("node_modules/people"));
    // Not each of the files that could be in it.
    const inIt = p.file("node_modules/people") + path.sep;
    expect(missing.filter((file) => file.startsWith(inIt))).toEqual([]);
  });

  it("the filesystem cache's version depends on the plugin options", () => {
    const version = (options: TypesugarPluginOptions, cache: Record<string, unknown>) => {
      const compiler = { options: { cache } };
      plugin(options).webpack(compiler);
      return compiler.options.cache.version;
    };
    const filesystem = () => ({ type: "filesystem", version: "mine" });
    const none = version({}, filesystem());
    expect(none).toMatch(/^mine\|typesugar:/);
    expect(version({}, filesystem())).toBe(none);
    expect(version({ cfgConfig: { debug: true } }, filesystem())).not.toBe(none);
    vi.stubEnv("TYPESUGAR_CFG_BUNDLER_TEST", "1");
    expect(version({}, filesystem())).not.toBe(none);
    vi.unstubAllEnvs();
    const a = version({ include: /a\.ts$/ }, filesystem());
    expect(version({ include: /b\.ts$/ }, filesystem())).not.toBe(a);
    expect(version({}, { type: "memory" })).toBeUndefined();
  });
});
