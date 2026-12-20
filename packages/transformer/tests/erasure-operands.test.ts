/**
 * An erasure's assertion, `((e satisfies U) as unknown as T)`, around every
 * shape of `e` (PEP-060 item 3 W2). `ts.factory` doesn't parenthesize the
 * operand of `as`, and the bundler plugin, the expanded check and `.d.ts`
 * emit all parse the PRINTED text, so each case is parsed, transpiled and run
 * from the text, not from the tree.
 */

import { describe, it, expect, beforeAll, afterAll } from "vitest";
import * as fs from "fs";
import * as os from "os";
import * as path from "path";
import * as ts from "typescript";
import { transformCode } from "../src/pipeline.js";

const repoRoot = path.resolve(__dirname, "..", "..", "..");
let dir: string;

beforeAll(() => {
  dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "typesugar-operands-")));
  fs.symlinkSync(path.join(repoRoot, "node_modules"), path.join(dir, "node_modules"), "dir");
  fs.writeFileSync(
    path.join(dir, "box.ts"),
    `import "typesugar";
/** @opaque A */
export interface Box<A> { value: A }
export function Box<A>(a: A): Box<A> { return a as unknown as Box<A>; }

interface Hidden { k: number }
/** @opaque Hidden */
export interface Pick2 { readonly value: { k: number } }
export function Pick2(h: { k: number }): Pick2 { return h as unknown as Pick2; }

/** @opaque { run: <A>(a: A) => A } */
export interface Poly<A> { readonly value: { run: <B>(a: B) => B }; readonly tag?: A }
export function Poly<A>(p: { run: <B>(a: B) => B }): Poly<A> { return p as unknown as Poly<A>; }
`
  );
  fs.writeFileSync(
    path.join(dir, "gm.ts"),
    `import { Box } from "./box.js";\nexport let gm: Box<number> = Box(1);\n`
  );
});
afterAll(() => fs.rmSync(dir, { recursive: true, force: true }));

function expand(body: string): { code: string; strict: string[] } {
  const r = transformCode(`import { Box, Pick2, Poly } from "./box.js";\n${body}\n`, {
    fileName: path.join(dir, "use.ts"),
    strictOutput: true,
    transformerConfig: { cacheDir: false },
  });
  return {
    code: r.code,
    strict: r.diagnostics
      .filter((d) => d.message.startsWith("[strictOutput]"))
      .map((d) => d.message),
  };
}

/** Parse, transpile and run the expanded text; its `r` export. */
function run(code: string): unknown {
  const out = ts.transpileModule(code, {
    reportDiagnostics: true,
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  });
  expect(out.diagnostics, code).toEqual([]);
  const exports: { r?: unknown } = {};
  new Function("exports", "require", out.outputText)(exports, () => {
    throw new Error(`a constructor was not erased:\n${out.outputText}`);
  });
  return exports.r;
}

