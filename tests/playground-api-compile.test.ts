/**
 * The playground's real compile endpoint (`api/compile.ts`), not a mirror of
 * it: its own type-rewrite provider for `@typesugar/fp`'s Option, its macro
 * imports and its virtual-file setup. The compiled output is EXECUTED: an
 * un-rewritten `.map()` on the plain number `Some(1)` erases to throws.
 */

import { describe, it, expect } from "vitest";
import * as ts from "typescript";
import * as path from "path";
import { createRequire } from "module";
import handler from "../api/compile.js";

interface CompileResponse {
  code: string;
  diagnostics: Array<{ message: string; severity: string }>;
}

async function compile(code: string): Promise<CompileResponse> {
  let body: unknown;
  let status = 0;
  const res = {
    setHeader() {},
    status(s: number) {
      status = s;
      return { json: (j: unknown) => (body = j) };
    },
  };
  const req = { method: "POST", headers: {}, socket: {}, body: { code, fileName: "input.ts" } };
  await handler(req as never, res as never);
  expect(status, JSON.stringify(body)).toBe(200);
  return body as CompileResponse;
}

/** Transpile to CommonJS and run, resolving packages from the repo root. */
function run(code: string): Record<string, unknown> {
  const js = ts.transpileModule(code, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText;
  const exports: Record<string, unknown> = {};
  const req = createRequire(path.resolve(__dirname, "..", "package.json"));
  new Function("exports", "require", js)(exports, req);
  return exports;
}

describe("playground api/compile: @typesugar/fp Option", () => {
  it("rewrites Option method sugar with the playground's provider, and the output runs", async () => {
    const r = await compile(`import { Some, None, type Option } from "@typesugar/fp";
const a: Option<number> = Some(1);
const n: Option<number> = None;
export const b = a.map((x) => x + 1).getOrElse(() => 0);
export const c = n.map((x) => x + 1).getOrElse(() => -1);
`);
    const errors = r.diagnostics.filter((d) => d.severity === "error");
    expect(errors).toEqual([]);
    expect(r.code).not.toMatch(/a\.map\(/);
    expect(r.code).not.toMatch(/Some\(1\)/);
    expect(run(r.code)).toMatchObject({ b: 2, c: -1 });
  });
});
