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

async function compile(code: string, strict = false): Promise<CompileResponse> {
  let body: unknown;
  let status = 0;
  const res = {
    setHeader() {},
    status(s: number) {
      status = s;
      return { json: (j: unknown) => (body = j) };
    },
  };
  const req = {
    method: "POST",
    headers: {},
    socket: {},
    body: { code, fileName: "input.ts", strict },
  };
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

describe("playground api/compile: fp's Option by declaration, not by name", () => {
  it("leaves an unrelated Option alone, even one whose file path looks like fp's", async () => {
    // Same type name, a declaring file named `fp/src/data/option.d.cts`, but
    // not the declaration `@typesugar/fp` exports: its `.map` is a real method.
    const r =
      await compile(`import { wrap, type Option } from "./tests/fixtures/playground-option-clash/fp/src/data/option.cjs";
const o: Option<number> = wrap(1);
export const r = o.map((x) => x + 1).value;
`);
    expect(r.diagnostics.filter((d) => d.severity === "error")).toEqual([]);
    expect(r.code).toMatch(/o\.map\(/);
    expect(run(r.code)).toMatchObject({ r: 2 });
  });

  it("still rewrites fp's Option imported from the package entry alongside it", async () => {
    const r = await compile(`import { Some, type Option } from "@typesugar/fp";
import { wrap } from "./tests/fixtures/playground-option-clash/fp/src/data/option.cjs";
const a: Option<number> = Some(20);
export const b = a.map((x) => x + 1).getOrElse(() => 0);
export const r = wrap(1).map((x) => x + 1).value;
`);
    expect(r.diagnostics.filter((d) => d.severity === "error")).toEqual([]);
    expect(r.code).not.toMatch(/a\.map\(/);
    expect(run(r.code)).toMatchObject({ b: 21, r: 2 });
  });
});

describe("playground api/compile: fromNullable", () => {
  it("is called: it makes null of undefined", async () => {
    const r = await compile(`import { fromNullable } from "@typesugar/fp/data/option";
const missing = undefined as number | undefined;
export const o = fromNullable(missing);
export const n = fromNullable(3);
`);
    expect(run(r.code)).toMatchObject({ o: null, n: 3 });
  });
});

describe("playground api/compile: strict mode reports a member left on an erased value", () => {
  const missed = (r: CompileResponse) =>
    r.diagnostics.filter((d) => d.message.includes("TS9228")).map((d) => d.severity);

  it("in code with something expanded", async () => {
    const r = await compile(
      `import { Some, type Option } from "@typesugar/fp";
const o: Option<number> = Some(1);
export const { map } = o;
`,
      true
    );
    expect(missed(r)).toEqual(["error"]);
  });

  it("in code with nothing expanded", async () => {
    const r = await compile(
      `import type { Option } from "@typesugar/fp";
export const size = (o: Option<string>): unknown => {
  const { map } = o;
  return map;
};
`,
      true
    );
    expect(missed(r)).toEqual(["error"]);
  });

  it("and nothing for calls that were rewritten", async () => {
    const r = await compile(
      `import { Some, type Option } from "@typesugar/fp";
const o: Option<number> = Some(1);
export const n = o.map((x) => x + 1).getOrElse(() => 0);
`,
      true
    );
    expect(r.diagnostics).toEqual([]);
  });
});

describe("playground api/compile: the list of problems", () => {
  it("leaves out information, such as a skipped specialization (TS9602)", async () => {
    const r = await compile(`import { ordNumber, type Ord } from "@typesugar/std";
const max = <A>(a: A, b: A, O: Ord<A>): A => (O.compare(a, b) < 0 ? b : a);
export const m = max(1, 2, ordNumber);
`);
    expect(r.code).toContain("max(1, 2, ordNumber)");
    expect(r.diagnostics).toEqual([]);
  });
});
