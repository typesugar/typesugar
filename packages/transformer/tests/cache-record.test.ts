/**
 * PEP-075: a run that uses the cache gives what a run without it gives. For each kind of
 * change that an expansion can rest on: expand with a cache, change it, expand again with
 * the cache and without.
 */

import { afterAll, afterEach, describe, expect, it, vi } from "vitest";
import { execFileSync } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { fileURLToPath } from "node:url";
import { config } from "@typesugar/core";
import { createPipeline } from "../src/pipeline.js";
import { CLI_TIMEOUT, cliProjects, hasBuild } from "./cli-project.js";

const here = path.dirname(fileURLToPath(import.meta.url));
const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "typesugar-record-")));
fs.symlinkSync(path.resolve(here, "../../../node_modules"), path.join(root, "node_modules"));
afterAll(() => fs.rmSync(root, { recursive: true, force: true }));
afterEach(() => {
  vi.unstubAllEnvs();
  config.reset();
});

let count = 0;
function project(texts: Record<string, string>, compilerOptions: object = {}) {
  const dir = path.join(root, `p${count++}`, "app");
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
  expect(before.errors).toEqual([]);
  expect(p.expand()).toEqual({ ...before, isHit: true });
  change();
  const after = p.expand(false);
  expect(after.code).not.toBe(before.code);
  expect(p.expand()).toEqual(after);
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

  it("in memory either", () => {
    const p = project({ "src/main.ts": comptimeOf("{}", "Math.random()") });
    const main = path.join(p.dir, "src/main.ts");
    const pipeline = createPipeline(path.join(p.dir, "tsconfig.json"));
    const [first, second] = [pipeline.transform(main), pipeline.transform(main)];
    expect(second.code).not.toBe(first.code);
    expect(second.restsOnMoreThanFiles).toBe(true);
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

  it("a TYPESUGAR_* variable", () => {
    const p = project({ "src/main.ts": WHEN });
    expectNoticed(p, () => vi.stubEnv("TYPESUGAR_FEATURES__X", "1"));
  });
});

/** Installed for real, without a network: the packages are tarballs next to the project. */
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

  it("without a list: a new version of any package the program has", () => {
    const p = project(uses("dep"));
    const install = (version: string, deep: string): void => {
      p.write("node_modules/dep/package.json", { name: "dep", version: "1.0.0", types: "i.d.ts" });
      p.write("node_modules/dep/i.d.ts", `export * from "deep";\n`);
      p.write("node_modules/deep/package.json", { name: "deep", version, types: "i.d.ts" });
      p.write("node_modules/deep/i.d.ts", deep);
    };
    // The folder above has this repo's packages, and pnpm's list of them.
    const links = path.join(p.dir, "node_modules");
    fs.mkdirSync(links);
    for (const name of ["typesugar", "@typesugar"]) {
      fs.symlinkSync(path.join(root, "node_modules", name), path.join(links, name));
    }
    install("1.0.0", ONE);
    const above = path.join(root, "node_modules");
    fs.renameSync(above, `${above}-away`);
    try {
      for (const name of ["typesugar", "@typesugar"]) {
        fs.unlinkSync(path.join(links, name));
        fs.symlinkSync(fs.realpathSync(path.join(`${above}-away`, name)), path.join(links, name));
      }
      expectNoticed(p, () => install("1.0.1", TWO));
    } finally {
      fs.renameSync(`${above}-away`, above);
    }
  });
});

/** What a process reads once needs another process to be read again. */
describe.runIf(hasBuild).concurrent("across processes", { timeout: CLI_TIMEOUT }, () => {
  const cliProject = cliProjects();
  const macros =
    `const { answer } = require("./answer.cjs");\n` +
    `exports.__typesugar_macros__ = [{ kind: "expression", name: "answer", module: "sib-macros", ` +
    `description: "", expand: (ctx) => ctx.factory.createNumericLiteral(answer) }];\n`;

  it("a file that a linked macro package loads", async () => {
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
    put("answer.cjs", "exports.answer = 1;\n");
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
    put("answer.cjs", "exports.answer = 2;\n");
    expect(await run()).toContain("got 2");
  });
});
