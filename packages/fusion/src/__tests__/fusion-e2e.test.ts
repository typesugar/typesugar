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
import * as callbacks from "./fixtures/callbacks.js";
// @ts-ignore -- the transformer is not a dependency of this package; load its built pipeline directly
import { transformCode } from "../../../transformer/dist/pipeline.js";
import { CHAINS, LEFT, generatedChains, type Chain } from "./chains.js";
import { strictExpanded } from "./strict-expanded.js";

const FILE = path.resolve(__dirname, "../../__fusion_e2e_input.ts");
const HEADER = `import { fused, lazy, lazy as l, range, LazyPipeline } from "@typesugar/fusion";
import * as F from "@typesugar/fusion";
import { countAll, half } from "./src/__tests__/fixtures/callbacks.js";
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
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2022,
    },
  }).outputText;
  const module = { exports: {} as Record<string, any> };
  const require = (id: string) => (id === "@typesugar/fusion" ? fusionRuntime : callbacks);
  new Function("require", "module", "exports", js)(require, module, module.exports);
  return module.exports;
}

function outcome(f: (log: unknown[]) => unknown): {
  result: unknown;
  log: string;
} {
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

/** What the compiler warned about inside `fused()` of case `k`. */
function warningsIn(k: number): string[] {
  const from = SOURCE.indexOf(`export function f${k}(`);
  const to = SOURCE.indexOf(`export function p${k}(`);
  return warnings.filter((w) => w.start >= from && w.start < to).map((w) => w.message);
}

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
      expect(warningsIn(k)).toEqual([]);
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
      expect(warningsIn(k)).toEqual([expect.stringMatching(chain.reason)]);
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
    // fused through a namespace.
    "return F.fused([1, 2].map((x) => x + 1).reduce((a, b) => a + b, 0));",
    // Callbacks that take fewer arguments than the chain passes.
    "return fused([1, 2, 3].map((x) => x * 2).filter(() => true).some(() => false));",
    "const yes = () => true; return fused(lazy([1, 2, 3]).filter(yes).toArray());",
    // A callback that declares `this`.
    "interface Foo { k: number } return fused(lazy([1, 2, 3]).map(function (this: Foo, x: number) { return x; }).toArray());",
    // Callbacks typed only by the chain: a type guard, a tuple, a generic function, a local class.
    `const m: (string | number)[] = [1, "a"]; return fused(m.filter((x) => typeof x === "number").map((x) => x.toFixed(1)).reduce((a, b) => a + b, ""));`,
    `return fused(lazy<[string, number]>([["a", 1]]).map(([k, v]) => k + v).toArray());`,
    "const same = <T,>(x: T): T => x; return fused([1, 2].map(same).reduce((a, b) => a + b, 0));",
    "return fused([1].map((x) => { class Box { constructor(readonly v: number) {} } return new Box(x); }).filter((b) => b.v > 1).some((b) => b.v > 2));",
    // A type declared in a callback that has the name of one outside it.
    "class Box { constructor(readonly q: string) {} } return [new Box(''), fused([1].map((x) => { class Box { constructor(readonly v: number) {} } return new Box(x); }).reduce((a, b) => a + b.v, 0))];",
    // A key declared in a callback.
    "return fused([1].map((x) => { const key = Symbol(); return { [key]: x, v: x }; }).reduce((a, b) => a + b.v, 0));",
    // An accumulator wider than its initial value, with a callback whose type can't be written.
    "return fused([1].map((x) => { class Box { constructor(readonly v: number) {} } return new Box(x); }).reduce<number | undefined>((a, b) => (a === undefined ? b.v : a + b.v), undefined));",
    // Results as wide as the chain's: literal types, any, unknown.
    `const xs: ("a" | "b")[] = ["a"]; const r: ("a" | "b")[] = fused(lazy(xs).toArray()); return r;`,
    `const xs: ("a" | "b")[] = ["a"]; const r: "a" | "b" | null = fused(lazy(xs).map((x) => x).last()); return r;`,
    "return fused([1].reduce<any>((o, x) => { o[x] = x; return o; }, {})).foo;",
    "const xs: any[] = []; return fused(xs.reduce((a, b) => a + b, 0)).foo;",
    "return fused([1].reduce<unknown>((_a, b) => b, 0));",
    // Sources typed only by the chain.
    "return fused([].map((x) => x).some(() => true));",
    "return fused(lazy<number>([]).toArray());",
    "return fused(lazy<number>(new Set()).map((x) => x + 1).toArray());",
    "return fused(lazy<(n: number) => number>(new Set([(n) => n + 1])).map((f) => f(1)).toArray());",
    "const c = [1].length > 0; return fused(lazy<(n: number) => number>(c ? [(n) => n + 1] : []).map((f) => f(1)).toArray());",
    // The index and the array, and a callback typed with fewer parameters than it is passed.
    "return fused([1, 2].map((x, i, all) => x + i + all.length).reduce((a, b, i) => a + b * i, 0));",
    "const f: (s: string) => number = parseInt; return fused(['1'].map(f).reduce((a, b) => a + b, 0));",
  ];
  const { code, source, expanded } = strictExpanded(
    path.resolve(__dirname, "../../__fusion_strict_input.ts"),
    `import { fused, lazy } from "@typesugar/fusion";\nimport * as F from "@typesugar/fusion";\n` +
      bodies.map((b, k) => `export function s${k}() { ${b} }`).join("\n")
  );
  expect(source).toEqual([]);
  expect(expanded).toEqual([]);
  expect(code).not.toMatch(/\bfused\(/);
}, 120_000);
