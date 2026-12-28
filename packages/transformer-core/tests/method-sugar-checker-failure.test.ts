/** A lookup that throws while a method call is rewritten leaves a visible warning (CLAUDE.md). */

import { describe, it, expect, vi } from "vitest";
import * as ts from "typescript";

vi.mock("@typesugar/macros", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@typesugar/macros")>()),
  firstForMethod: () => {
    throw new Error("boom");
  },
}));

import { transformCode } from "../src/transform.js";

const SOURCE = `/** @typeclass */
interface Eq<A> { equals(a: A, b: A): boolean }
interface P { x: number }
/** @impl Eq<P> */
const eqP: Eq<P> = { equals: (a, b) => a.x === b.x };
export const same = (p: P) => p.equals(p);
`;

describe("a method call whose lookup throws", () => {
  it("is left as it is, with a warning", () => {
    const fileName = "/main.ts";
    const host = ts.createCompilerHost({}, true);
    const { getSourceFile, fileExists } = host;
    host.getSourceFile = (name, ...rest) =>
      name === fileName
        ? ts.createSourceFile(name, SOURCE, ts.ScriptTarget.ES2022, true)
        : getSourceFile(name, ...rest);
    host.fileExists = (name) => name === fileName || fileExists(name);
    const program = ts.createProgram([fileName], { strict: true, types: [] }, host);

    const { code, diagnostics } = transformCode(SOURCE, { program, fileName });

    expect(code).toContain("p.equals(p)");
    expect(diagnostics.map((d) => [d.severity, d.message])).toContainEqual([
      "warning",
      expect.stringContaining("could not resolve an instance for '.equals()' (Error: boom)"),
    ]);
  });
});
