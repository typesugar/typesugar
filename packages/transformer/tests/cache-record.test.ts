/**
 * PEP-075: a run that uses the cache gives what a run without it gives. For each kind of
 * change that an expansion can rest on: expand with a cache, change it, expand again with
 * the cache and without.
 */

import { afterEach, describe, expect, it, onTestFinished, vi } from "vitest";
import { execFileSync } from "node:child_process";
import * as fs from "node:fs";
import * as path from "node:path";
import * as ts from "typescript";
import { config } from "@typesugar/core";
import { createPipeline } from "../src/pipeline.js";
import { VirtualCompilerHost } from "../src/virtual-host.js";
import { stableStringify } from "../src/result-record.js";
import { CLI_TIMEOUT, cliProjects, hasBuild, projectFolder, tempFolder } from "./cli-project.js";

const root = projectFolder("record");
/** Where no package manager's list is above a project, nor any package: its files can't import `typesugar`. */
const unlisted = tempFolder("unlisted");
afterEach(() => {
  vi.unstubAllEnvs();
  config.reset();
});

let count = 0;
function project(texts: Record<string, string>, compilerOptions: object = {}, above = root) {
  const dir = path.join(above, `p${count++}`, "app");
  const write = (file: string, text: string | object): void => {
    const to = path.join(dir, file);
    fs.mkdirSync(path.dirname(to), { recursive: true });
    fs.writeFileSync(to, typeof text === "string" ? text : JSON.stringify(text));
  };
  write("package.json", { name: "app", type: "module", private: true });
  write("tsconfig.json", {
    compilerOptions: {
      target: "ES2022",
      module: "NodeNext",
      strict: true,
      skipLibCheck: true,
      types: [],
      ...compilerOptions,
    },
    include: ["src"],
  });
  for (const [file, text] of Object.entries(texts)) write(file, text);
  /** Expands `main.ts` and any other file, as a new process would. */
  const expand = (diskCache: string | false = path.join(dir, ".cache")) => {
    const pipeline = createPipeline(path.join(dir, "tsconfig.json"), { diskCache });
    const { code, diagnostics } = pipeline.transform(path.join(dir, "src/main.ts"));
    pipeline.cleanup();
    const { stats } = (pipeline as unknown as { diskCache: { stats: { hits: number } } | null })
      .diskCache ?? { stats: { hits: 0 } };
    return { code, isHit: stats.hits > 0, errors: diagnostics.map((d) => d.message) };
  };
  return { dir, write, expand };
}

type Project = ReturnType<typeof project>;

/** `change` changes what `main.ts` becomes, and the cache notices. */
function expectNoticed(p: Project, change: () => void): void {
  const before = p.expand();
  expect(before.errors.filter((message) => !message.includes("TS9602"))).toEqual([]);
  expect(p.expand()).toEqual({ ...before, isHit: true });
  change();
  const after = p.expand(false);
  expect(after.code).not.toBe(before.code);
  expect(p.expand()).toEqual(after);
}

/** Until the test ends, files written now are `later` milliseconds old. */
function clockAt(later: number): void {
  const now = Date.now;
  const clock = vi.spyOn(Date, "now").mockImplementation(() => now() + later);
  onTestFinished(() => clock.mockRestore());
}

/** `Eq` of the fields that `type` has. */
const eqOf = (type: string, imports = "") =>
  `import "typesugar/required";\nimport { derived, type Eq } from "typesugar";\n${imports}` +
  `export const eq = derived<Eq<${type}>>();\n`;
const comptimeOf = (permissions: string, body: string) =>
  `import "typesugar/required";\nimport { comptime } from "typesugar";\n` +
  `declare const fs: any, process: any;\nexport const v = comptime(${permissions}, () => ${body});\n`;
const ONE = "export interface Base { a: number }\n";
const TWO = "export interface Base { a: number; b: number }\n";
const GLOBAL = { "src/main.ts": eqOf("Glob"), "src/glob.d.ts": "interface Glob { a: number }\n" };
const MORE = "interface Glob { b: number }";

