/**
 * The bundler plugins' strict check covers the files of the project that only an import
 * reaches: `tsconfig.json` often lists the entry alone. `typesugar check --strict` always did.
 */

import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { fileURLToPath } from "node:url";
import * as ts from "typescript";
import { createPipeline } from "../src/pipeline.js";
import { VirtualCompilerHost } from "../src/virtual-host.js";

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

  it("can be deleted and come back", () => {
    const pipeline = open();
    const c = path.join(dir, "list.ts");
    expect(errorsOf(pipeline)).toEqual([]);
    fs.rmSync(c);
    pipeline.invalidate(c);
    expect(errorsOf(pipeline)).toEqual(["entry.ts:1 TS2307"]);
    write({ "list.ts": LIST });
    pipeline.invalidate(c);
    expect(errorsOf(pipeline)).toEqual([]);
  });

  it("can be created after it was imported, through `paths` too", () => {
    const tsconfig = JSON.parse(fs.readFileSync(path.join(dir, "tsconfig.json"), "utf8"));
    tsconfig.compilerOptions.paths = { "@app/*": ["./*"] };
    write({
      "tsconfig.json": JSON.stringify(tsconfig),
      "entry.ts": `export { list } from "@app/later.js";\n`,
    });
    const later = path.join(dir, "later.ts");
    fs.rmSync(later, { force: true });
    const pipeline = open();
    expect(errorsOf(pipeline)).toEqual(["entry.ts:1 TS2307"]);
    write({ "later.ts": LIST });
    pipeline.invalidate(later);
    expect(errorsOf(pipeline)).toEqual([]);
  });

  it("can be a declaration file or JSON, whose edits count", () => {
    write({
      "entry.ts": `import data from "./data.json" with { type: "json" };
import { k } from "./declared.js";
export const n: number = data.n;
export const m: number = k;
`,
      "data.json": `{ "n": 1 }`,
      "declared.d.ts": `export declare const k: number;\n`,
    });
    const pipeline = open();
    expect(errorsOf(pipeline)).toEqual([]);
    write({ "declared.d.ts": `export declare const k: string;\n` });
    pipeline.invalidate(path.join(dir, "declared.d.ts"));
    expect(errorsOf(pipeline)).toEqual(["entry.ts:4 TS2322"]);
    write({ "data.json": `{ "n": "one" }` });
    pipeline.invalidate(path.join(dir, "data.json"));
    expect(errorsOf(pipeline)).toEqual(["entry.ts:3 TS2322", "entry.ts:4 TS2322"]);
  });

  it("can be what a declaration file rests on", () => {
    write({
      "entry.ts": `export { k } from "./declared.js";\n`,
      "declared.d.ts": `import type { K } from "./types.js";\nexport declare const k: K;\n`,
      "types.ts": `export type Other = 1;\n`,
    });
    const pipeline = open();
    expect(errorsOf(pipeline)).toEqual(["declared.d.ts:1 TS2305"]);
    write({ "types.ts": `export type K = 1;\n` });
    pipeline.invalidate(path.join(dir, "types.ts"));
    expect(errorsOf(pipeline)).toEqual([]);
    write({ "types.ts": `export type Other = 1;\n` });
    pipeline.invalidate(path.join(dir, "types.ts"));
    expect(errorsOf(pipeline)).toEqual(["declared.d.ts:1 TS2305"]);
  });

  it("can be in a folder whose name only ends in node_modules", () => {
    fs.mkdirSync(path.join(dir, "old_node_modules"), { recursive: true });
    write({
      "entry.ts": `import { list } from "./old_node_modules/list.js";\nexport const n: number[] = list;\n`,
      "old_node_modules/list.ts": LIST,
    });
    const pipeline = open();
    expect(errorsOf(pipeline)).toEqual([]);
    write({ "old_node_modules/list.ts": `export const list = "none";\n` });
    pipeline.invalidate(path.join(dir, "old_node_modules/list.ts"));
    expect(errorsOf(pipeline)).toEqual(["entry.ts:2 TS2322"]);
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

describe("an update of an installed package, which nobody reports", () => {
  const manifest = (name: string, rest: object = {}) =>
    JSON.stringify({ name, version: "1.0.0", types: "index.d.ts", ...rest });
  const LIB = {
    "node_modules/lib/package.json": manifest("lib"),
    "node_modules/lib/index.d.ts": "export declare const value: number;\n",
  };
  const BY_DEP = {
    ...LIB,
    "node_modules/lib/index.d.ts": `export { value } from "dep";\n`,
    "node_modules/dep/package.json": manifest("dep"),
    "node_modules/dep/index.d.ts": "export declare const value: number;\n",
  };
  const asString = "export declare const value: string;\n";
  const UPDATES: Array<[string, Record<string, string>, Record<string, string>, number]> = [
    ["to its types", LIB, { "node_modules/lib/index.d.ts": asString }, 2322],
    ["of what it imports", BY_DEP, { "node_modules/dep/index.d.ts": asString }, 2322],
    // A CommonJS file can't import an ES module.
    [
      "to its package.json only",
      LIB,
      { "node_modules/lib/package.json": manifest("lib", { type: "module" }) },
      1479,
    ],
  ];
  const cases = UPDATES.flatMap(([name, ...update]) =>
    ([true, "incremental"] as const).flatMap((strict) =>
      [false, true].map((isEdited) => [name, strict, isEdited, ...update] as const)
    )
  );

  it.each(cases)(
    "%s (strict: %j, another file edited: %j)",
    (_, strict, isEdited, before, update, code) => {
      const project = fs.realpathSync(
        fs.mkdtempSync(path.join(os.tmpdir(), "typesugar-strict-pkg-"))
      );
      try {
        const write = (texts: Record<string, string>) => {
          for (const [name, text] of Object.entries(texts)) {
            const file = path.join(project, name);
            fs.mkdirSync(path.dirname(file), { recursive: true });
            fs.writeFileSync(file, text);
          }
        };
        const compilerOptions = { target: "ES2022", module: "Node16", strict: true, types: [] };
        write({
          "package.json": `{ "type": "commonjs" }`,
          "tsconfig.json": JSON.stringify({ compilerOptions }),
          "other.ts": "export const other = 1;\n",
          "user.ts": `import { value } from "lib";\nexport const count: number = value;\n`,
          ...before,
        });
        const pipeline = createPipeline(path.join(project, "tsconfig.json"), { strict });
        const codes = () => pipeline.strictTypecheck().map((d) => d.code);
        expect(codes()).toEqual([]);
        write(update);
        if (isEdited) pipeline.invalidate(path.join(project, "other.ts"));
        expect(codes()).toEqual([code]);
        write(before);
        expect(codes()).toEqual([]);
      } finally {
        fs.rmSync(project, { recursive: true, force: true });
      }
    }
  );
});

it('strict: "incremental" checks only the file that was edited, when nothing imports it', () => {
  const project = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "typesugar-strict-few-")));
  const log = vi.spyOn(console, "log").mockImplementation(() => {});
  try {
    const compilerOptions = { target: "ES2022", module: "NodeNext", strict: true, types: [] };
    fs.writeFileSync(path.join(project, "tsconfig.json"), JSON.stringify({ compilerOptions }));
    for (const name of ["a", "b", "c"]) {
      fs.writeFileSync(path.join(project, `${name}.ts`), `export const ${name} = 1;\n`);
    }
    const pipeline = createPipeline(path.join(project, "tsconfig.json"), {
      strict: "incremental",
      verbose: true,
    });
    const checked = () => {
      log.mockClear();
      pipeline.strictTypecheck();
      return log.mock.calls.flatMap(([line]) => /\d+ of \d+ files/.exec(String(line)) ?? []);
    };
    expect(checked()).toEqual(["3 of 3 files"]);
    fs.appendFileSync(path.join(project, "a.ts"), "export const more = 1;\n");
    pipeline.invalidate(path.join(project, "a.ts"));
    expect(checked()).toEqual(["1 of 3 files"]);
  } finally {
    log.mockRestore();
    fs.rmSync(project, { recursive: true, force: true });
  }
});

it("an import of a module that a file declares by name isn't looked for on disk", () => {
  const project = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "typesugar-ambient-")));
  const lookUp = vi.spyOn(VirtualCompilerHost.prototype, "resolveNow");
  try {
    const compilerOptions = { target: "ES2022", module: "NodeNext", strict: true, types: [] };
    const file = (name: string) => path.join(project, name);
    fs.writeFileSync(file("tsconfig.json"), JSON.stringify({ compilerOptions }));
    fs.writeFileSync(file("node.d.ts"), `declare module "fs" { export const x: number; }\n`);
    fs.writeFileSync(file("a.ts"), `import { x } from "fs";\nexport const a = x;\n`);
    fs.writeFileSync(file("b.ts"), `import { a } from "./a.js";\nexport const b = a;\n`);
    createPipeline(file("tsconfig.json"), {}).transformAll();
    expect(lookUp.mock.calls.filter(([, specifier]) => specifier === "fs")).toEqual([]);
    expect(lookUp).toHaveBeenCalled();
  } finally {
    lookUp.mockRestore();
    fs.rmSync(project, { recursive: true, force: true });
  }
});
