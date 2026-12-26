/**
 * The parts of a derived type that have code of their own (PEP-073): containers inside a type that
 * is taken apart, the elements after a rest element, and a function in a container.
 */
import { describe, expect, it } from "vitest";
import * as std from "@typesugar/std";
import { run, transformAll, typecheck } from "./external-types-harness.js";

/** What `main.ts` exports as `same`, once it is transformed without a message. */
function same(source: string): unknown {
  const t = transformAll({ "main.ts": source });
  expect(t.diagnostics["main.ts"]).toEqual([]);
  expect(typecheck(t.code)).toEqual([]);
  return run(t.code, "main.ts", { "@typesugar/std": std }).same;
}

describe("the parts of a derived type", () => {
  // The variable of `Eq<Set<string>>` is only used by the function for `Set<string> | null`.
  it("can need a container inside a type that is taken apart", () => {
    const source = `import type { Eq } from "typesugar";
/** @derive(Eq) */
export interface P { a: Set<Set<string> | null> }
const p = (s: string): P => ({ a: new Set([new Set([s]), null]) });
export const same = [P.Eq.equals(p("a"), p("a")), P.Eq.equals(p("a"), p("b"))];
`;
    expect(same(source)).toEqual([true, false]);
  });

  it("are counted from the end after a rest element", () => {
    const source = `import type { Eq } from "typesugar";
/** @derive(Eq) */
export interface Money { n: number }
/** @derive(Eq) */
export interface P { t: [string, ...number[], Money] }
const p = (n: number, ...m: number[]): P => ({ t: ["a", ...m, { n }] });
export const same = [[p(1, 5, 6), p(1, 5, 6)], [p(1, 5, 6), p(2, 5, 6)], [p(1), p(1)]].map(([a, b]) => P.Eq.equals(a, b));
`;
    expect(same(source)).toEqual([true, false, true]);
  });

  it("have no Clone if they hold a function", () => {
    const { diagnostics } = transformAll({
      "main.ts": `import type { Clone } from "@typesugar/std";
export class Box<A> { constructor(readonly v: A) {} }
/** @impl */ export function cloneBox<A>(c: Clone<A>): Clone<Box<A>> { return { clone: (b) => new Box(c.clone(b.v)) }; }
/** @derive(Clone) */
export interface P { b: Box<(() => void) | null> }
`,
    });
    expect(diagnostics["main.ts"].join("\n")).toMatch(
      /TS9106.*Clone.*'P'[^]*needs Clone<\(\(\) => void\) \| null>/
    );
  });
});
