/**
 * The CLI builds its program from text it rewrites first: `F<A>` on a type parameter, and
 * labeled blocks in expression position. Every file of the program gets both, however it is
 * reached, and errors are reported where the user wrote them.
 *
 * Build first: `pnpm --filter @typesugar/transformer build`.
 */

import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { execFile, spawn } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { fileURLToPath } from "node:url";

const pkgRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const cliPath = path.join(pkgRoot, "dist", "cli.js");
const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "typesugar-rewritten-")));
fs.symlinkSync(path.resolve(pkgRoot, "../../node_modules"), path.join(root, "node_modules"));
afterAll(() => fs.rmSync(root, { recursive: true, force: true }));

function project(name: string, files: Record<string, string>, listed: string[]) {
  const dir = path.join(root, name);
  fs.mkdirSync(dir);
  const write = (file: string, text: string) => fs.writeFileSync(path.join(dir, file), text);
  const compilerOptions = {
    target: "ES2022",
    module: "NodeNext",
    strict: true,
    skipLibCheck: true,
    types: ["node"],
    outDir: "out",
    rootDir: ".",
  };
  write("package.json", `{ "type": "module", "private": true }`);
  write("tsconfig.json", JSON.stringify({ compilerOptions, files: listed }));
  for (const [file, text] of Object.entries(files)) write(file, text);
  const cli = (...args: string[]): Promise<{ stdout: string; output: string }> =>
    new Promise((resolve) =>
      execFile(process.execPath, [cliPath, ...args], { cwd: dir }, (_, stdout, stderr) =>
        resolve({ stdout, output: stdout + stderr })
      )
    );
  return { dir, write, cli };
}

/** `file(line,column) TScode` of each error and warning in `output`. */
const found = (output: string): string[] =>
  [...output.matchAll(/^(.+?)(\(\d+,\d+\)): (?:error|warning) (TS\d+)/gm)]
    .map(([, file, at, code]) => `${path.basename(file)}${at} ${code}`)
    .sort();

const COMMANDS = ["check", "check --strict", "build"];

const LABELS = `import "typesugar/required";
import "@typesugar/std/syntax/do";
`;
// Each file needs both rewrites, and has its errors below what they change. In the first,
// the import and the `F<A>` stand below a block in a template, which hides them from TypeScript.
const FILES = {
  "entry.ts": `${LABELS}export const label = \`\${let: { a << [1] } yield: { a }}\`;
import { list } from "./block.js";
export interface Shelf<F> { add<A>(fa: F<A>): F<A> }
export const text: string = 1;
// @ts-expect-error: nothing is wrong
export const numbers: number[] = list;
`,
  "block.ts": `${LABELS}export type { Box } from "./kinds.mjs";
export const list = let: { a << [1] } yield: { a + 1 };
export interface Shelf<F> { add<A>(fa: F<A>): F<A> }
export const text: string = 1;
`,
  "kinds.mts": `export interface Box<F> { map<A, B>(fa: F<A>, f: (a: A) => B): F<B> }
export const text: string = 1;
`,
};
const ERRORS = [
  "block.ts(6,14) TS2322",
  "entry.ts(6,14) TS2322",
  "entry.ts(7,1) TS2578",
  "kinds.mts(2,14) TS2322",
];

describe
  .runIf(fs.existsSync(cliPath))
  .concurrent("files of which `tsconfig.json` lists one", () => {
    let p: ReturnType<typeof project>;
    beforeAll(() => {
      p = project("listed", FILES, ["entry.ts"]);
    });

    it.each([["check"], ["check", "--strict"], ["build"]])("%s %s", async (...args) => {
      expect(found((await p.cli(...args)).output)).toEqual(ERRORS);
    });

    it("check --json", async () => {
      const { diagnostics } = JSON.parse((await p.cli("check", "--json")).stdout);
      const at = diagnostics.map(
        (d: { file: string; code: string; start: { line: number; column: number } }) =>
          `${d.file}(${d.start.line},${d.start.column}) ${d.code}`
      );
      expect(at.sort()).toEqual(ERRORS);
    });

    it("expand --ast", async () => {
      p.write(
        "arrow.ts",
        `${LABELS}export const f = (xs: number[]) => let: { x << xs } yield: { x };\n`
      );
      const { stdout } = await p.cli("expand", "--ast", "arrow.ts");
      const names = [...stdout.matchAll(/"escapedText": "(\w+)"/g)].map(([, name]) => name);
      expect(names).not.toContain("yield");
      expect(names).not.toContain("let");
    });

    it("watch, across an edit", async () => {
      const w = project("watched", FILES, ["entry.ts"]);
      const child = spawn(process.execPath, [cliPath, "watch"], { cwd: w.dir });
      try {
        let output = "";
        const cycle = () =>
          new Promise<string>((resolve, reject) => {
            const read = () => {
              if (!/Found \d+ errors?\. Watching/.test(output)) return;
              const seen = output;
              output = "";
              child.stdout.off("data", read).off("close", closed);
              resolve(seen);
            };
            const closed = () => reject(new Error(`watch ended:\n${output}`));
            child.stdout.on("data", read).on("close", closed);
          });
        for (const stream of [child.stdout, child.stderr]) {
          stream.on("data", (chunk) => (output += chunk));
        }
        expect(found(await cycle())).toEqual(ERRORS);
        const next = cycle();
        w.write("kinds.mts", `// One more line.\n${FILES["kinds.mts"]}`);
        expect(found(await next)).toContain("kinds.mts(3,14) TS2322");
      } finally {
        child.kill();
      }
    });
  });

describe.runIf(fs.existsSync(cliPath)).concurrent("the CLI", () => {
  it.each(COMMANDS)("names the label that a file doesn't import (TS9224): %s", async (command) => {
    const block = "(xs: number[]) => let: { x << xs } yield: { x }";
    const files = {
      // One loads the package that offers the label, and one imports nothing.
      "a.ts": `import "typesugar/required";
import type { Eq } from "@typesugar/std";
export interface Shelf<F> { add<A>(fa: F<A>, eq: Eq<A>): F<A> }
export const f = ${block};
`,
      "b.ts": `export const g = ${block};\n`,
    };
    const { cli } = project(`hints ${command}`, files, Object.keys(files));
    const hints = found((await cli(...command.split(" "))).output).filter((d) =>
      d.endsWith("TS9224")
    );
    expect(hints).toEqual(["a.ts(4,36) TS9224", "b.ts(1,36) TS9224"]);
  });

  it("runs a file that imports `.mts` and `.cts` ones with macros", async () => {
    const macro = (name: string, value: string) => `import "typesugar/required";
import { comptime } from "typesugar";
export const ${name} = comptime(() => ${value});
`;
    const files = {
      "a.ts": `import { n } from "./b.mjs";\nimport { m } from "./c.cjs";\nconsole.log("got", n, m);\n`,
      "b.mts": macro("n", "1 + 1"),
      "c.cts": macro("m", "1 + 2"),
    };
    const { cli } = project("run", files, ["a.ts"]);
    expect((await cli("run", "a.ts")).stdout).toContain("got 2 3");
  });
});