describe("the project's files", () => {
  it("a type in another file", () => {
    const p = project({
      "src/main.ts": eqOf("Base", `import type { Base } from "./types.js";\n`),
      "src/types.ts": ONE,
    });
    expectNoticed(p, () => p.write("src/types.ts", TWO));
  });

  it("a new file that adds to a global type", () => {
    const p = project(GLOBAL);
    expectNoticed(p, () => p.write("src/more.d.ts", MORE));
  });

  it("a file that starts to add to a global type, or stops", () => {
    const p = project({ ...GLOBAL, "src/other.ts": "export const z = 1;\n" });
    const adds = `export const z = 1;\ndeclare global { ${MORE} }\n`;
    expectNoticed(p, () => p.write("src/other.ts", adds));
    expectNoticed(p, () => p.write("src/other.ts", "export const z = 1;\n"));
  });

  it("a file that starts to import, or to reference, one that adds to a global type", () => {
    for (const line of [
      `import "../lib/more.js";\n`,
      `/// <reference path="../lib/more.d.ts" />\n`,
    ]) {
      const p = project({
        ...GLOBAL,
        "src/other.ts": "export const z = 1;\n",
        "lib/more.d.ts": `declare global { ${MORE} }\nexport {};\n`,
      });
      expectNoticed(p, () => p.write("src/other.ts", `${line}export const z = 1;\n`));
    }
  });

  it("a new package in the project's own `typeRoots`", () => {
    const p = project(GLOBAL, { typeRoots: ["types"], types: ["*"] });
    p.write("types/first/index.d.ts", "interface Other { c: number }");
    expectNoticed(p, () => p.write("types/more/index.d.ts", MORE));
  });

  it("a new package there whose `package.json` names its types", () => {
    const p = project(GLOBAL, { typeRoots: ["types"], types: ["*"] });
    p.write("types/first/index.d.ts", "interface Other { c: number }");
    expectNoticed(p, () => {
      p.write("types/more/package.json", { name: "more", types: "more.d.ts" });
      p.write("types/more/more.d.ts", MORE);
    });
  });

  it("the `package.json` of a folder, which says how its files are read", () => {
    const p = project({
      "src/main.ts": eqOf("Base", `import type { Base } from "./inner/use.js";\n`),
      "src/inner/package.json": `{ "type": "module" }`,
      "src/inner/use.ts": `export type { Base } from "dual";\n`,
      "node_modules/dual/es.d.ts": ONE,
      "node_modules/dual/cjs.d.cts": TWO,
    });
    const exports = {
      import: { types: "./es.d.ts", default: "./es.js" },
      require: { types: "./cjs.d.cts", default: "./cjs.cjs" },
    };
    p.write("node_modules/dual/package.json", { name: "dual", version: "1.0.0", exports });
    expectNoticed(p, () => p.write("src/inner/package.json", { type: "commonjs" }));
  });

  it.each(["react-jsx", "preserve"])("the types of JSX with %s, which no import names", (mode) => {
    const jsx = (props: string): string =>
      `export namespace JSX { interface IntrinsicElements { box: { ${props} } } }\n` +
      `export declare const jsx: any, jsxs: any, Fragment: any;\n`;
    const p = project(
      {
        "src/main.ts": eqOf("Box", `import type { Box } from "./box.jsx";\n`),
        "src/box.tsx":
          `export const drawn = <box a={1} />;\n` +
          `type Runtime = typeof import("#ui/jsx-runtime");\n` +
          `export type Box = JSX.IntrinsicElements["box"];\n` +
          `import type { JSX } from "#ui/jsx-runtime";\nexport type { Runtime };\n`,
        "ui/jsx-runtime.d.ts": jsx("a: number"),
      },
      { jsx: mode, jsxImportSource: "#ui" }
    );
    const imports = { "#ui/jsx-runtime": { types: "./ui/jsx-runtime.d.ts", default: "./x.js" } };
    p.write("package.json", { name: "app", type: "module", imports });
    expectNoticed(p, () => p.write("ui/jsx-runtime.d.ts", jsx("a: number; b: number")));
  });

  it("any file, for a macro that lists the modules", () => {
    const p = project({
      "src/main.ts":
        `import "typesugar/required";\nimport { moduleIndex } from "@typesugar/macros";\n` +
        `export const all = moduleIndex();\n`,
      "src/other.ts": "export const z = 1;\n",
    });
    expectNoticed(p, () => p.write("src/other.ts", "export const z = 1;\nexport const y = 2;\n"));
    expectNoticed(p, () => p.write("src/third.ts", "export const x = 3;\n"));
  });

  describe("what decides the instance in a call that is written as a method", () => {
    const POINT = `import type { Eq } from "typesugar";
/** @derive(Eq) */
export interface Point { x: number }
export declare const p: Point | undefined;
`;
    const OPS = `import { type Eq, implicit } from "typesugar";
export const same = <A,>(self: A, other: A, E: Eq<A> = implicit()): boolean => E.equals(self, other);
`;
    const files = (use: string) => ({
      "src/main.ts": `import "typesugar/required";\nimport { same } from "./ops.js";\nimport { p } from "./point.js";\nexport const v = ${use};\n`,
      "src/ops.ts": OPS,
      "src/point.ts": POINT,
    });
    const USES = ["p!.same(p!)", "p?.same(p)"];

    it.each(USES)("%s", (use) => {
      const p = project(files(use));
      expect(p.expand().code).toMatch(/p!?, Point\.Eq\)/);
      const ownMethod = POINT.replace("x: number }", "x: number; same(other: Point): string }");
      expectNoticed(p, () => p.write("src/point.ts", ownMethod));
      expectNoticed(p, () => p.write("src/point.ts", POINT));
      expectNoticed(p, () =>
        p.write("src/ops.ts", OPS.replace(/, E: .*/, "): boolean => self === other;"))
      );
      expectNoticed(p, () => p.write("src/ops.ts", OPS));
    });

    it("of an `@opaque` type", () => {
      const has = `export function has<A>(self: Bag<A>, x: A, E: Eq<A> = implicit()): boolean { return E.equals(x, x); }`;
      const BAG = `import { type Eq, implicit } from "typesugar";
/** @opaque readonly A[] */
export interface Bag<A> { has(x: A): boolean }
/** @impl Eq<number> */
export const eqAny: Eq<number> = { equals: () => true, notEquals: () => false };
export declare const bag: Bag<number>;
${has}
`;
      const p = project({
        "src/main.ts": `import "typesugar/required";\nimport { bag, eqAny } from "./bag.js";\nexport const v = bag.has(1);\n`,
        "src/bag.ts": BAG,
      });
      expect(p.expand().code).toContain("has(bag, 1, eqAny)");
      const without = has.replace(", E: Eq<A> = implicit()", "").replace("E.equals(x, x)", "true");
      expectNoticed(p, () => p.write("src/bag.ts", BAG.replace(has, without)));
      expectNoticed(p, () => p.write("src/bag.ts", BAG));
    });
  });

  it("not an edit of a file that says nothing to `main.ts`", () => {
    const p = project({ ...GLOBAL, "src/other.ts": "export const z = 1;\n" });
    p.expand();
    p.write("src/other.ts", `import { eq } from "./main.js";\nexport const z = eq;\n`);
    p.write("src/third.ts", "export const x = 3;\n");
    expect(p.expand().isHit).toBe(true);
  });
});

