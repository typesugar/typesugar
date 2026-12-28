/**
 * typesugar's JSDoc tags under ts-patch's real `tspc`. The `tsc` command skips most JSDoc comments
 * of a `.ts` file, which `ts.createProgram` in a test doesn't. ts-patch has it read them all, for
 * the `tsp` key in this package's package.json. Where that comes too late, TS9709 says so.
 *
 * Build first: `pnpm --filter @typesugar/transformer build`.
 */

import { execFile, spawn } from "node:child_process";
import * as fs from "node:fs";
import * as path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { CLI_TIMEOUT, cliProjects, found, hasBuild, tempFolder } from "./cli-project.js";

const here = path.dirname(fileURLToPath(import.meta.url));
const tspc = path.resolve(here, "../../../node_modules/ts-patch/bin/tspc.js");

const TEXTS = {
  "size.ts": `export type Size = number;
`,
  "derive.ts": `import { type Eq } from "typesugar";
import type { Size } from "./size.js";
/** @derive(Eq) */
export interface Point { x: Size }
`,
  "extension.ts": `import type { Size } from "./size.js";
/** @extension */
export function double(n: Size) { return n * 2; }
// @ts-expect-error TypeScript checks the call as written.
export const four = (2).double();
`,
  "impl.ts": `import { implicit } from "typesugar";
import type { Size } from "./size.js";
/** @typeclass */
export interface Show<A> { show(a: A): string }
export interface User { name: string; size: Size }
/** @impl Show<User> */
export const showUser: Show<User> = { show: (u) => u.name };
const show = <A>(a: A, S: Show<A> = implicit()): string => S.show(a);
export const shown = show<User>({ name: "Ada", size: 1 });
`,
  "cents.ts": `import "typesugar";
import type { Size } from "./size.js";
/** @opaque number */
export interface Cents { readonly value: Size }
/** @opaque-identity */
export function Cents(n: number): Cents { return n as unknown as Cents; }
`,
  "opaque.ts": `import { Cents } from "./cents.js";
export const three = Cents(1).value + 2;
`,
  // The tags that decide this one are in the `.d.ts` files of a package.
  "operator.ts": `import { type Eq } from "@typesugar/std";
import "@typesugar/std/syntax/eq/ops";
/** @derive(Eq) */
export interface Version { major: number }
const one = (): Version => ({ major: 1 });
export const same = one() === one();
`,
};
const ALL_WORK = { derive: true, extension: 4, impl: "Ada", opaque: 3, operator: true };
const READ = `const from = async (file, read) => {
  try { return await read(await import("./out/" + file + ".js")); } catch (e) { return e.message; }
};
console.log(JSON.stringify({
  derive: await from("derive", (m) => m.Point.Eq.equals({ x: 1 }, { x: 1 })),
  extension: await from("extension", (m) => m.four),
  impl: await from("impl", (m) => m.shown),
  opaque: await from("opaque", (m) => m.three),
  operator: await from("operator", (m) => m.same),
}));
`;

/** codec's macro reads the tags of `Conf`, which this file doesn't declare. */
const USE_CODEC = `import { codecSchema } from "@typesugar/codec";
import type { Conf } from "./conf.js";
export const schema = codecSchema<Conf>(2, {});
`;

const plugins = [{ transform: "@typesugar/transformer", type: "program" }];

