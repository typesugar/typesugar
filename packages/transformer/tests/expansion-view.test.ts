/**
 * What `typesugar expand` prints: the statements the macros changed or added,
 * not the whole file (`--full`), and with `--diff` what each was before. The
 * printer re-indents and re-wraps every line, which must not count as a change.
 */
import { afterAll, describe, expect, it } from "vitest";
import * as fs from "node:fs";
import * as path from "node:path";
import { spawnSync } from "node:child_process";
import { formatChangedStatements, formatExpansions } from "../src/expansion-view.js";

const show = (original: string, code: string, fileName = "a.ts"): string =>
  formatChangedStatements({ original, code }, fileName);

const REST = "// The rest is as written. For the whole file: --full";
const NOTHING = "// The macros changed nothing in this file.";

const SOURCE = `import "typesugar/required";
import { comptime, type Eq } from "typesugar";

/** A point. @derive(Eq) */
export interface Point {
  x: number;
}

// Not touched by a macro, but the printer lays it out differently.
export const sum = (
  a: number,
  b: number,
): number =>
  a + b

export const size =
  comptime(6 * 7);
`;

const EXPANDED = `import type { Eq } from "typesugar";
/** A point. @derive(Eq) */
export interface Point {
    x: number;
}
export namespace Point {
    export const Eq = 1;
}
// Not touched by a macro, but the printer lays it out differently.
export const sum = (a: number, b: number): number => a + b;
export const size = 42;
`;

describe("formatChangedStatements", () => {
  it("prints what changed, each piece with its source lines", () => {
    expect(show(SOURCE, EXPANDED)).toBe(`// added after line 7
export namespace Point {
    export const Eq = 1;
}

// lines 16-17
export const size = 42;

${REST}`);
  });

  it("layout, comments, quotes, semicolons and trailing commas are no change", () => {
    expect(
      show(
        `type T = { a: string, b: 1 }\nconst o = {\n  a: 'x', // why\n  b: [1, 2,],\n}\nfoo(\n  o,\n)\n`,
        `type T = {\n    a: string;\n    b: 1;\n};\nconst o = {\n    a: "x",\n    b: [1, 2]\n};\nfoo(o);\n`
      )
    ).toBe(NOTHING);
  });

  it.each([
    ["a leading |", `type T =\n  | "a"\n  | "b";`, `type T = "a" | "b";`],
    ["a parameter without parentheses", `const f = async x => x;`, `const f = async (x) => x;`],
    ["a number's separators", `const n = 1_000;`, `const n = 1000;`],
    ["a type parameter's comma", `const f = <T,>(a: T) => a;`, `const f = <T>(a: T) => a;`],
  ])("%s, which the printer drops or adds, is no change", (_name, source, printed) => {
    expect(show(source, printed)).toBe(NOTHING);
    expect(formatExpansions({ original: source, code: printed })).toBe("No changes.");
  });

  it("doesn't say that all is well when there were errors", () => {
    const same = { original: "f();", code: "f();\n" };
    expect(formatChangedStatements(same, "a.ts", true)).toBe(
      "// Nothing changed: see the errors above."
    );
  });

  it("a changed keyword or operator is a change", () => {
    expect(show("let a = -1;", "const a = -1;")).toContain("const a = -1;");
    expect(show("let a = -b;", "let a = +b;")).toContain("let a = +b;");
  });

  it("an import is shown only when it brings a new name in", () => {
    const source = `import { match, type Eq } from "@typesugar/std";\nexport const a = 1;\n`;
    expect(show(source, `import type { Eq } from "@typesugar/std";\nexport const a = 1;\n`)).toBe(
      NOTHING
    );
    expect(show(source, `export const a = 1;\nexport {};\n`)).toBe(NOTHING);
    expect(
      show(source, `import { eqDate } from "@typesugar/std";\nexport const a = 1;\n`)
    ).toContain(`import { eqDate } from "@typesugar/std";`);
  });

  it("says which statements a macro removed", () => {
    expect(show("const a = 1;\nconst debug = 2;\n", "const a = 1;\n")).toBe(
      `// line 2: removed\n\n${REST}`
    );
  });

  it("reads a .tsx file", () => {
    expect(
      show(
        `const a = <p>hi {name}</p>;\nconst b = f();\n`,
        `const a = <p>hi {name}</p>;\nconst b = 1;\n`,
        "a.tsx"
      )
    ).toBe(`// line 2\nconst b = 1;\n\n${REST}`);
  });
});

describe("formatExpansions", () => {
  it("shows both sides of the changed statements only", () => {
    expect(formatExpansions({ original: SOURCE, code: EXPANDED })).toBe(`@@ lines 1-2 @@
- import "typesugar/required";
- import { comptime, type Eq } from "typesugar";
+ import type { Eq } from "typesugar";
@@ after line 7 @@
+ export namespace Point {
+     export const Eq = 1;
+ }
@@ lines 16-17 @@
- export const size = comptime(6 * 7);
+ export const size = 42;`);
  });

  it("keeps the given number of unchanged lines around a change in a long statement", () => {
    const fn = (n: string) =>
      `function f() {\n${["a()", "b()", "c()", n, "d()", "e()"].map((l) => `    ${l};\n`).join("")}}\n`;
    expect(formatExpansions({ original: fn("comptime(1)"), code: fn("1") }, 1))
      .toBe(`@@ lines 1-8 @@
···
      c();
-     comptime(1);
+     1;
      d();
···`);
  });
});

const cliPath = path.resolve(__dirname, "../dist/cli.js");

describe.skipIf(!fs.existsSync(cliPath))("typesugar expand", () => {
  const dir = fs.mkdtempSync(path.join(__dirname, "../.tmp-expansion-view-"));
  afterAll(() => fs.rmSync(dir, { recursive: true, force: true }));
  fs.mkdirSync(path.join(dir, "src"));
  const file = (name: string, text: string) => fs.writeFileSync(path.join(dir, name), text);
  file("tsconfig.json", JSON.stringify({ compilerOptions: { strict: true }, include: ["src"] }));
  file(
    "src/a.ts",
    `import { comptime } from "typesugar";\nexport const kept = 1;\nexport const n = comptime(6 * 7);\n`
  );
  file(
    "src/bad.ts",
    `import type { Eq } from "typesugar";\n\n/** @derive(Eq) */\nexport interface P { m: WeakMap<object, string> }\n`
  );
  const expand = (...args: string[]) => {
    const r = spawnSync(process.execPath, [cliPath, "expand", ...args], {
      cwd: dir,
      encoding: "utf-8",
      timeout: 60_000,
    });
    return { stdout: r.stdout, stderr: r.stderr };
  };

  it("prints what changed; --full prints the file", () => {
    expect(expand("src/a.ts").stdout).toBe(`// line 3\nexport const n = 42;\n\n${REST}\n`);
    const full = expand("src/a.ts", "--full").stdout;
    expect(full).toContain("export const kept = 1;");
    expect(full).toContain("export const n = 42;");
  });

  it("gives an error's line and column", () => {
    const { stdout, stderr } = expand("src/bad.ts");
    expect(stderr).toMatch(/bad\.ts\(4,18\): error: .*TS9106/);
    expect(stdout).toBe("// Nothing changed: see the errors above.\n");
  });
});