describe("what comptime asks for", () => {
  const FS = `{ fs: "read" }`;
  it("a file it reads", () => {
    const p = project({
      "src/main.ts": comptimeOf(FS, `fs.readFileSync("./data.txt", "utf8")`),
      "src/data.txt": "one",
    });
    expectNoticed(p, () => p.write("src/data.txt", "two"));
  });

  it("whether a file or a folder is there", () => {
    const p = project({ "src/main.ts": comptimeOf(FS, `fs.existsSync("./late")`) });
    expectNoticed(p, () => p.write("src/late/a.txt", ""));
  });

  it("what a folder holds", () => {
    const p = project({
      "src/main.ts": comptimeOf(FS, `fs.readdirSync("./data")`),
      "src/data/a.txt": "",
    });
    expectNoticed(p, () => p.write("src/data/b.txt", ""));
  });

  it("how large a file is", () => {
    const p = project({
      "src/main.ts": comptimeOf(FS, `fs.statSync("./data.txt").size`),
      "src/data.txt": "one",
    });
    expectNoticed(p, () => p.write("src/data.txt", "three"));
  });

  it("an environment variable, its presence, and all their names", () => {
    const ENV = `{ env: "read" }`;
    for (const body of [
      `process.env.TS_PROBE ?? "none"`,
      `"TS_PROBE" in process.env`,
      `Object.keys(process.env).includes("TS_PROBE")`,
    ]) {
      const p = project({ "src/main.ts": comptimeOf(ENV, body) });
      expectNoticed(p, () => vi.stubEnv("TS_PROBE", "two"));
      vi.unstubAllEnvs();
    }
    // The value isn't written to the cache folder, unless it is in the output.
    const p = project({ "src/main.ts": comptimeOf(ENV, `process.env.TS_PROBE === "x"`) });
    vi.stubEnv("TS_PROBE", "a secret");
    p.expand();
    const stored = fs.readdirSync(path.join(p.dir, ".cache"));
    expect(stored.length).toBeGreaterThan(1);
    for (const file of stored) {
      expect(fs.readFileSync(path.join(p.dir, ".cache", file), "utf8")).not.toContain("a secret");
    }
  });

  it("the time zone", () => {
    const p = project({
      "src/main.ts": comptimeOf("{}", `new Date(2020, 0, 1).toISOString()`),
    });
    vi.stubEnv("TZ", "UTC");
    expectNoticed(p, () => vi.stubEnv("TZ", "Asia/Tokyo"));
  });
});

describe("what can't be asked again isn't kept", () => {
  it.each([
    ["the time", `new Date().toISOString()`],
    ["the time", `Date.now()`],
    ["the time", `Date()`],
    ["the time", `new (class extends Date {})().getTime()`],
    ["the time", `new (new Date(0).constructor as any)().getTime()`],
    ["the time", `new Intl.DateTimeFormat("en").format()`],
    ["the time", `new Intl.DateTimeFormat("en").formatToParts().length`],
    ["a random number", `Math.random()`],
    ["a random number", `[1].map(Math.random)[0]`],
    ["when a file was last read", `fs.statSync("./main.ts").atimeMs`],
    ["files that comptime writes", `(fs.writeFileSync("./out.txt", "x"), 1)`],
    ["what comptime prints", `(console.log("hello"), 1)`],
  ])("%s: %s", (_, body) => {
    vi.spyOn(console, "log").mockImplementation(() => {});
    const p = project({ "src/main.ts": comptimeOf("{ fs: true }", body) });
    expect(p.expand().errors).toEqual([]);
    expect(p.expand().isHit).toBe(false);
    vi.restoreAllMocks();
  });

  it.each([
    `new Date("2020-01-01").getTime()`,
    `new Date(2020, 0, 1) instanceof Date`,
    `Date.UTC(2020, 0, 1)`,
    `Date.name + Date.length`,
    `new Intl.DateTimeFormat("en").format(new Date(0))`,
    `Math.max(1, 2)`,
    `fs.statSync("./main.ts").isFile()`,
  ])("but this is: %s", (body) => {
    const p = project({ "src/main.ts": comptimeOf("{ fs: true }", body) });
    const before = p.expand();
    expect(before.errors).toEqual([]);
    expect(p.expand()).toEqual({ ...before, isHit: true });
  });

  it("but one process has one value, until the file changes", () => {
    const p = project({ "src/main.ts": comptimeOf("{}", "Math.random()") });
    const main = path.join(p.dir, "src/main.ts");
    const pipeline = createPipeline(path.join(p.dir, "tsconfig.json"));
    // Vite asks twice for a server-rendered app: for the browser and for the server.
    const [first, second] = [pipeline.transform(main), pipeline.transform(main)];
    expect(second.code).toBe(first.code);
    expect(second.restsOnMoreThanFiles).toBe(true);
    p.write("src/main.ts", comptimeOf("{}", "Math.random() "));
    pipeline.invalidate(main);
    expect(pipeline.transform(main).code).not.toBe(first.code);
  });

  it("the other files of the project are", () => {
    const p = project({
      "src/main.ts": eqOf("{ a: number }"),
      "src/built.ts": comptimeOf("{}", "Date.now()"),
    });
    p.expand();
    expect(p.expand().isHit).toBe(true);
  });
});

