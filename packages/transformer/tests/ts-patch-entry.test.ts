/**
 * Deep review, transformer findings #1, #2, #18.
 *
 * #2: ts-patch (`{ "transform": "@typesugar/transformer", "type": "program" }`,
 * what `typesugar init` writes) calls the default export as
 * `factory(program, pluginConfig, extras)` with ITS OWN extras object as the
 * third argument. The factory used to treat that as a TransformerState and
 * crash (`state.hasLoadedMacroPackages is not a function`) on every patched
 * tsc run.
 *
 * #1: TypeScript discards diagnostics a `before` transformer reports via
 * `context.addDiagnostic` during `program.emit()`, so macro errors never
 * failed a build. They now travel through a side channel: ts-patch's
 * `extras.addDiagnostic`, `config.onDiagnostic`, or `TransformerState`.
 *
 * #18: createPipeline silently ignored tsconfig errors.
 */

import { describe, it, expect, beforeAll, afterAll } from "vitest";
import * as fs from "fs";
import * as os from "os";
import * as path from "path";
import * as ts from "typescript";
import { fileURLToPath } from "url";
import { transformCode } from "@typesugar/transformer-core";
import tsPatchEntry, { macroTransformerFactory, TransformerState } from "../src/index.js";
import { createPipeline } from "../src/pipeline.js";

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..", "..");

const options: ts.CompilerOptions = {
  target: ts.ScriptTarget.ES2022,
  module: ts.ModuleKind.ESNext,
  moduleResolution: ts.ModuleResolutionKind.Bundler,
  strict: true,
  skipLibCheck: true,
};

let dir: string;
let mainPath: string;

beforeAll(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "typesugar-tspatch-"));
  fs.symlinkSync(path.join(repoRoot, "node_modules"), path.join(dir, "node_modules"), "dir");
  mainPath = path.join(dir, "main.ts");
  fs.writeFileSync(
    mainPath,
    `import { comptime } from "typesugar";\nexport const x = comptime(() => { throw new Error("boom-tspatch"); });\n`
  );
});

afterAll(() => {
  fs.rmSync(dir, { recursive: true, force: true });
});

function messages(diags: readonly ts.Diagnostic[]): string {
  return diags.map((d) => ts.flattenDiagnosticMessageText(d.messageText, " ")).join("\n");
}

