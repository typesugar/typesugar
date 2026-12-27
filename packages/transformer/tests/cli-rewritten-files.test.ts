/**
 * The CLI builds its program from text it rewrites first: `F<A>` on a type parameter, and
 * labeled blocks in expression position. Every file of the program gets both, however it is
 * reached, and errors are reported where the user wrote them.
 */

import { beforeAll, describe, expect, it } from "vitest";
import * as fs from "node:fs";
import * as path from "node:path";
import { CLI_TIMEOUT, cliProjects, found, hasBuild, type CliProject } from "./cli-project.js";

const project = cliProjects();

const COMMANDS = ["check", "check --strict", "build"];

const LABELS = `import "typesugar/required";
import "@typesugar/std/syntax/do";
`;
// Each file needs both rewrites, and has its errors below what they change. In the first,
// the import and the `F<A>` stand below a block in a template, which hides them from TypeScript.
const FILES = {
  "entry.ts": `${LABELS}export const label = \`\${seq: { a << [1] } yield: { a }}\`;
import { list } from "./block.js";
export interface Shelf<F> { add<A>(fa: F<A>): F<A> }
export const text: string = 1;
// @ts-expect-error: nothing is wrong
export const numbers: number[] = list;
`,
  "block.ts": `${LABELS}export type { Box } from "./kinds.mjs";
export const list = seq: { a << [1] } yield: { a + 1 };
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
  .runIf(hasBuild)
  .concurrent("files of which `tsconfig.json` lists one", { timeout: CLI_TIMEOUT }, () => {
    let p: CliProject;
    beforeAll(() => {
      p = project("listed", FILES, { files: ["entry.ts"] });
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
        `${LABELS}export const f = (xs: number[]) => seq: { x << xs } yield: { x };\n`
      );
      const { stdout } = await p.cli("expand", "--ast", "arrow.ts");
      const names = [...stdout.matchAll(/"escapedText": "(\w+)"/g)].map(([, name]) => name);
      expect(names).not.toContain("yield");
      expect(names).not.toContain("let");
    });

    it("watch, across an edit", async () => {
      const w = project("watched", FILES, { files: ["entry.ts"] });
      const { cycle, stop } = w.watch();
      try {
        expect(found(await cycle())).toEqual(ERRORS);
        const next = cycle();
        w.write("kinds.mts", `// One more line.\n${FILES["kinds.mts"]}`);
        expect(found(await next)).toContain("kinds.mts(3,14) TS2322");
      } finally {
        stop();
      }
    });
  });

describe.runIf(hasBuild).concurrent("the CLI", { timeout: CLI_TIMEOUT }, () => {
  it.each(COMMANDS)("names the label that a file doesn't import (TS9224): %s", async (command) => {
    const block = "(xs: number[]) => seq: { x << xs } yield: { x }";
    const files = {
      // One loads the package that offers the label, and one imports nothing.
      "a.ts": `import "typesugar/required";
import type { Eq } from "@typesugar/std";
export interface Shelf<F> { add<A>(fa: F<A>, eq: Eq<A>): F<A> }
export const f = ${block};
`,
      "b.ts": `export const g = ${block};\n`,
      // One stands below a block that the file does import the label of.
      "c.ts": `import "typesugar/required";
import { let as doLet } from "@typesugar/std/syntax/do";
export const list = \`\${doLet: { a << [1] } yield: { a }}\`;
export const h = ${block};
`,
      // After a line with only `return`, it is a statement.
      "d.ts": `import "typesugar/required";
export function nothing(xs: number[]) {
  return
  par: { x << xs } yield: { x }
}
`,
    };
    const { cli } = project(`hints ${command}`, files);
    const hints = found((await cli(...command.split(" "))).output).filter((d) =>
      d.endsWith("TS9224")
    );
    expect(hints).toEqual([
      "a.ts(4,36) TS9224",
      "b.ts(1,36) TS9224",
      "c.ts(4,36) TS9224",
      "d.ts(4,3) TS9224",
    ]);
  });

  it("offers the import of a label after the file's last import", async () => {
    const text = `import "typesugar/required";
import { let as doLet } from "@typesugar/std/syntax/do";
export const f = (xs: number[]) => doLet: { x << xs } yield: { x };
import { n } from "./b.js";
export const g = (xs: number[]) => seq: { x << xs } yield: { x + n };
`;
    const { cli } = project("offers", { "a.ts": text, "b.ts": "export const n = 1;\n" });
    const { diagnostics } = JSON.parse((await cli("check", "--json")).stdout);
    const hint = diagnostics.find((d: { code: string }) => d.code === "TS9224");
    expect(hint.fixes[0].edits[0].start).toMatchObject({ line: 4, column: 28 });
  });

  it("names the line of an instance below calls written as methods, and tags it there", async () => {
    const before = `import "typesugar/required";
import type { Eq } from "typesugar";
import { same } from "./ops.js";
export class Item {
  #n = 1;
  has(o: Item): boolean {
    return this.#n === o.#n;
  }
}
export const early = (1)

  .same(
    2
  );
declare const maybe: { n: number } | undefined;
export const late = maybe
  ?.n
  .same(3);
`;
    const eqItem = `export const eqItem: Eq<Item> = { equals: (a, b) => a.has(b), notEquals: (a, b) => !a.has(b) };
`;
    const call = "export const here = new Item().same(new Item());\n";
    const files = {
      "ops.ts": `import "typesugar/required";
import { type Eq, implicit } from "typesugar";
/** @extension */
export function same<A>(a: A, b: A, E: Eq<A> = implicit()): boolean {
  return E.equals(a, b);
}
`,
      "item.ts": before + eqItem + call,
      "main.ts": `import "typesugar/required";
import { same } from "./ops.js";
import { Item, eqItem } from "./item.js";
void eqItem;
${call}`,
    };
    const { cli, dir } = project("tags", files);
    const { output } = await cli("check");
    expect(found(output)).toEqual(["item.ts(20,32) TS9001", "main.ts(5,32) TS9001"]);
    expect(output.match(/eqItem \(\S+?\) is an/g)).toEqual(
      Array(2).fill("eqItem (item.ts:19) is an")
    );
    expect((await cli("fix")).output).toContain("0 errors");
    expect(fs.readFileSync(path.join(dir, "item.ts"), "utf-8")).toBe(
      `${before}/** @impl */\n${eqItem}${call}`
    );
  });

  it("reports the errors of declaration files where they are", async () => {
    const text = `export interface Shelf<F> { add<A>(fa: F<A>): F<A> }
export const f = () => class { private x = 1 };
`;
    const { cli } = project("declarations", { "a.ts": text }, { options: { declaration: true } });
    expect(found((await cli("build")).output)).toEqual(["a.ts(2,14) TS4094"]);
  });

  it("preprocess: `.mts` and `.cts` files too", async () => {
    const text = "export interface Shelf<F> { add<A>(fa: F<A>): F<A> }\n";
    const { cli, dir } = project("preprocess", { "a.mts": text, "b.cts": text });
    await cli("preprocess", ".", "--outDir", "out");
    for (const file of ["a.mts", "b.cts"]) {
      expect(fs.readFileSync(path.join(dir, "out", file), "utf-8")).toContain("fa: Kind<F, A>");
    }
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
    const { cli } = project("run", files, { files: ["a.ts"] });
    expect((await cli("run", "a.ts")).stdout).toContain("got 2 3");
  });
});