describe("settings", () => {
  const WHEN =
    `import "typesugar/required";\nimport { config } from "typesugar";\n` +
    `export const v = config.when("features.x", "on", "off");\n`;

  it("the config file", () => {
    const p = project({ "src/main.ts": WHEN });
    p.write(".typesugarrc.json", { features: { x: false } });
    expectNoticed(p, () => p.write(".typesugarrc.json", { features: { x: true } }));
  });

  it("any value in the config file", () => {
    const p = project({ "src/main.ts": WHEN });
    p.write(
      "typesugar.config.mjs",
      `const own = { limit: 1n, at: new Map([["a", new Date(1)]]) };\nown.self = own;\n` +
        `export default { features: { x: true }, own };\n`
    );
    const before = p.expand(false);
    expect(before.errors).toEqual([]);
    expect(p.expand()).toEqual(before);
    expect(p.expand()).toEqual({ ...before, isHit: true });
    // Node loads a config file once, so what a change to it does to the key is checked directly.
    const own = (limit: bigint, at: unknown) => {
      const value: Record<string, unknown> = { limit, at };
      value.self = value;
      return stableStringify(value);
    };
    const map = (n: number) => new Map([["a", new Date(n)]]);
    expect(own(1n, map(1))).toBe(own(1n, map(1)));
    expect(own(1n, map(1))).not.toBe(own(2n, map(1)));
    expect(own(1n, map(1))).not.toBe(own(1n, map(2)));
    expect(own(1n, new Set([1]))).not.toBe(own(1n, new Set([2])));
    expect(own(1n, /a/)).not.toBe(own(1n, /b/));
    // What an object has from its class: a config can ask for it.
    const url = (href: string) => stableStringify(new URL(href));
    expect(url("http://a/")).toBe(url("http://a/"));
    expect(url("http://a/")).not.toBe(url("http://b/"));
    class Endless {
      get next(): Endless {
        return new Endless();
      }
    }
    expect(stableStringify(new Endless())).toBe(stableStringify(new Endless()));
  });

  it("a TYPESUGAR_* variable", () => {
    const p = project({ "src/main.ts": WHEN });
    expectNoticed(p, () => vi.stubEnv("TYPESUGAR_FEATURES__X", "1"));
  });
});

/** Installed for real, without a network: the packages are tarballs next to the project. */
it("the help for a method that is only declared, once another file loads std", () => {
  const p = project(
    { "src/main.ts": "export const even = (n: number) => n.isEven();\n" },
    { types: ["@typesugar/std/globals"] }
  );
  const { errors } = p.expand();
  expect(p.expand().errors).toEqual(errors);
  p.write("src/uses.ts", `import { isEven } from "@typesugar/std";\nexport const a = isEven(2);\n`);
  const later = p.expand().errors;
  expect(later).toEqual(p.expand(false).errors);
  expect(later).not.toEqual(errors);
});

