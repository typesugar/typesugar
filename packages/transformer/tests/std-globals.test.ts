/**
 * std's functions as methods of the built-in types: with nothing but the import in `check` and
 * `build`, and declared by `@typesugar/std/globals` for a ts-patched tsc, which checks the source
 * before typesugar runs.
 *
 * Build first: `pnpm --filter @typesugar/transformer build`.
 */

import { execFile, execFileSync } from "node:child_process";
import * as fs from "node:fs";
import * as path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { CLI_TIMEOUT, cliProjects, found, hasBuild } from "./cli-project.js";

const here = path.dirname(fileURLToPath(import.meta.url));
const tspc = path.resolve(here, "../../../node_modules/ts-patch/bin/tspc.js");

const TEXTS = {
  "imported.ts": `import { capitalize, clamp, head, isEven } from "@typesugar/std";
console.log(JSON.stringify([(50).clamp(0, 3), (4).isEven(), "ab".capitalize(), [7].head()]));
`,
  "forgotten.ts": `import { clamp } from "@typesugar/std";
export const right = (n: number) => n.clamp(0, 3);
export const call = (n: number) => n.isEven();
export const onlyRead = (n: number) => n.isOdd;
export const maybe = (n?: number) => n?.isPrime();
export const inChain = (n: number) => n.clamp(0, 3).isZero();
`,
  "imported-not-called.ts": `import { clamp } from "@typesugar/std";
export const read = (n: number) => n.clamp;
export const inside = (n: number) => clamp(n, 0, 3).toFixed(2).trim();
`,
  // The runtime has it, whoever else declares it.
  "polyfill.ts": `declare global { interface Number { isNegative(): boolean } }
Number.prototype.isNegative = function () { return Number(this) < 0; };
export const own = (-3).isNegative();
`,
};

/** What the emitted `file` prints. */
const run = (dir: string, file: string) =>
  execFileSync(process.execPath, [path.join(dir, "out", file)], { encoding: "utf-8" }).trim();

/** Where `TEXTS` has a method that no import makes a function call. */
const places = (code: string) => [
  `forgotten.ts(3,38) ${code}`,
  `forgotten.ts(4,42) ${code}`,
  `forgotten.ts(5,41) ${code}`,
  `forgotten.ts(6,53) ${code}`,
  `imported-not-called.ts(2,38) ${code}`,
];
/** Where typesugar is off, no import makes a method a function call. */
const OPTED_OUT = {
  "file.ts": `"use no typesugar";
import { clamp } from "@typesugar/std";
export const both = (n: number) => clamp(n, 0, 3) + n.clamp(0, 3) + Number(n.isEven());
`,
  "extensions.ts": `"use no typesugar extensions";
import { clamp } from "@typesugar/std";
export const both = (n: number) => clamp(n, 0, 3) + n.clamp(0, 3) + Number(n.isEven());
`,
};

/** What `TEXTS` calls and an import would make a function call. */
const CALLED = ["isEven", "isPrime", "isZero"];

