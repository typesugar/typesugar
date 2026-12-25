/**
 * A project with TypeScript 7.1: that checks what the macros made, and writes it
 * (PEP-071). What 7.1 can and TypeScript 6 can't, and where its errors and source
 * maps lead. That both find the same is in `checked-text-agreement.test.ts`, and the
 * declarations are in `declarations-expanded.test.ts`.
 *
 * Build first: `pnpm --filter @typesugar/transformer build`.
 */

import { afterAll, afterEach, describe, expect, it } from "vitest";
import { spawnSync } from "node:child_process";
import * as fs from "node:fs";
import { SourceMap } from "node:module";
import * as path from "node:path";
import { cliProjects, CLI_TIMEOUT, found, hasBuild, linkPackagesWith7 } from "./cli-project.js";
import { createPipeline } from "../src/pipeline.js";
import { stopApis } from "../src/project-checker/api.js";

const GUARD = `import "typesugar/required";\n`;
const project = cliProjects();
let count = 0;
/** One with TypeScript 7.1, unless `version` is another. */
function make(texts: Record<string, string>, options: object = {}, files?: string[]) {
  const made = project(`p${count++}`, texts, { options, files });
  linkPackagesWith7(made.dir);
  return made;
}

describe.runIf(hasBuild)("a project with TypeScript 7.1", { timeout: CLI_TIMEOUT }, () => {
  it("can use syntax that TypeScript 6 doesn't know, and derive from a type in such a file", async () => {
    const { dir, cli } = make(
      {
        "wasm.ts": `import source add from "./add.wasm";
export const module: WebAssembly.Module = add;
export interface Vec { x: number; y: number }
`,
        "add.d.wasm.ts": `declare const module: WebAssembly.Module;\nexport default module;\n`,
        "app.ts": `${GUARD}import { summon } from "typesugar";
import { Eq } from "@typesugar/std";
import type { Vec } from "./wasm.js";
/** @derive(Eq) */
export interface Named extends Vec { name: string }
export const isSame = (a: Named, b: Named) => summon<Eq<Named>>().equals(a, b);
`,
      },
      { module: "ESNext", moduleResolution: "Bundler", allowArbitraryExtensions: true }
    );
    fs.writeFileSync(path.join(dir, "add.wasm"), Buffer.from("\0asm\x01\0\0\0", "latin1"));
    expect((await cli("build")).output).toBe("");
    const out = (name: string) => fs.readFileSync(path.join(dir, "out", name), "utf8");
    expect(out("wasm.js")).toContain(`import source add from "./add.wasm";`);
    expect(out("app.js")).toMatch(/a\.x === b\.x && a\.y === b\.y/);
  });

  it("writes a string that holds a directive as it is", async () => {
    const { dir, cli } = make({
      "app.ts": `${GUARD}import { comptime } from "typesugar";
const text = \`
// @ts-ignore
// @ts-expect-error
\`;
// @ts-expect-error: applied as written
const wrong: string = comptime(() => 1);
console.log(text, wrong);
`,
    });
    expect((await cli("build")).output).toBe("");
    const { stdout } = spawnSync(process.execPath, ["out/app.js"], { cwd: dir, encoding: "utf8" });
    expect(stdout).toBe("\n// @ts-ignore\n// @ts-expect-error\n 1\n");
  });

  it("reports what stops a declaration from being written where the code is written", async () => {
    const { cli } = make(
      {
        "app.ts": `${GUARD}import { comptime } from "typesugar";
export const four = comptime(() => {
  return 2 + 2;
});
export const Hidden = class { private secret = four; read() { return this.secret; } };
`,
      },
      { declaration: true }
    );
    expect(found((await cli("check")).output)).toEqual(["app.ts(6,14) TS4094"]);
    expect(found((await cli("build")).output)).toEqual(["app.ts(6,14) TS4094"]);
  });

  it("reports an import that leads nowhere, though a macro removes it", async () => {
    const { cli } = make({
      "app.ts": `${GUARD}import { pipe } from "@typesugar/std";
import { comptime } from "typesugar";
export const two = pipe(1, (n: number) => n + 1);
export const three = comptime(() => 3);
`,
    });
    expect(found((await cli("check")).output)).toEqual(["app.ts(2,10) TS2305"]);
  });

  it.each([[{ sourceMap: true }], [{ inlineSourceMap: true, inlineSources: true }]])(
    "writes source maps that lead to the text as written: %j",
    async (options) => {
      const text = `${GUARD}import "@typesugar/std/syntax/do";
import { comptime } from "typesugar";
const list = seq: { a << [1, 2] } yield: { a + 1 };
const plain = comptime(() => 5) + list.length; const marked = "here";
`;
      const { dir, cli } = make({ "app.ts": `${text}export { plain, marked };\n` }, options);
      expect((await cli("build")).output).toBe("");
      const js = fs.readFileSync(path.join(dir, "out/app.js"), "utf8");
      const inline = /sourceMappingURL=data:application\/json;base64,(\S+)/.exec(js);
      const map = inline
        ? Buffer.from(inline[1], "base64").toString()
        : fs.readFileSync(path.join(dir, "out/app.js.map"), "utf8");
      if (inline) expect(JSON.parse(map).sourcesContent[0]).toContain("seq: {");
      const lines = js.split("\n");
      const line = lines.findIndex((l) => l.includes(`"here"`));
      const column = lines[line].indexOf(`"here"`);
      const at = new SourceMap(JSON.parse(map)).findEntry(line, column);
      const written = text.split("\n");
      const wrote = written.findIndex((l) => l.includes(`"here"`));
      expect(at).toMatchObject({
        originalLine: wrote,
        originalColumn: written[wrote].indexOf(`"here"`),
      });
    }
  );

  it("watch follows the files and the options of the project", async () => {
    const { write, dir, watch } = make({ "app.ts": "export const a: number = 1;\n" });
    const options = JSON.parse(fs.readFileSync(path.join(dir, "tsconfig.json"), "utf8"));
    delete options.files;
    options.exclude = ["out"];
    write("tsconfig.json", JSON.stringify(options));
    const { cycle, stop } = watch();
    try {
      expect(found(await cycle())).toEqual([]);
      write("more.ts", "const unused = 1;\nexport const b: string = 2;\n");
      expect(found(await cycle())).toEqual(["more.ts(2,14) TS2322"]);
      options.compilerOptions.noUnusedLocals = true;
      write("tsconfig.json", JSON.stringify(options));
      expect(found(await cycle())).toEqual(["more.ts(1,7) TS6133", "more.ts(2,14) TS2322"]);
      write("more.ts", "export const b: string = `2`;\n");
      expect(found(await cycle())).toEqual([]);
      expect(fs.readFileSync(path.join(dir, "out/more.js"), "utf8")).toContain("`2`");
    } finally {
      stop();
    }
  });

  it("has one with an API that can't be used checked by TypeScript 6, and says so", async () => {
    const { dir, cli } = make({ "app.ts": "export const a: string = 1;\n" });
    const installed = path.join(dir, "node_modules/typescript");
    const real = fs.realpathSync(installed);
    fs.unlinkSync(installed);
    fs.mkdirSync(installed);
    for (const name of fs.readdirSync(real)) {
      if (name !== "package.json")
        fs.symlinkSync(path.join(real, name), path.join(installed, name));
    }
    const manifest = JSON.parse(fs.readFileSync(path.join(real, "package.json"), "utf8"));
    const old = { ...manifest, version: "7.0.2" };
    fs.writeFileSync(path.join(installed, "package.json"), JSON.stringify(old));
    const { output } = await cli("check");
    expect(output).toMatch(/Checking with TypeScript 6\S+: the project has TypeScript 7\.0\.2/);
    expect(found(output)).toEqual(["app.ts(1,14) TS2322"]);
  });
});

describe("a bundler plugin's check with TypeScript 7.1", { timeout: CLI_TIMEOUT }, () => {
  afterEach(stopApis);
  afterAll(stopApis);

  it("sees each edit, and starts again when the process has ended", () => {
    const { dir, write } = make({
      "app.ts": `import { one } from "./one.js";\nexport const a: number = one;\n`,
      "one.ts": "export const one = 1;\n",
    });
    const pipeline = createPipeline(path.join(dir, "tsconfig.json"), { strict: "incremental" });
    const codes = () => pipeline.strictTypecheck().map((d) => d.code);
    expect(codes()).toEqual([]);
    write("one.ts", "export const one = `1`;\n");
    pipeline.invalidate(path.join(dir, "one.ts"));
    expect(codes()).toEqual([2322]);
    stopApis();
    expect(codes()).toEqual([2322]);
    write("one.ts", "export const one = 2;\n");
    pipeline.invalidate(path.join(dir, "one.ts"));
    expect(codes()).toEqual([]);
  });
});