describe("installed packages", () => {
  const tarball = (dir: string, name: string, version: string, dts: string): string => {
    const at = path.join(dir, "..", `${name}-${version}`);
    fs.mkdirSync(path.join(at, "package"), { recursive: true });
    const manifest = { name, version, types: "index.d.ts", main: "index.js" };
    fs.writeFileSync(path.join(at, "package/package.json"), JSON.stringify(manifest));
    fs.writeFileSync(path.join(at, "package/index.d.ts"), dts);
    fs.writeFileSync(path.join(at, "package/index.js"), "");
    execFileSync("tar", ["-czf", `${at}.tgz`, "-C", at, "package"]);
    return `file:../${name}-${version}.tgz`;
  };
  const run = (p: Project, ...command: string[]): void => {
    const [name, ...args] = command;
    execFileSync(name, args, { cwd: p.dir, stdio: "pipe", shell: process.platform === "win32" });
  };
  /** pnpm 10 and later read `patchedDependencies` in the workspace file, earlier ones in the manifest. */
  const pnpm = (p: Project, dep: string, patchedDependencies: Record<string, string> = {}) => {
    const patches = Object.entries(patchedDependencies).map(([k, v]) => `  ${k}: ${v}\n`);
    const listed = patches.length > 0 ? `patchedDependencies:\n${patches.join("")}` : "";
    p.write("pnpm-workspace.yaml", `packages: ["."]\n${listed}`);
    const manifest = { name: "app", type: "module", dependencies: { dep } };
    p.write("package.json", { ...manifest, pnpm: { patchedDependencies } });
    run(p, "pnpm", "install", "--offline", "--no-frozen-lockfile");
  };
  const npm = (p: Project) => run(p, "npm", "install", "--offline", "--no-audit", "--no-fund");
  const uses = (specifier: string) => ({
    "src/main.ts": eqOf("Base", `import type { Base } from "${specifier}";\n`),
  });

  it("patched at the same version (pnpm patch)", { timeout: CLI_TIMEOUT }, () => {
    const p = project(uses("dep"));
    const dep = tarball(p.dir, "dep", "1.0.0", ONE);
    pnpm(p, dep);
    expectNoticed(p, () => {
      p.write(
        "patches/dep.patch",
        `diff --git a/index.d.ts b/index.d.ts\n--- a/index.d.ts\n+++ b/index.d.ts\n` +
          `@@ -1 +1 @@\n-${ONE}+${TWO}`
      );
      pnpm(p, dep, { "dep@1.0.0": "patches/dep.patch" });
    });
  });

  it("one that only a package imports, with a new version (npm)", { timeout: CLI_TIMEOUT }, () => {
    const p = project(uses("dep"));
    const dep = tarball(p.dir, "dep", "1.0.0", `export * from "deep";\n`);
    const install = (deep: string): void => {
      p.write("package.json", { name: "app", type: "module", dependencies: { dep, deep } });
      npm(p);
    };
    install(tarball(p.dir, "deep", "1.0.0", ONE));
    expectNoticed(p, () => install(tarball(p.dir, "deep", "1.0.1", TWO)));
  });

  /** Put there without a list, as Bun does. The folder above has one, of other packages. */
  const put = (p: Project, name: string, version: string, dts: string, folder = "node_modules") => {
    p.write(`${folder}/${name}/package.json`, { name, version, types: "i.d.ts" });
    p.write(`${folder}/${name}/i.d.ts`, dts);
  };

  it("without a list: a new version of any package the program has", () => {
    const p = project(uses("dep"));
    put(p, "dep", "1.0.0", `export * from "deep";\n`);
    put(p, "deep", "1.0.0", ONE);
    expectNoticed(p, () => put(p, "deep", "1.0.1", TWO));
  });

  it("without a list: one goes, returns as another changes, and goes again while a process runs", () => {
    const imports = `import type { Base } from "dep";\nimport type { Glob } from "other";\n`;
    const both = `${imports}export interface Both extends Base, Glob {}\n`;
    const p = project({ "src/main.ts": eqOf("Both", both) });
    put(p, "dep", "1.0.0", `export * from "deep";\n`);
    put(p, "deep", "1.0.0", ONE);
    put(p, "other", "1.0.0", `export * from "deeper";\n`);
    const deeper = (version: string, fields: string) =>
      put(p, "deeper", version, `export interface Glob { ${fields} }\n`);
    deeper("1.0.0", "c: number");
    const pipeline = createPipeline(path.join(p.dir, "tsconfig.json"));
    const expand = () => pipeline.transform(path.join(p.dir, "src/main.ts")).code;
    const remove = () => fs.rmSync(path.join(p.dir, "node_modules/deep/package.json"));
    expect(expand()).toBe(p.expand(false).code);
    remove();
    const without = expand();
    expect(without).toBe(p.expand(false).code);
    put(p, "deep", "1.0.0", ONE);
    deeper("1.0.1", "c: number; d: number");
    const other = expand();
    expect(other).toBe(p.expand(false).code);
    remove();
    expect(expand()).toBe(p.expand(false).code);
    expect(new Set([without, other, expand()]).size).toBe(3);
  });

  describe("without a list: a package that another one imports is there later", () => {
    const TWO_IMPORTS = `import type { Base, Glob } from "dep";\n`;
    /** `main.ts` has the fields of `Glob`, and those of `Base` once `deep` is there. */
    const withoutDeep = (imports = TWO_IMPORTS) => {
      const p = project({
        "src/main.ts": eqOf("Both", `${imports}export interface Both extends Base, Glob {}\n`),
      });
      put(p, "dep", "1.0.0", `export * from "deep";\nexport interface Glob { c: number }\n`);
      return p;
    };

    const TYPED = { name: "deep", version: "1.0.0", types: "i.d.ts" };
    it.each([
      ["the package", () => {}],
      ["its package.json", (p: Project) => p.write("node_modules/deep/i.d.ts", ONE)],
      ["its types", (p: Project) => p.write("node_modules/deep/package.json", TYPED)],
      [
        "its types, after its JavaScript",
        (p: Project) => {
          p.write("node_modules/deep/package.json", TYPED);
          p.write("node_modules/deep/index.js", "");
        },
      ],
    ])("%s", (_, before) => {
      const p = withoutDeep();
      before(p);
      expectNoticed(p, () => put(p, "deep", "1.0.0", ONE));
    });

    const IMPORTERS = [
      ["a package", TWO_IMPORTS],
      ["the project", `import type { Glob } from "dep";\nimport type { Base } from "deep";\n`],
    ] as const;

    it.each(IMPORTERS)("its types in a package of their own, for an import of %s", (_, imports) => {
      const p = withoutDeep(imports);
      p.write("node_modules/deep/package.json", { name: "deep", version: "1.0.0" });
      p.write("node_modules/deep/index.js", "");
      expectNoticed(p, () => put(p, "@types/deep", "1.0.0", ONE));
    });

    it("what a global file of the project imports", () => {
      const glob = `import type { Base } from "deep";\ndeclare global {\n  interface Glob extends Base { c: number }\n}\n`;
      const p = project({ ...GLOBAL, "src/glob.d.ts": glob });
      const pipeline = createPipeline(path.join(p.dir, "tsconfig.json"));
      const expand = () => pipeline.transform(path.join(p.dir, "src/main.ts")).code;
      const without = expand();
      put(p, "deep", "1.0.0", ONE);
      expect(expand()).toBe(p.expand(false).code);
      expect(expand()).not.toBe(without);
    });

    it.each([
      ["a package", "dep"],
      ["the project", "deep"],
    ])("the key for a host's own cache changes, for an import of %s", (_, from) => {
      const p = project({ "src/main.ts": `import type { Base } from "${from}";\n` }, {}, unlisted);
      if (from === "dep") put(p, "dep", "1.0.0", `export * from "deep";\n`);
      const pipeline = createPipeline(path.join(p.dir, "tsconfig.json"));
      const main = path.join(p.dir, "src/main.ts");
      const text = fs.readFileSync(main, "utf-8");
      pipeline.getProgram();
      const key = pipeline.getCacheKey();
      // Not by an edit, with the old Program gone or a new one there: every file would be asked for.
      for (const added of ["// a comment", `import "a";`, `import "ab";`]) {
        p.write("src/main.ts", `${text}${added}\n`);
        pipeline.invalidate(main);
        expect(pipeline.getCacheKey()).toBe(key);
        pipeline.getProgram();
        expect(pipeline.getCacheKey()).toBe(key);
      }
      put(p, "deep", "1.0.0", ONE);
      // Also where the Program has been made again for one file before the host asks.
      pipeline.invalidateAll();
      pipeline.getProgram();
      const later = pipeline.getCacheKey();
      expect(later).not.toBe(key);
      expect(pipeline.getCacheKey()).toBe(later);
    });

    it("an import that a pattern declares isn't looked up for the key, unless it stands in for packages", () => {
      const p = project(
        {
          "src/main.ts": `import icon from "icons/a.svg";\nimport { b } from "@acme/b";\n`,
          "src/env.d.ts": `declare module "*.svg" {\n  const url: string;\n  export default url;\n}\ndeclare module "@acme/*" {\n  export const b: any;\n}\n`,
        },
        {},
        unlisted
      );
      // As the editor has it. Without its own `fileExists`, an answer is kept until a folder changes.
      const { fileExists } = ts.sys;
      const pipeline = createPipeline(path.join(p.dir, "tsconfig.json"), { fileExists });
      pipeline.getProgram();
      pipeline.getCacheKey();
      const lookedUp = vi.spyOn(VirtualCompilerHost.prototype, "resolveNow");
      onTestFinished(() => lookedUp.mockRestore());
      const forKey = () => {
        lookedUp.mockClear();
        pipeline.getCacheKey();
        return new Set(lookedUp.mock.calls.map(([, spec]) => spec));
      };
      expect(forKey()).toEqual(new Set(["@acme/b"]));
      // After an edit, the Program is gone until a file is asked for.
      pipeline.invalidate(path.join(p.dir, "src/main.ts"));
      expect(forKey()).toEqual(new Set(["@acme/b"]));
    });

    it("a file that a pattern declares, and that the project gets later", () => {
      const other = `import url from "./a.gen";\nexport const other = url;\n`;
      const p = project(
        {
          "src/main.ts": eqOf("Glob"),
          "src/other.ts": other,
          "src/env.d.ts": `interface Glob { a: number }\ndeclare module "*.gen" {\n  const url: string;\n  export default url;\n}\n`,
        },
        { module: "ESNext", moduleResolution: "Bundler" }
      );
      // With `include`, the new file would be one of the project's without an import of it.
      const tsconfig = JSON.parse(fs.readFileSync(path.join(p.dir, "tsconfig.json"), "utf-8"));
      p.write("tsconfig.json", {
        compilerOptions: tsconfig.compilerOptions,
        files: ["src/main.ts", "src/other.ts", "src/env.d.ts"],
      });
      const pipeline = createPipeline(path.join(p.dir, "tsconfig.json"));
      const expand = () => pipeline.transform(path.join(p.dir, "src/main.ts")).code;
      const without = expand();
      const key = pipeline.getCacheKey();
      p.write(
        "src/a.gen.ts",
        `declare global { interface Glob { b: number } }\nexport default "";\n`
      );
      // After an edit elsewhere, the declared names are those of the last Program.
      p.write("src/other.ts", `${other}// edited\n`);
      pipeline.invalidate(path.join(p.dir, "src/other.ts"));
      expect(pipeline.getCacheKey()).not.toBe(key);
      expect(expand()).not.toBe(without);
      expect(expand()).toBe(p.expand(false).code);
    });

    it("a file doesn't rest on what another one imports from a package without types", () => {
      const p = project(
        { "src/main.ts": "export {};\n", "src/other.ts": `import "untyped";\n` },
        {},
        unlisted
      );
      p.write("node_modules/untyped/index.js", "");
      const pipeline = createPipeline(path.join(p.dir, "tsconfig.json"));
      const restsOnIt = (file: string): boolean => {
        pipeline.transform(path.join(p.dir, file));
        const missing = [...pipeline.missingFilesOf(path.join(p.dir, file))];
        return missing.some((name) => name.includes("untyped"));
      };
      expect(["src/main.ts", "src/other.ts"].map(restsOnIt)).toEqual([false, true]);
    });

    it.each([
      ["just now", 0],
      ["long ago, so that where an import leads is kept", 3_600_000],
    ])("in the middle of an install while a process runs, the folders written %s", (_, later) => {
      clockAt(later);
      const p = withoutDeep();
      const pipeline = createPipeline(path.join(p.dir, "tsconfig.json"));
      const expand = () => pipeline.transform(path.join(p.dir, "src/main.ts")).code;
      const without = expand();
      put(p, "deep", "1.0.0", ONE);
      expect(expand()).toBe(p.expand(false).code);
      fs.rmSync(path.join(p.dir, "node_modules/deep"), { recursive: true });
      expect(expand()).toBe(without);
      // Now after the Program was made, and before the file is expanded with it.
      pipeline.invalidateAll();
      pipeline.getProgram();
      put(p, "deep", "1.0.0", ONE);
      expect(expand()).toBe(p.expand(false).code);
      expect(expand()).not.toBe(without);
    });

    it.each([
      [
        "what a link names",
        (p: Project) => {
          // Not beside a `node_modules` that is searched: only the link says to look there.
          const store = path.join(p.dir, "node_modules/.store");
          fs.mkdirSync(store);
          fs.symlinkSync(
            path.join(store, "deep"),
            path.join(p.dir, "node_modules/deep"),
            "junction"
          );
          return () => {
            put(p, "deep", "1.0.0", ONE, "node_modules/.store");
          };
        },
      ],
      [
        "what its package.json names",
        (p: Project) => {
          const manifest = { name: "deep", version: "1.0.0" };
          p.write("node_modules/deep/package.json", { ...manifest, exports: {} });
          p.write("node_modules/deep/i.d.ts", ONE);
          const exports = { ".": { types: "./i.d.ts" } };
          return () => p.write("node_modules/deep/package.json", { ...manifest, exports });
        },
      ],
    ])("%s, long after where the import leads was kept", (_, prepare) => {
      clockAt(3_600_000);
      const p = withoutDeep();
      const arrive = prepare(p);
      const pipeline = createPipeline(path.join(p.dir, "tsconfig.json"));
      const expand = () => pipeline.transform(path.join(p.dir, "src/main.ts")).code;
      const without = expand();
      expect(expand()).toBe(without);
      arrive();
      expect(expand()).toBe(p.expand(false).code);
      expect(expand()).not.toBe(without);
    });
  });

  describe("without a list: a link to a package that only another package had one to", () => {
    /** As pnpm lays them out. */
    const STORE = {
      folderOf: (name: string): string => `node_modules/.store/${name}/node_modules`,
      forTill: "node_modules/.store/till/node_modules",
    };
    /** Of the user's own, outside `node_modules`. */
    const LINKED = { folderOf: () => "linked", forTill: "linked/till/node_modules" };
    /**
     * `till` has a link to `money`, a package called `name`. The result expects `main.ts` to have `before`,
     * and `after` once the project has a link to `money` too: in an open pipeline, and with the cache.
     */
    const withTill = (
      texts: Record<string, string>,
      money: string,
      till: string,
      { above = root, name = "money", places = STORE } = {}
    ) => {
      const p = project(texts, {}, above);
      const link = (pkg: string, at: string): void => {
        const to = path.join(p.dir, at, pkg);
        fs.mkdirSync(path.dirname(to), { recursive: true });
        fs.symlinkSync(path.join(p.dir, places.folderOf(pkg), pkg), to, "junction");
      };
      put(p, name, "1.0.0", money, places.folderOf(name));
      put(p, "till", "1.0.0", till, places.folderOf("till"));
      link(name, places.forTill);
      link("till", "node_modules");
      return (before: string, after: string): void => {
        const pipeline = createPipeline(path.join(p.dir, "tsconfig.json"));
        const expand = () => pipeline.transform(path.join(p.dir, "src/main.ts")).code;
        expect(expand()).toContain(before);
        expect(p.expand().code).toBe(expand());
        link(name, "node_modules");
        expect(expand()).toContain(after);
        expect(p.expand().code).toBe(expand());
      };
    };

    it.each([
      ["in a store", {}],
      ["with its types in another package", { name: "@types/money" }],
      ["linked, both of them", { places: LINKED }],
    ])("another file imports it, for an `@opaque` type of it: %s", (_, layout) => {
      const expectNoticedLink = withTill(
        {
          "src/main.ts": `import { cash } from "till";\nexport const all = cash.doubled();\n`,
          "src/other.ts": `import "money";\n`,
        },
        `/** @opaque number */\nexport interface Money { doubled(): number }\nexport declare function doubled(self: Money): number;\n`,
        `import type { Money } from "money";\nexport declare const cash: Money;\n`,
        { above: unlisted, ...layout }
      );
      expectNoticedLink("all = cash.doubled()", "all = doubled(cash)");
    });

    it("no file imports it, for the instances of its typeclass", () => {
      const expectNoticedLink = withTill(
        {
          "src/main.ts": `import "typesugar/required";\nimport { summon } from "typesugar";\nimport type { Label } from "till";\nexport const label = summon<Label<string>>();\n`,
        },
        `/** @typeclass */\nexport interface Label<A> { of(a: A): string }\n/** @impl Label<string> */\nexport declare const plain: Label<string>;\n`,
        `export type { Label } from "money";\n`
      );
      expectNoticedLink("label = summon<Label<string>>()", "label = plain");
    });
  });

  it("without a list: a package that declares something for all, once another file that imports it is expanded", () => {
    const p = project({ ...GLOBAL, "src/other.ts": `import "more";\n` });
    const pipeline = createPipeline(path.join(p.dir, "tsconfig.json"));
    const expand = (file: string) => pipeline.transform(path.join(p.dir, file)).code;
    const without = expand("src/main.ts");
    expand("src/other.ts");
    put(p, "more", "1.0.0", `declare global { ${MORE} }\nexport {};\n`);
    expand("src/other.ts");
    expect(expand("src/main.ts")).not.toBe(without);
    expect(expand("src/main.ts")).toBe(p.expand(false).code);
  });

  it("without a list: a new package that every file gets", () => {
    const p = project(GLOBAL, { types: ["*"] });
    put(p, "first", "1.0.0", "interface Other { c: number }", "node_modules/@types");
    expectNoticed(p, () => put(p, "more", "1.0.0", MORE, "node_modules/@types"));
  });

  it("of a linked package", () => {
    const p = project(uses("lib"));
    const install = (version: string, deep: string): void => {
      put(p, "deep", version, deep, "../lib/node_modules");
      const packages = { "node_modules/deep": { version } };
      p.write("../lib/node_modules/.package-lock.json", { packages });
    };
    p.write("../lib/package.json", { name: "lib", version: "1.0.0", types: "index.d.ts" });
    p.write("../lib/index.d.ts", `export * from "deep";\n`);
    install("1.0.0", ONE);
    fs.mkdirSync(path.join(p.dir, "node_modules"), { recursive: true });
    fs.symlinkSync(path.join(p.dir, "../lib"), path.join(p.dir, "node_modules/lib"));
    expectNoticed(p, () => install("1.0.1", TWO));
  });
});