describe.skipIf(!hasBuild || !fs.existsSync(tspc))(
  "JSDoc tags under tspc",
  { timeout: CLI_TIMEOUT },
  () => {
    const makeProject = cliProjects();
    // One of our own: each process of the suite that patches TypeScript writes to it.
    const env = { ...process.env, TSP_CACHE_DIR: tempFolder("ts-patch") };

    function project(name: string, options: object, texts: Record<string, string> = TEXTS) {
      const made = makeProject(name, texts, { options });
      made.write("read.mjs", READ);
      const config = { type: "module", typesugar: { requiredGuard: "off" } };
      made.write("package.json", JSON.stringify(config));
      const node = (...args: string[]) =>
        new Promise<string>((resolve) =>
          execFile(process.execPath, args, { cwd: made.dir, env }, (_, stdout, stderr) =>
            resolve(stdout + stderr)
          )
        );
      const results = async () => JSON.parse(await node("read.mjs"));
      const addPlugin = () => {
        const settings = JSON.parse(fs.readFileSync(path.join(made.dir, "tsconfig.json"), "utf-8"));
        settings.compilerOptions.plugins = plugins;
        made.write("tsconfig.json", JSON.stringify(settings));
      };
      return {
        ...made,
        node,
        results,
        addPlugin,
        compile: (...args: string[]) => node(tspc, ...args),
      };
    }

    /** `next()` is what the watch prints until it waits for a change. */
    function watching(dir: string, ...args: string[]) {
      const child = spawn(process.execPath, [tspc, ...args, "--preserveWatchOutput"], {
        cwd: dir,
        env,
      });
      let output = "";
      for (const stream of [child.stdout, child.stderr]) stream.on("data", (d) => (output += d));
      const next = async () => {
        const end = () => /Found \d+ errors?\. Watching/.exec(output);
        while (!end()) {
          if (child.exitCode !== null) throw new Error(`the watch ended:\n${output}`);
          await new Promise((resolve) => setTimeout(resolve, 20));
        }
        // It says that it waits before the system watches the files, and can report one save twice.
        await new Promise((resolve) => setTimeout(resolve, 1000));
        const printed = output;
        output = "";
        return printed;
      };
      return { next, stop: () => child.kill() };
    }

    it.each([
      ["-p", ["-p", "."], {}],
      ["--incremental", ["-p", ".", "--incremental"], {}],
      ["-b", ["-b"], { composite: true }],
    ])("are read with %s", async (name, args, options) => {
      const { compile, results } = project(`once${name}`, { ...options, plugins });
      expect(await compile(...args)).toBe("");
      expect(await results()).toEqual(ALL_WORK);
    });

    it.each([
      ["--watch", ["-p", ".", "--watch"], {}],
      ["-b --watch", ["-b", "--watch"], { composite: true }],
    ])("are read with %s, after an edit too", async (name, args, options) => {
      const { dir, write, results } = project(name, { ...options, plugins });
      const watch = watching(dir, ...args);
      try {
        expect(found(await watch.next())).toEqual([]);
        expect(await results()).toEqual(ALL_WORK);
        write("extension.ts", TEXTS["extension.ts"].replace("n * 2", "n + n + 1"));
        expect(found(await watch.next())).toEqual([]);
        expect(await results()).toEqual({ ...ALL_WORK, extension: 5 });
      } finally {
        watch.stop();
      }
    });

    it.each([
      [
        "an `@extension` function",
        `import "typesugar";
declare global { interface Number { twice(): number } }
/** @extension */
function twice(n: number) { return n * 2; }
export const result = ((n: number) => n.twice())(4);
`,
        8,
      ],
      [
        "an `@impl` instance",
        `import "typesugar";
/** @typeclass */
interface Tag<A> { tag(a: A): string }
type Entries = Record<string, () => string>;
/** @impl Tag<Entries> */
const tagEntries: Tag<Entries> = { tag: () => "instance" };
const read = (entries: Entries) => [entries.tag(), entries.load()];
export const result = read({ tag: () => "entry", load: () => "entry" });
`,
        ["instance", "entry"],
      ],
    ])("are read of %s in the file that uses it", async (name, text, expected) => {
      const own = { "own.ts": text };
      const { compile, node } = project(name.replace(/\W+/g, "-"), { plugins }, own);
      expect(await compile("-p", ".")).toBe("");
      const read = `import("./out/own.js").then((m) => console.log(JSON.stringify(m.result)))`;
      expect(JSON.parse(await node("--input-type=module", "-e", read))).toEqual(expected);
    });

    it("are an error in a watch that read the files before it had the plugin", async () => {
      const { dir, write, compile, results, addPlugin } = project("plugin-added", {
        incremental: true,
      });
      const watch = watching(dir, "-p", ".", "--watch");
      try {
        await watch.next();
        addPlugin();
        await watch.next();
        // Emits the files that import it, which are not read again.
        write("size.ts", "export type Size = 1 | 2 | 3 | number;\n");
        const output = await watch.next();
        expect(found(output)).toContain("derive.ts(3,5) TS9709");
        expect(output).toMatch(/skipped @derive here and in \d+ more files, .*`typesugar build`/);
        expect((await results()).derive).not.toBe(true);
        // A saved file is read again, now with its tags. The old error can still be printed:
        // ts-patch gives it to every file emitted with it, and the watch keeps it for each.
        write("derive.ts", `${TEXTS["derive.ts"]}export const saved = true;\n`);
        await watch.next();
        expect((await results()).derive).toBe(true);
      } finally {
        watch.stop();
      }
      // TypeScript has kept the error, so its page says to delete the file.
      expect(await compile("-p", ".")).toContain("TS9709");
      fs.rmSync(path.join(dir, "out/tsconfig.tsbuildinfo"));
      expect(await compile("-p", ".")).toBe("");
      expect(await results()).toEqual(ALL_WORK);
    });

    it("are an error there in a file that doesn't import the macro that reads them", async () => {
      const conf = "export interface Conf {\n  /** @since(2) */\n  extra: string;\n}\n";
      const { dir, write, addPlugin } = project(
        "plugin-added-codec",
        {},
        { "conf.ts": conf, "use.ts": USE_CODEC }
      );
      const watch = watching(dir, "-p", ".", "--watch");
      try {
        await watch.next();
        addPlugin();
        await watch.next();
        write("use.ts", `${USE_CODEC}export const saved = true;\n`);
        expect(found(await watch.next())).toContain("conf.ts(2,7) TS9709");
      } finally {
        watch.stop();
      }
    });

    /** Two projects: `plain`, which has no plugin and is built first, and one that has it. */
    function withPlainFirst(name: string, plain: string, texts?: Record<string, string>) {
      const made = project(name, { composite: true, plugins }, texts);
      const dir = path.join(made.dir, "plain");
      fs.mkdirSync(dir);
      fs.writeFileSync(path.join(dir, "index.ts"), plain);
      const config = JSON.parse(fs.readFileSync(path.join(made.dir, "tsconfig.json"), "utf-8"));
      const { plugins: _, ...options } = config.compilerOptions;
      const configurePlain = (compilerOptions: object) =>
        fs.writeFileSync(
          path.join(dir, "tsconfig.json"),
          JSON.stringify({ compilerOptions, files: ["index.ts"] })
        );
      configurePlain(options);
      made.write("tsconfig.json", JSON.stringify({ ...config, references: [{ path: "plain" }] }));
      return { ...made, addPluginToPlain: () => configurePlain(config.compilerOptions) };
    }

    it("are an error with -b in the `.d.ts` files that a project without the plugin read first", async () => {
      const { compile, results, addPluginToPlain } = withPlainFirst(
        "plain-first",
        `import "@typesugar/std/syntax/eq/ops";\nexport const plain = 1;\n`
      );
      const output = await compile("-b");
      expect(output).toMatch(/\.d\.ts\(\d+,\d+\): error TS9709: .*`typesugar build`/);
      // The project's own tags are read. The package's aren't, so `===` compares references.
      expect(await results()).toMatchObject({ derive: true, extension: 4, operator: false });

      // What TS9709's page says to do. TypeScript has kept the error, so the plugin isn't enough.
      addPluginToPlain();
      expect(await compile("-b")).toContain("TS9709");
      expect(await compile("-b", "--force")).toBe("");
      expect(await results()).toEqual(ALL_WORK);
    });

    it("are an error there in a `.d.ts` for a macro of an optional package", async () => {
      const { compile, node, write, addPluginToPlain } = withPlainFirst(
        "plain-first-codec",
        `import type { Conf } from "../conf.js";\nexport type Plain = Conf;\n`,
        { "schema.ts": USE_CODEC }
      );
      write(
        "conf.d.ts",
        `export interface Conf {
  name: string;
  /** @since(2) @defaultValue("x") */
  extra: string;
}
`
      );
      expect(found(await compile("-b"))).toContain("conf.d.ts(3,7) TS9709");
      addPluginToPlain();
      expect(await compile("-b", "--force")).toBe("");
      const read = `import("./out/schema.js").then((m) => console.log(JSON.stringify(m.schema)))`;
      const { fields } = JSON.parse(await node("--input-type=module", "-e", read));
      expect(fields).toContainEqual(
        expect.objectContaining({ name: "extra", since: 2, defaultValue: "x" })
      );
    });

    it.each([
      [
        "are an error there with a description after `@impl`",
        `interface Eq2<A> { eq(a: A, b: A): boolean }
/** @impl Eq2 - by n */
export declare const eqBox: Eq2<{ n: number }>;
`,
        ["conf.d.ts(2,5) TS9709"],
      ],
      [
        "are an error there with a description after `@derive`",
        `/** @derive Eq - by its fields */
export interface Box { n: number }
`,
        ["conf.d.ts(1,5) TS9709"],
      ],
      [
        "are no error there if codec ignores them too, as in fast-check",
        `export interface Box {
  /** @defaultValue (v =&gt; v) */
  selector?: unknown;
}
`,
        [],
      ],
    ])("%s", async (name, text, errors) => {
      const { compile, write } = withPlainFirst(
        `plain-first-${name.replace(/\W+/g, "-")}`,
        `import type {} from "../conf.js";\nexport const plain = 1;\n`,
        { "own.ts": `import "@typesugar/codec";\nimport type {} from "./conf.js";\n` }
      );
      write("conf.d.ts", text);
      expect(found(await compile("-b"))).toEqual(errors);
    });
  }
);
