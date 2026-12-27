/** What an instance scan can't read while TypeScript's errors are filtered, which is before the expansion. */
import { afterAll, describe, expect, it, onTestFinished, vi } from "vitest";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import * as ts from "typescript";
import { createOperatorOverloadRule } from "@typesugar/macros";
import { transformCode } from "../src/transform.js";

const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "filter-scan-")));
afterAll(() => fs.rmSync(dir, { recursive: true, force: true }));

const FILES = {
  "vec.ts": `
import type { VecOps } from "./main.js";
export interface Vec { x: number }
/** @impl */
export const opsVec: VecOps<Vec> = { add: (a, b) => ({ x: a.x + b.x }) };
`,
  // A typeclass's operators are active in the file that declares it.
  "main.ts": `
import { opsVec, type Vec } from "./vec.js";
/** @typeclass */
export interface VecOps<A> {
  /** @op + */
  add(a: A, b: A): A;
}
export const sum = (a: Vec, b: Vec) => a + b;
export const ops: VecOps<Vec> = opsVec;
`,
};

describe("an instance that the checker fails on, asked for by the filter of TypeScript's errors", () => {
  it("isn't a fault of the filter, and is named by the expansion", () => {
    for (const [name, text] of Object.entries(FILES)) fs.writeFileSync(path.join(dir, name), text);
    const fileName = path.join(dir, "main.ts");
    const program = ts.createProgram([fileName], {
      target: ts.ScriptTarget.ES2022,
      module: ts.ModuleKind.ESNext,
      moduleResolution: ts.ModuleResolutionKind.Bundler,
      strict: true,
      noEmit: true,
      skipLibCheck: true,
      types: [],
    });
    const sourceFile = program.getSourceFile(fileName)!;
    const [error] = program.getSemanticDiagnostics(sourceFile).filter((d) => d.code === 2365);
    const checker = program.getTypeChecker();
    const getTypeFromTypeNode = checker.getTypeFromTypeNode.bind(checker);
    checker.getTypeFromTypeNode = (node) => {
      if (node.getSourceFile().fileName.endsWith("vec.ts")) throw new Error("no type");
      return getTypeFromTypeNode(node);
    };

    const said = vi.spyOn(console, "warn").mockImplementation(() => {});
    onTestFinished(() => said.mockRestore());
    createOperatorOverloadRule().shouldSuppress(error, checker, sourceFile, { program });
    expect(said).not.toHaveBeenCalled();
    const { diagnostics } = transformCode(sourceFile.text, { program, fileName });
    expect(diagnostics.map((d) => d.message).join("\n")).toContain("the instance 'opsVec'");
  });
});