describe("a linked package that only an installed one imports", () => {
  const linked = () => {
    const p = project(eqOfDep());
    p.write("node_modules/dep/package.json", { name: "dep", version: "1.0.0", types: "i.d.ts" });
    p.write("node_modules/dep/i.d.ts", `export * from "mid";\n`);
    p.write("node_modules/.package-lock.json", { packages: { "node_modules/dep": {} } });
    p.write("../mid/package.json", { name: "mid", version: "1.0.0", types: "i.d.ts" });
    fs.symlinkSync(path.join(p.dir, "../mid"), path.join(p.dir, "node_modules/mid"));
    return p;
  };
  const eqOfDep = () => ({ "src/main.ts": eqOf("Base", `import type { Base } from "dep";\n`) });

  it("is edited", () => {
    const p = linked();
    p.write("../mid/i.d.ts", ONE);
    expectNoticed(p, () => p.write("../mid/i.d.ts", TWO));
  });

  it("gets another version of its own dependency", () => {
    const p = linked();
    const install = (version: string, dts: string): void => {
      p.write("../mid/node_modules/deep/package.json", { name: "deep", version, types: "i.d.ts" });
      p.write("../mid/node_modules/deep/i.d.ts", dts);
      p.write("../mid/node_modules/.package-lock.json", { packages: { deep: { version } } });
    };
    p.write("../mid/i.d.ts", `export * from "deep";\n`);
    install("1.0.0", ONE);
    expectNoticed(p, () => install("1.0.1", TWO));
  });

  it("is imported from other types while a process runs: one new Program, not one for each file", () => {
    const p = linked();
    p.write("../mid/i.d.ts", ONE);
    p.write("node_modules/dep/two.d.ts", `export * from "mid";\n${TWO}`);
    const files = ["main.ts", "second.ts", "third.ts"];
    for (const file of files) p.write(`src/${file}`, eqOfDep()["src/main.ts"]);
    const pipeline = createPipeline(path.join(p.dir, "tsconfig.json"));
    const expandAll = () => {
      const programs = new Set();
      const codes = files.map((file) => {
        const { code } = pipeline.transform(path.join(p.dir, "src", file));
        programs.add(pipeline.getProgram());
        return code;
      });
      return { codes: new Set(codes), programs: programs.size };
    };
    const nameTypes = (types: string) => {
      p.write("node_modules/dep/package.json", { name: "dep", version: "1.0.0", types });
      return expandAll();
    };
    const one = expandAll();
    expect(one.programs).toBe(1);
    const two = nameTypes("two.d.ts");
    expect(two.programs).toBe(1);
    expect(two.codes).not.toEqual(one.codes);
    expect(nameTypes("i.d.ts")).toEqual(one);
  });
});