describe("an erasure's operand, from the printed text", () => {
  const cases: Array<[name: string, body: string, value: unknown]> = [
    ["a trailing // comment", `export const r = Box(\n  42 // the answer\n);`, 42],
    ["a trailing // comment inside `a + b`", `export const r = Box(\n  40 + 2 // sum\n);`, 42],
    ["a trailing /* */ comment", `export const r = Box(42 /* the\nanswer */);`, 42],
    [
      "a leading comment after return",
      `const f = () => {\n  return Box(\n    // why\n    42\n  );\n};\nexport const r = f();`,
      42,
    ],
    [
      "a block-bodied arrow",
      `const b = Box((n: number) => { return n; });\nconst f = b.value;\nexport const r = f(42);`,
      42,
    ],
    [
      "an arrow typed by context",
      `const b: Box<(n: number) => number> = Box((x) => x * 2);\nconst f = b.value;\nexport const r = f(21);`,
      42,
    ],
    [
      "a conditional",
      `const c = [1].length > 0;\nexport const r = Box<string | number>(c ? "x" : 2);`,
      "x",
    ],
    ["??", `const m = [1, 2].at(5);\nexport const r = Box(m ?? 42);`, 42],
    ["a comparison", `const one = [1].length;\nexport const r = Box(one < 2);`, true],
    ["an assignment", `let x = 0;\nBox((x = 42));\nexport const r = Box(x);`, 42],
    ["- of a negative", `export const r = -Box(-1).value;`, 1],
    ["+ of a +", `export const r = +Box(+1).value;`, 1],
    [
      "- of a negative product",
      `const two = 2 as number;\nexport const r = -Box(-two * 3).value;`,
      6,
    ],
    ["- of a decrement", `let x = 2;\nexport const r = -Box(--x).value;`, -1],
    [
      "yield",
      `function* g(): Generator<number, Box<string>, string> {\n  return Box(yield 1);\n}\nconst it = g();\nit.next();\nexport const r = it.next("done").value;`,
      "done",
    ],
    [
      "await in an async arrow",
      `export const r = typeof (async () => Box(await Promise.resolve(1)));`,
      "function",
    ],
    ["an object literal", `export const r = Box({ a: 1 }).value.a;`, 1],
    [
      "a type the site can't write (no satisfies)",
      `const c = [1].length > 0;\nconst p = Pick2(c ? { k: 1 } : { k: 2 });\nexport const r = p.value.k;`,
      1,
    ],
    [
      "a representation that rebinds the type parameter",
      `export const r = Poly<string>({ run: (a) => a }).value.run(42);`,
      42,
    ],
    [
      "a write through a let",
      `let b = Box({ a: 1 });\nb.value = { a: 2 };\nexport const r = b.value.a;`,
      2,
    ],
  ];
  for (const [name, body, value] of cases) {
    it(name, () => {
      const { code, strict } = expand(body);
      expect(run(code)).toEqual(value);
      expect(strict, code).toEqual([]);
    });
  }

  it("checks against the constructor's parameter where the representation can't be written", () => {
    const { code } = expand(
      `declare const c: boolean;\nexport const p = Pick2(c ? { k: 1 } : { k: 2 });`
    );
    expect(code).toContain(
      "((c ? { k: 1 } : { k: 2 }) satisfies Parameters<typeof Pick2>[0]) as unknown as Pick2"
    );
  });

  it("a write through a const is reported (TS2588), not hidden by the assertion", () => {
    const { code, strict } = expand(`const b = Box({ a: 1 });\nb.value = { a: 2 };`);
    expect(strict.join("\n"), code).toMatch(/Cannot assign to 'b' because it is a constant/);
  });

  it.each([
    ["a getter", `const o = { get m() { return Box(1); } };\no.m.value = 5;`, /read-only/],
    ["as const", `const o = { m: Box(1) } as const;\no.m.value = 5;`, /read-only/],
    [
      "a readonly array",
      `const a: readonly Box<number>[] = [Box(1)];\na[0].value = 5;`,
      /only permits reading/,
    ],
    ["a module's export", `import * as ns from "./gm.js";\nns.gm.value = 5;`, /read-only/],
  ])("a write through %s is reported", (_name, body, message) => {
    const { code, strict } = expand(body);
    expect(strict.join("\n"), code).toMatch(message);
  });

  it.each([
    ["a cast", `let b = Box(1);\n(b as Box<number>).value = 5;`],
    ["an array element", `const a = [Box(1)];\na[0].value = 5;`],
    ["a property", `const o = { m: Box(1) };\no.m.value = 5;`],
    [
      "a setter",
      `const o = { get m() { return Box(1); }, set m(b: Box<number>) {} };\no.m.value = 5;`,
    ],
    ["++ and a pattern", `let b = Box(1);\nb.value++;\n[b.value] = [2];`],
  ])("a write through %s is not an error", (_name, body) => {
    const { code, strict } = expand(body);
    expect(strict, code).toEqual([]);
  });

  it("an accessor argument is still inlined as the name it erases to", () => {
    const { code } = expand(`
/** @typeclass */
interface Dbl<A> { twice(a: A): A }
/** @impl Dbl<number> */
const dblNumber: Dbl<number> = { twice: (a) => a + a };
const m = Box(3);
export const r = dblNumber.twice(m.value);`);
    expect(code).not.toMatch(/twice\(m|=> a \+ a\)\(/);
    const js = ts.transpile(code, { target: ts.ScriptTarget.ES2022 });
    expect(js).toMatch(/r = m \+ m;/);
  });
});
