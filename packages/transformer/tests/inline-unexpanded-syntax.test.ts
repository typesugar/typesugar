/**
 * A function or method body is inlined, or specialized, by copying its source,
 * and the copy is never expanded. So a body with something the transformer
 * rewrites (a labeled block, a macro call, an extension or `@opaque` method)
 * is called instead. Copied, `requires: { n > 0; }` checked nothing and
 * `k.twice()` was "not a function".
 */
import { describe, it, expect } from "vitest";
import * as ts from "typescript";
import { transformCode } from "../src/pipeline.js";
import "@typesugar/macros";
import "@typesugar/contracts/macros";
import * as contractsRuntime from "@typesugar/contracts";
import * as optionRuntime from "@typesugar/fp/data/option";

const HEAD = `import "@typesugar/contracts/syntax";
import { implicit, comptime, forward } from "typesugar";
import { type Option } from "@typesugar/fp";
`;

/** The transformed code, what its `run()` returns (or the name of what it throws), and the warnings. */
function check(body: string) {
  const { code, diagnostics } = transformCode(HEAD + body, { fileName: "inline-unexpanded.ts" });
  expect(diagnostics.filter((d) => d.severity === "error")).toEqual([]);
  const js = ts.transpileModule(code, {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
  }).outputText;
  const modules: Record<string, unknown> = {
    "@typesugar/contracts": contractsRuntime,
    "@typesugar/fp/data/option": optionRuntime,
  };
  const req = (spec: string): unknown => modules[spec] ?? {};
  let result: unknown;
  try {
    result = new Function("require", "exports", `${js}\n;return run();`)(req, {});
  } catch (error) {
    result = (error as Error).constructor.name;
  }
  return { code, result, warnings: diagnostics.map((d) => d.message) };
}

const CODEC = `interface Codec<T> { enc(x: T): number }\n`;
const SIZE = `/** @typeclass */
interface Size<A> { size(a: A): number }
/** @impl Size<string> */
const sizeString: Size<string> = { size: (s: string): number => s.length };
/** @extension */
function twice(n: number): number { return n * 2; }
`;

describe("a method with syntax the transformer rewrites is not inlined", () => {
  it.each([
    [
      "a constant of a generic interface",
      `${CODEC}const codec: Codec<number> = { enc(n: number): number { requires: { n > 0; } return n / 2; } };
       function run() { return codec.enc(-5); }`,
      "PreconditionError",
    ],
    [
      "a Record",
      `const api: Record<string, (n: number) => number> = { half(n: number) { requires: { n > 0; } return n / 2; } };
       function run() { return api.half(-5); }`,
      "PreconditionError",
    ],
    [
      "a function a Record names",
      `function half(n: number): number { requires: { n > 0; } return n / 2; }
       const api: Record<string, (n: number) => number> = { half };
       function run() { return api.half(-5); }`,
      "PreconditionError",
    ],
    [
      "a Readonly interface",
      `interface Api { half(n: number): number }
       const api: Readonly<Api> = { half(n: number): number { requires: { n > 0; } return n / 2; } };
       function run() { return api.half(-5); }`,
      "PreconditionError",
    ],
    [
      "an ensures: block",
      `${CODEC}const codec: Codec<number> = { enc(n: number): number { ensures: { result > 0; } return n / 2; } };
       function run() { return codec.enc(-5); }`,
      "PostconditionError",
    ],
    [
      "a typeclass instance",
      `${SIZE}/** @impl Size<number> */
       const sizeNumber: Size<number> = { size(n: number): number { requires: { n > 0; } return n; } };
       function run() { return sizeNumber.size(-5); }`,
      "PreconditionError",
    ],
    [
      "a typeclass instance found by implicit()",
      `${SIZE}/** @impl Size<number> */
       const sizeNumber: Size<number> = { size(n: number): number { requires: { n > 0; } return n; } };
       function sizeOf<A>(a: A, S: Size<A> = implicit()): number { return S.size(a) + 1; }
       function run() { return sizeOf(-5); }`,
      "PreconditionError",
    ],
    [
      "an extension method",
      `${SIZE}const codec: Codec<number> = { enc(n: number): number { return n.twice() + 1; } };
       ${CODEC}function run() { return codec.enc(5); }`,
      11,
    ],
    [
      "a method of an @opaque type",
      `${CODEC}const codec: Codec<Option<number>> = { enc: (o: Option<number>): number => o.getOrElse(() => 7) };
       function run() { return codec.enc(null as unknown as Option<number>); }`,
      7,
    ],
  ])("%s", (_name, body, expected) => {
    expect(check(body).result).toBe(expected);
  });

  it("a method without any is still inlined", () => {
    const { code, result } = check(`${CODEC}
      const codec: Codec<number> = { enc(n: number): number { return n.toFixed(1).length; } };
      function run() { return codec.enc(5); }`);
    expect(code).toMatch(/return 5\.\.toFixed\(1\)\.length/);
    expect(result).toBe(3);
  });
});

describe("a function with syntax the transformer rewrites is not specialized", () => {
  it.each([
    [
      "requires: { min >= 0; }\n return S.size(a) - min;",
      "the block 'requires:'",
      "PreconditionError",
    ],
    ["return comptime(() => 1 + 2) + S.size(a);", "the macro 'comptime'", 6],
    ["return S.size(a).twice();", "'.twice'", 6],
    [
      "const o = min as unknown as Option<number>;\n return o.map((n) => n + 1).getOrElse(() => 0) + S.size(a);",
      "'.getOrElse'",
      3,
    ],
  ])("%s", (body, named, expected) => {
    const { code, result, warnings } = check(`${SIZE}
      function sizeOver<A>(a: A, min: number, S: Size<A> = implicit()): number { ${body} }
      function run() { return sizeOver("abc", -1); }`);
    expect(result).toBe(expected);
    expect(code).toContain('sizeOver("abc", -1, sizeString)');
    expect(warnings.join("\n")).toContain(
      `Auto-specialization of sizeOver skipped — it uses ${named}`
    );
  });

  it("a function without any still is, with another library's function named like a macro", () => {
    const { code, warnings } = check(`import { pipe } from "./my-pipe.js";
      ${SIZE}
      function sizeOver<A>(a: A, min: number, S: Size<A> = implicit()): number { return pipe(S.size(a), min); }
      function run() { return sizeOver("abc", -1); }`);
    expect(code).toMatch(/__typesugar___sizeOver_string_\d+__\("abc", -1\)/);
    expect(warnings).toEqual([]);
  });
});

describe("forward() advice with syntax the transformer rewrites is called, not copied", () => {
  it.each([
    ["(2).twice() + comptime(() => 1 + 2)", 7],
    ["op.length", 3],
  ])("%s", (seen, expected) => {
    const { result } = check(`${SIZE}
      interface Svc { get(id: number): number }
      const svc: Svc = { get: (id) => id };
      const seen: number[] = [];
      const t = forward<Svc>(svc, { around: (op, _args, body) => { seen.push(${seen}); return body(); } });
      function run() { return t.get(4) === 4 && seen[0]; }`);
    expect(result).toBe(expected);
  });
});