it("an install while a process runs makes one new Program, not one for each file", () => {
  const p = project({
    "src/main.ts": comptimeOf("{}", "Math.random()"),
    "src/user.ts": `import "typesugar/required";\nimport { seven } from "seven-macros";\nexport const n = seven();\n`,
  });
  p.write(".typesugarrc.json", { security: { allowedMacroPackages: ["seven-macros"] } });
  const folder = "node_modules/seven-macros";
  p.write(`${folder}/package.json`, {
    name: "seven-macros",
    version: "1.0.0",
    types: "i.d.ts",
    exports: { ".": { types: "./i.d.ts", default: "./i.cjs" }, "./macros": "./macros.cjs" },
    typesugar: { macros: "./macros" },
  });
  p.write(`${folder}/i.cjs`, "");
  p.write(`${folder}/i.d.ts`, "export declare function seven(): number;\n");
  p.write(
    `${folder}/macros.cjs`,
    `exports.__typesugar_macros__ = [{ kind: "expression", name: "seven", module: "seven-macros", ` +
      `description: "", expand: (ctx) => ctx.factory.createNumericLiteral(7) }];\n`
  );
  const list = (version: string) => p.write("node_modules/.package-lock.json", { version });
  list("1");
  const pipeline = createPipeline(path.join(p.dir, "tsconfig.json"));
  const both = () =>
    ["main.ts", "user.ts"].map((f) => pipeline.transform(path.join(p.dir, "src", f)).code);
  expect(both()[1]).toContain("n = 7");
  list("2");
  pipeline.invalidateAll();
  both();
  const after = both();
  expect([both(), both()]).toEqual([after, after]);
});