describe.skipIf(!hasBuild)("std's functions as methods", { timeout: CLI_TIMEOUT }, () => {
  const project = cliProjects();
  const globals = { types: ["node", "@typesugar/std/globals"] };

  it("are not declared: without its import, one is TypeScript's error, with the import to add", async () => {
    const { cli } = project("without", TEXTS);
    const { output } = await cli("check");
    expect(found(output), output).toEqual(places("TS2339"));
    // A property that isn't called gets no hint: an import wouldn't help.
    const hints = [...output.matchAll(/^ {2}= help: Add `import { (\w+) } from "([^"]+)"`/gm)];
    expect(hints.map(([, name, from]) => `${name} of ${from}`)).toEqual(
      CALLED.map((name) => `${name} of @typesugar/std`)
    );
  });

  it("is imported from the package whose function takes the value", async () => {
    const { cli } = project("two-packages", {
      "a.ts": `import { clamp } from "@typesugar/std";
import type { Matrix } from "@typesugar/math";
export const turned = (m: Matrix<2, 3>) => m.transpose();
export const table = (m: number[][]) => m.transpose().length.clamp(0, 9);
`,
    });
    const { output } = await cli("check");
    const hints = [...output.matchAll(/Add `import { transpose } from "([^"]+)"`/g)];
    expect(hints.map(([, from]) => from)).toEqual(["@typesugar/math", "@typesugar/std"]);
  });

  it("gets no hint for a name that no function has, or that takes something else", async () => {
    const { cli } = project("no-hint", {
      "a.ts": `import { clamp } from "@typesugar/std";
export const none = (n: number) => n.clamp(0, 1).nothingLikeIt();
export const ofStrings = (n: number) => n.capitalize();
export const tooMany = (n: number) => n.isEven(1, 2);
export const made = (n: number) => [new n.isEven(), Number(new n.isOdd())];
`,
    });
    const { output } = await cli("check");
    expect(found(output).length, output).toBe(5);
    expect(output).not.toContain("Add `import");
  });

  it.each([
    ["without the declarations", {}, "TS2339"],
    ["with them", globals, "TS9062"],
  ])("get no advice to add an import that wouldn't help, %s", async (_, options, code) => {
    const lines = [
      `(isEven: boolean, n: number) => isEven || n.isEven()`,
      `(n: number) => (n.isEven)()`,
      `(n: number) => n.isEven!()`,
      `(b: string | boolean) => b.toInt()`,
      `(n: number) => n.isOdd`,
      `(n: number) => n.isZero()`,
    ];
    const own = lines.map((line, i) => `export const f${i} = ${line};\n`).join("");
    const { cli } = project(
      `no-help-${code}`,
      {
        "a.ts": `import { clamp, type isZero } from "@typesugar/std";
${own}export class Few extends Array<number> {
  first = () => super.head();
  last() { return this.last(); }
  all = () => clamp(this.length, 0, 3);
}
`,
      },
      { options }
    );
    const { output } = await cli("check");
    expect(found(output).filter((error) => error.endsWith(code)).length, output).toBe(7);
    expect(output).not.toContain("Add `import");
    expect((await cli("fix")).output).toContain("Nothing to fix");
  });

  it.each([
    ["without the declarations", {}],
    ["with them", globals],
  ])(
    "are there for a class that extends Array, once the import is added, %s",
    async (kind, options) => {
      const { cli, dir } = project(
        `few-${kind}`,
        {
          "a.ts": `import { clamp } from "@typesugar/std";
class Few extends Array<number> {
  rest = () => this.tail();
}
console.log(clamp(5, 0, 3), JSON.stringify(new Few(1, 2, 3).rest()));
`,
        },
        { options }
      );
      const { output } = await cli("check");
      expect(output).toMatch(/does not exist on type ['`]Few/);
      expect(output).toContain('Add `import { tail } from "@typesugar/std"`');
      await cli("fix");
      expect((await cli("build")).output).not.toContain("error");
      expect(run(dir, "a.js")).toBe("3 [2,3]");
    }
  );

  it("is only offered where the function takes any object", async () => {
    const { cli } = project("any-object", {
      "a.ts": `import { Some } from "@typesugar/fp";
class Form { name = Some("a") }
export const all = (form: Form, xs: number[]) => [form.valid(), xs.valid()];
`,
    });
    const { diagnostics } = JSON.parse((await cli("check", "--json")).stdout);
    const offered = [{ id: "add-import", preferred: false, safe: false }];
    const missing = diagnostics.filter((d: { code: string }) => d.code === "TS2339");
    expect(missing).toMatchObject([{ fixes: offered }, { fixes: offered }]);
  });

  it("declared for ts-patch, are errors where nothing makes them function calls", async () => {
    const { cli, dir } = project("with", TEXTS, { options: globals });
    for (const command of ["check", "build"]) {
      const { output } = await cli(command);
      expect(found(output), output).toEqual(places("TS9062"));
      for (const name of CALLED) {
        expect(output).toContain(`Add \`import { ${name} } from "@typesugar/std"\``);
      }
      expect(output).toContain(
        `Import 'isOdd' from "@typesugar/std" and call the function instead: \`isOdd(value)\`.`
      );
      expect(output).toContain("Call the function instead: `clamp(value)`.");
    }
    expect(run(dir, "imported.js")).toBe(`[3,true,"Ab",7]`);
  });

  it("declared for ts-patch, are errors in brackets and in a program without std too", async () => {
    const { cli } = project(
      "only-declared",
      { "a.ts": `export const all = [(42).clamp(0, 100), (4)["isEven"](), (4)[\`isOdd\`]];\n` },
      { options: globals }
    );
    const { output } = await cli("check");
    expect(found(output), output).toEqual(
      ["(1,26)", "(1,45)", "(1,62)"].map((at) => `a.ts${at} TS9062`)
    );
    // Nothing says whether std's function takes the value.
    const instead = [...output.matchAll(/Import '(\w+)' from "@typesugar\/std" and call/g)];
    expect(instead.map(([, name]) => name)).toEqual(["clamp", "isEven", "isOdd"]);
  });

  it("are errors in a file that opts out, without the advice to add an import", async () => {
    for (const [name, code, options] of [
      ["out-without", "TS2339", {}],
      ["out-with", "TS9062", globals],
    ] as const) {
      const { cli } = project(name, OPTED_OUT, { options });
      const { output } = await cli("check");
      expect(found(output), output).toEqual(
        ["extensions.ts(3,55)", "extensions.ts(3,78)", "file.ts(3,55)", "file.ts(3,78)"].map(
          (at) => `${at} ${code}`
        )
      );
      expect(output).not.toContain("Add `import");
      const instead = [...output.matchAll(/instead: `(\w+)/g)].map(([, name]) => name).sort();
      const ofBoth = ["clamp", "clamp", "isEven", "isEven"];
      expect(instead).toEqual(options === globals ? ofBoth : []);
    }
  });

  it("are errors where the file has something else of the name", async () => {
    const { cli } = project(
      "taken",
      {
        "own.ts": `export const isEven = (s: string) => s.length % 2 === 0;
`,
        "a.ts": `import { clamp } from "@typesugar/std";
import { isEven } from "./own.js";
export const f = (n: number) => [n.clamp(0, 3), n.isEven(), "ab".isEven()];
interface isOdd { odd: true }
export const g = (n: number, isPrime: isOdd) => [n.isOdd(), n.isPrime(), isPrime];
`,
      },
      { options: globals }
    );
    const { output } = await cli("check");
    expect(found(output), output).toEqual([
      "a.ts(3,51) TS9062",
      "a.ts(5,52) TS9062",
      "a.ts(5,63) TS9062",
    ]);
    const names = [...output.matchAll(/'(\w+)' is something else here/g)].map(([, n]) => n);
    expect(names).toEqual(["isEven", "isOdd", "isPrime"]);
  });

  it.each([
    ["without the declarations", {}, "typescript", "TS2339"],
    ["with them", globals, "typesugar", "TS9062"],
  ])("is imported by `typesugar fix`, %s", async (_, options, source, code) => {
    const { cli, dir } = project(
      `fixed-${code}`,
      {
        "a.ts": `import { clamp } from "@typesugar/std";
export const f = (n: number) => n.clamp(0, 3) + n.isEven().toString().length;
console.log(f(4));
`,
      },
      { options }
    );
    const { stdout } = await cli("check", "--json");
    const [error] = JSON.parse(stdout).diagnostics.filter((d: { code: string }) => d.code === code);
    expect(error).toMatchObject({
      source,
      help: expect.stringContaining('Add `import { isEven } from "@typesugar/std"`'),
      fixes: [{ id: "add-import", preferred: true, safe: true }],
    });
    await cli("fix");
    const text = fs.readFileSync(path.join(dir, "a.ts"), "utf-8");
    expect(text).toContain(`import { clamp, isEven } from "@typesugar/std";`);
    expect((await cli("build")).failed).toBe(false);
    expect(run(dir, "a.js")).toBe("7");
  });

  const plugins = [{ transform: "@typesugar/transformer", type: "program" }];
  const patched = { options: { ...globals, plugins } };
  const runPatched = (dir: string) =>
    new Promise<string>((resolve) =>
      execFile(process.execPath, [tspc, "-p", dir, "--pretty", "false"], { cwd: dir }, (_, out) =>
        resolve(out)
      )
    );

  it.skipIf(!fs.existsSync(tspc))("the same with a ts-patched tsc", async () => {
    const { dir } = project("patched", TEXTS, patched);
    const output = await runPatched(dir);
    expect(found(output), output).toEqual(places("TS9062"));
    expect(output).toContain('Add `import { isEven } from "@typesugar/std"`');
    expect(run(dir, "imported.js")).toBe(`[3,true,"Ab",7]`);
  });

  it.skipIf(!fs.existsSync(tspc))("a Range has its methods with a ts-patched tsc", async () => {
    const { dir } = project(
      "patched-range",
      {
        "a.ts": `import { last, step, to, toArray, type Range } from "@typesugar/std";
const odd: Range = (1).to(6).step(2);
console.log(JSON.stringify([(1).to(3).toArray(), odd.toArray(), odd.last()]));
`,
        "forgotten.ts": `import { to } from "@typesugar/std";
export const all = (1).to(3).toArray();
`,
        // Its import finds the declarations for require.
        "b.cts": `import { toArray, type Range } from "@typesugar/std";
export const all = (r: Range) => r.toArray();
`,
      },
      patched
    );
    const output = await runPatched(dir);
    expect(found(output), output).toEqual(["forgotten.ts(2,30) TS9062"]);
    expect(output).toContain('Add `import { toArray } from "@typesugar/std"`');
    expect(run(dir, "a.js")).toBe("[[1,2,3],[1,3,5],5]");
  });
});
