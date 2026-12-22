/**
 * `fused(chain)` against the chain itself: both are compiled by the real
 * transformer and executed, and must give the same result and do the same
 * things in the same order. All cases share one transform, which costs about
 * as much as one case does.
 */
import { beforeAll, describe, expect, it } from "vitest";
import * as path from "path";
import * as ts from "typescript";
import "../macros.js";
import * as fusionRuntime from "../index.js";
// @ts-ignore -- the transformer is not a dependency of this package; load its built pipeline directly
import { transformCode } from "../../../transformer/dist/pipeline.js";
import { CHAINS, LEFT, generatedChains, type Chain } from "./chains.js";
import { strictExpanded } from "./strict-expanded.js";

const FILE = path.resolve(__dirname, "../../__fusion_e2e_input.ts");
const HEADER = `import { fused, lazy, lazy as l, range, LazyPipeline } from "@typesugar/fusion";
import * as F from "@typesugar/fusion";
`;
const GENERATED = generatedChains(120, 42);
const ALL: readonly Chain[] = [...CHAINS, ...LEFT, ...GENERATED];

/** `f<k>` runs case k inside `fused()`, `p<k>` as written. */
const SOURCE =
  HEADER +
  ALL.map(
    ({ pre = "", expr }, k) => `
export function f${k}(log: any[]) { ${pre} return fused(${expr}); }
export function p${k}(log: any[]) { ${pre} return ${expr}; }`
  ).join("") +
  `
const load = async () => [1, 2, 3];
export async function awaits() { return fused((await load()).map((x) => x * 2).reduce((a, b) => a + b, 0)); }
export function* yields(): Generator<number, number, number> { return fused([1, 2, 3].reduce((a, b) => a + b, yield 0)); }
`;

function execute(code: string): Record<string, any> {
  const js = ts.transpileModule(code, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText;
  const module = { exports: {} as Record<string, any> };
  new Function("require", "module", "exports", js)(() => fusionRuntime, module, module.exports);
  return module.exports;
}

function outcome(f: (log: unknown[]) => unknown): { result: unknown; log: string } {
  const log: unknown[] = [];
  let result: unknown;
  try {
    result = f(log);
  } catch (e) {
    result = `throws ${String(e)}`;
  }
  return { result, log: log.join(" ") };
}

let code: string;
let warnings: { message: string; start: number }[];
let compiled: Record<string, any>;
/** The compiled text of each exported function. */
const emitted = new Map<string, string>();

beforeAll(() => {
  const out = transformCode(SOURCE, { fileName: FILE });
  code = out.code;
  warnings = (out.diagnostics ?? []).filter((d: any) => d.severity === "warning");
  compiled = execute(code);
  const file = ts.createSourceFile("out.ts", code, ts.ScriptTarget.Latest);
  for (const s of file.statements) {
    if (ts.isFunctionDeclaration(s)) emitted.set(s.name!.text, s.getText(file));
  }
}, 120_000);

const isLoop = (name: string) => /for \(const \w*fusion_/.test(emitted.get(name)!);

function sameAsWritten(chain: Chain, k: number): void {
  const plain = outcome(compiled[`p${k}`]);
  expect(outcome(compiled[`f${k}`]), chain.expr).toEqual(plain);
  if (chain.log !== undefined) expect(plain.log).toBe(chain.log);
  expect(emitted.get(`f${k}`)).not.toMatch(/\bfused\(/);
}

describe("fused(chain) behaves as the chain", () => {
  CHAINS.forEach((chain, k) =>
    it(chain.name, () => {
      sameAsWritten(chain, k);
      expect(isLoop(`f${k}`)).toBe(true);
    })
  );

  it("generated chains", () => {
    const base = CHAINS.length + LEFT.length;
    GENERATED.forEach((chain, j) => {
      sameAsWritten(chain, base + j);
      expect(isLoop(`f${base + j}`), chain.expr).toBe(true);
    });
  });
});

describe("fused(chain) is left as written", () => {
  LEFT.forEach((chain, j) =>
    it(chain.name, () => {
      const k = CHAINS.length + j;
      sameAsWritten(chain, k);
      expect(isLoop(`f${k}`)).toBe(false);
    })
  );

  it("an await or yield the loop's function would capture, with a warning", async () => {
    expect(warnings.filter((w) => /'(await|yield)'/.test(w.message))).toHaveLength(2);
    await expect(compiled.awaits()).resolves.toBe(12);
    const it = compiled.yields();
    it.next();
    expect(it.next(100).value).toBe(106);
  });
});

it("compiling the same file twice gives the same text", () => {
  const source = `${HEADER}export const r = fused([1, 2, 3].map((x) => x * 2).filter((x) => x > 2).reduce((a, b) => a + b, 0));\n`;
  const compile = () => transformCode(source, { fileName: FILE }).code;
  expect(compile()).toBe(compile());
}, 120_000);

it("the loops type-check where the chains do", () => {
  const bodies = [
    // An initial value whose own type is narrower than the accumulator's.
    "return fused([1, 2, 3].filter((x) => x > 1).reduce((acc: number[], x) => [...acc, x], []));",
    "return fused([1, 2, 3].map((x) => x).reduce<number | undefined>((_acc, x) => x, undefined));",
    // take without and with a filter: labels only where they are used.
    "return fused(lazy([1, 2, 3]).map((x) => x * 2).take(2).toArray());",
    "return fused(lazy([1, 2, 3]).filter((x) => x > 1).take(1).toArray());",
    // Callbacks that take fewer arguments than the chain passes.
    "return fused([1, 2, 3].map((x) => x * 2).filter(() => true).some(() => false));",
    "const yes = () => true; return fused(lazy([1, 2, 3]).filter(yes).toArray());",
    // A callback that declares `this`.
    "interface Foo { k: number } return fused(lazy([1, 2, 3]).map(function (this: Foo, x: number) { return x; }).toArray());",
  ];
  const { code, source, expanded } = strictExpanded(
    path.resolve(__dirname, "../../__fusion_strict_input.ts"),
    `import { fused, lazy } from "@typesugar/fusion";\n` +
      bodies.map((b, k) => `export function s${k}() { ${b} }`).join("\n")
  );
  expect(source).toEqual([]);
  expect(expanded).toEqual([]);
  expect(code).not.toMatch(/\bfused\(/);
}, 120_000);