/** What a process reads once needs another process to be read again. */
describe.runIf(hasBuild).concurrent("across processes", { timeout: CLI_TIMEOUT }, () => {
  const cliProject = cliProjects();
  const macros =
    `const { answer } = require("./answer.cjs");\n` +
    `exports.__typesugar_macros__ = [{ kind: "expression", name: "answer", module: "sib-macros", ` +
    `description: "", expand: (ctx) => ctx.factory.createNumericLiteral(answer) }];\n`;

  it("a file that a linked macro package loads, and a package it has installed", async () => {
    const { dir, write, cli } = cliProject("linked", {
      "a.ts":
        `import "typesugar/required";\nimport { answer } from "sib-macros";\n` +
        `console.log("got", answer());\n`,
    });
    const sibling = path.join(dir, "../sib-macros");
    fs.mkdirSync(sibling);
    const put = (file: string, text: string) => fs.writeFileSync(path.join(sibling, file), text);
    const exports = {
      ".": { types: "./index.d.ts", default: "./index.js" },
      "./macros": "./macros.cjs",
    };
    const typesugar = { macros: "./macros" };
    put("package.json", JSON.stringify({ name: "sib-macros", type: "module", exports, typesugar }));
    put("index.d.ts", "export declare function answer(): number;\n");
    put("index.js", "export const answer = () => 0;\n");
    put("macros.cjs", macros);
    put("answer.cjs", `exports.answer = require("num");\n`);
    const install = (version: string, value: number): void => {
      fs.mkdirSync(path.join(sibling, "node_modules/num"), { recursive: true });
      put("node_modules/num/package.json", JSON.stringify({ name: "num", version }));
      put("node_modules/num/index.js", `module.exports = ${value};\n`);
      put("node_modules/.package-lock.json", JSON.stringify({ num: version }));
    };
    install("1.0.0", 1);
    fs.mkdirSync(path.join(dir, "node_modules"));
    fs.symlinkSync(sibling, path.join(dir, "node_modules/sib-macros"));
    write(
      ".typesugarrc.json",
      JSON.stringify({ security: { allowedMacroPackages: ["sib-macros"] } })
    );
    const run = async () => (await cli("run", "a.ts", "--cache", "--verbose")).output;
    expect(await run()).toContain("got 1");
    const again = await run();
    expect(again).toContain("got 1");
    expect(again).toContain("Disk cache hit");
    install("1.0.1", 2);
    expect(await run()).toContain("got 2");
    put("answer.cjs", "exports.answer = 3;\n");
    expect(await run()).toContain("got 3");
  });
});
