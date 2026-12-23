/**
 * The bundler plugins' strict check covers the files of the project that only an import
 * reaches: `tsconfig.json` often lists the entry alone. `typesugar check --strict` always did.
 */

import { afterAll, beforeEach, describe, expect, it } from "vitest";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { fileURLToPath } from "node:url";
import * as ts from "typescript";
import { createPipeline } from "../src/pipeline.js";

const pkgRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "typesugar-strict-imported-")));
fs.symlinkSync(path.resolve(pkgRoot, "../../node_modules"), path.join(dir, "node_modules"));
afterAll(() => fs.rmSync(dir, { recursive: true, force: true }));

const HEADER = `import "typesugar/required";
import "@typesugar/std/syntax/do";
`;
const LIST = `${HEADER}export const list = let: { a << [1, 2] } yield: { a + 1 };\n`;

describe.each([true, "incremental"] as const)("strict: %j, a file that isn't listed", (strict) => {
  const write = (files: Record<string, string>) => {
    for (const [name, text] of Object.entries(files)) fs.writeFileSync(path.join(dir, name), text);
  };
  const errorsOf = (pipeline: ReturnType<typeof createPipeline>) =>
    pipeline.strictTypecheck().map((d) => {
      const { line } = d.file!.getLineAndCharacterOfPosition(d.start!);
      return `${path.basename(d.file!.fileName)}:${line + 1} TS${d.code}`;
    });
  const open = () => createPipeline(path.join(dir, "tsconfig.json"), { strict });

  beforeEach(() => {
    const compilerOptions: ts.server.protocol.CompilerOptions = {
      target: "ES2022" as ts.server.protocol.ScriptTarget,
      module: "NodeNext" as ts.server.protocol.ModuleKind,
      strict: true,
      types: [],
      allowJs: true,
      resolveJsonModule: true,
    };
    write({
      "package.json": `{ "type": "module", "private": true }`,
      "tsconfig.json": JSON.stringify({ compilerOptions, files: ["entry.ts"] }),
      "entry.ts": `export { list } from "./list.js";\n`,
      "list.ts": LIST,
    });
  });

  it("has its macros expanded", () => {
    expect(errorsOf(open())).toEqual([]);
  });

  it("has its errors reported, also after an edit", () => {
    const pipeline = open();
    expect(errorsOf(pipeline)).toEqual([]);
    write({ "list.ts": `${LIST}export const text: string = 1;\n` });
    pipeline.invalidate(path.join(dir, "list.ts"));
    expect(errorsOf(pipeline)).toEqual(["list.ts:4 TS2322"]);
    expect(errorsOf(pipeline)).toEqual(["list.ts:4 TS2322"]);
    write({ "list.ts": LIST });
    pipeline.invalidate(path.join(dir, "list.ts"));
    expect(errorsOf(pipeline)).toEqual([]);
  });

  it("is expanded when its import only parses after an expansion", () => {
    write({
      "entry.ts": `${HEADER}export const label = \`\${let: { a << [1] } yield: { a }}\`;
import { list } from "./list.js";
export const text: string = list;
`,
    });
    expect(errorsOf(open())).toEqual(["entry.ts:5 TS2322"]);
  });

  it("can be JavaScript or JSON", () => {
    write({
      "entry.ts": `import data from "./data.json" with { type: "json" };
import { twice } from "./twice.js";
export const n: number = data.n + twice(1);
`,
      "data.json": `{ "n": 1 }`,
      "twice.js": `export const twice = (/** @type {number} */ n) => n * 2;\n`,
    });
    expect(errorsOf(open())).toEqual([]);
  });
});