describe("ts-patch entry point (default export)", () => {
  it("accepts ts-patch's (program, pluginConfig, extras) signature without crashing", () => {
    const program = ts.createProgram([mainPath], options);
    const added: ts.Diagnostic[] = [];
    const extras = {
      ts,
      library: "typescript",
      diagnostics: added,
      addDiagnostic: (d: ts.Diagnostic) => added.push(d),
      removeDiagnostic: (i: number) => void added.splice(i, 1),
    };
    // ts-patch strips `transform`/`type` and passes the remaining options.
    const factory = tsPatchEntry(program, {}, extras);
    const emitResult = program.emit(undefined, () => {}, undefined, false, { before: [factory] });

    expect(emitResult.emitSkipped).toBe(false);
    // The macro error reaches ts-patch, which merges it into tsc's output.
    expect(messages(added)).toContain("boom-tspatch");
    expect(added.some((d) => d.category === ts.DiagnosticCategory.Error)).toBe(true);
  });

  it("leaves out information, on which tsc would fail: a skipped specialization (TS9602)", () => {
    const file = path.join(dir, "skipped.ts");
    fs.writeFileSync(
      file,
      `import { ordNumber, type Ord } from "@typesugar/std";
const max = <A>(a: A, b: A, O: Ord<A>): A => (O.compare(a, b) < 0 ? b : a);
export const m = max(1, 2, ordNumber);
`
    );
    const program = ts.createProgram([file], options);
    const added: ts.Diagnostic[] = [];
    const extras = { ts, addDiagnostic: (d: ts.Diagnostic) => added.push(d) };
    const factory = tsPatchEntry(program, {}, extras);
    program.emit(undefined, () => {}, undefined, false, { before: [factory] });
    expect(messages(added)).toBe("");

    // A host of one file gets it in the result.
    const result = ts.transform(program.getSourceFile(file)!, [macroTransformerFactory(program)]);
    expect(result.diagnostics?.map((d) => [d.code, d.category])).toEqual([
      [9602, ts.DiagnosticCategory.Suggestion],
    ]);
    result.dispose();
  });

  it.each([
    [
      "a function used without its instance",
      `import { implicit, type Show } from "typesugar";
function show(a: number, S: Show<number> = implicit()): string { return S.show(a); }
export const f: (a: number) => string = show;
`,
      ["[TS9018] `show` loses its instance `S`"],
    ],
    [
      "a refined type made from an any",
      `import type { Positive } from "@typesugar/type-system";
import { VERSION } from "~/version";
export const p: Positive = JSON.parse(VERSION);
`,
      ["This has type any, or holds one, and is used as the refined type Positive"],
    ],
    [
      "nothing wrong with a refined type",
      `import type { Positive } from "@typesugar/type-system";
import { VERSION } from "~/version";
export const twice = (p: Positive) => p * 2 + VERSION.length;
`,
      [],
    ],
  ])("finds %s in a file that another transformer changed", (_, code, errors) => {
    const file = path.join(dir, "changed.ts");
    fs.writeFileSync(file, code);
    fs.writeFileSync(path.join(dir, "version.ts"), `export const VERSION = "1";\n`);
    const paths = { "~/*": [path.join(dir, "*")] };
    const program = ts.createProgram([file], { ...options, paths });
    const added: ts.Diagnostic[] = [];
    const extras = { ts, addDiagnostic: (d: ts.Diagnostic) => added.push(d) };
    // It writes the paths of imports out, and adds a statement.
    const other: ts.TransformerFactory<ts.SourceFile> = (context) => (sf) => {
      const visit = (node: ts.Node): ts.Node =>
        ts.isStringLiteral(node) && node.text.startsWith("~/")
          ? ts.factory.createStringLiteral(node.text.replace("~", "."))
          : ts.visitEachChild(node, visit, context);
      const { factory } = ts;
      const statements = sf.statements.map((s) => visit(s) as ts.Statement);
      return factory.updateSourceFile(sf, [...statements, factory.createEmptyStatement()]);
    };
    const before = [other, tsPatchEntry(program, {}, extras)];
    program.emit(undefined, () => {}, undefined, false, { before });
    expect(added.map((d) => messages([d]))).toEqual(errors.map((e) => expect.stringContaining(e)));
  });

  it("rejects a program from a TypeScript that numbers types differently", () => {
    const program = ts.createProgram([mainPath], options);
    const old = { ...ts, version: "5.9.3", versionMajorMinor: "5.9" } as unknown as typeof ts;
    expect(() => tsPatchEntry(program, {}, { ts: old, addDiagnostic: () => {} })).toThrow(
      "ts-patch runs TypeScript 5.9.3, and typesugar needs TypeScript 6 there: " +
        "npm install --save-dev typescript@6"
    );
  });

  it("rejects such a program from a tool that gives nothing else, such as ts-loader", () => {
    const program = ts.createProgram([mainPath], options);
    // TypeScript 5.9's `TypeFlags.String`.
    const checker = { getStringType: () => ({ flags: 4 }) } as ts.TypeChecker;
    const old = { ...program, getTypeChecker: () => checker };
    const message =
      "(such as ts-loader) uses another TypeScript, and typesugar needs TypeScript 6 there: " +
      "npm install --save-dev typescript@6";
    expect(() => macroTransformerFactory(old)).toThrow(message);
    expect(() => transformCode("", { fileName: mainPath, program: old })).toThrow(message);
  });

  it("onDiagnostic side channel receives macro errors that program.emit() drops", () => {
    const program = ts.createProgram([mainPath], options);
    const seen: ts.Diagnostic[] = [];
    const factory = macroTransformerFactory(program, { onDiagnostic: (d) => seen.push(d) });
    const emitResult = program.emit(undefined, () => {}, undefined, false, { before: [factory] });

    // TypeScript itself drops them -- the reason the side channel exists.
    expect(messages(emitResult.diagnostics)).not.toContain("boom-tspatch");
    expect(messages(seen)).toContain("boom-tspatch");
  });

  it("TransformerState collects macro diagnostics across emits (watch mode)", () => {
    const program = ts.createProgram([mainPath], options);
    const state = new TransformerState();
    const factory = macroTransformerFactory(program, {}, state);
    program.emit(undefined, () => {}, undefined, false, { before: [factory] });

    const taken = state.takeDiagnostics();
    expect(messages(taken)).toContain("boom-tspatch");
    expect(state.takeDiagnostics()).toEqual([]);
  });
});

describe("createPipeline tsconfig errors (#18)", () => {
  it("throws on tsconfig errors instead of silently dropping them", () => {
    const cfgDir = fs.mkdtempSync(path.join(os.tmpdir(), "typesugar-cfgerr-"));
    try {
      fs.writeFileSync(path.join(cfgDir, "a.ts"), "export const a = 1;\n");
      const cfg = path.join(cfgDir, "tsconfig.json");
      fs.writeFileSync(
        cfg,
        JSON.stringify({ compilerOptions: { target: "not-a-target" }, include: ["*.ts"] })
      );
      expect(() => createPipeline(cfg)).toThrow(/target/);
    } finally {
      fs.rmSync(cfgDir, { recursive: true, force: true });
    }
  });
});
