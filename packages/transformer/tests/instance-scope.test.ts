/**
 * The names that an instance is read by (PEP-073, "Which instance is used"): the
 * companion of a type that a function declares is used only where the type's name
 * means that type, and a local with the name of a type doesn't hide its companion.
 */
import * as std from "@typesugar/std";
import { describe, expect, it } from "vitest";
import { run, transformAll, typecheck } from "./external-types-harness.js";

const HEAD = `import { implicit, summon } from "typesugar";
import type { Clone, Eq } from "@typesugar/std";
function same<A>(a: A, b: A, E: Eq<A> = implicit()): boolean { return E.equals(a, b); }
`;

function transformed(source: string): { code: string; said: string } {
  const { code, diagnostics } = transformAll({ "main.ts": HEAD + source });
  return { code: code["main.ts"], said: diagnostics["main.ts"].join("\n") };
}

/** What the program exports as `out`. It has to be right, and to type-check after the transform. */
function outOf(source: string): unknown {
  const { code, said } = transformed(source);
  expect(said).toBe("");
  expect(typecheck({ "main.ts": code })).toEqual([]);
  return run({ "main.ts": code }, "main.ts", { "@typesugar/std": std }).out;
}

describe("a local value with the name of a type", () => {
  const P = `/** @derive(Eq, Clone) */ export interface P { n: number }
`;

  it.each([
    [
      "a parameter",
      `const h = (p: P, P: number) => same(p, { n: P });
export const out = h({ n: 1 }, 1);`,
    ],
    [
      "a parameter, for a container",
      `const h = (p: P[], P: number) => same(p, [{ n: P }]);
export const out = h([{ n: 1 }], 1);`,
    ],
    [
      "a loop variable, and summon",
      `function h(all: Set<P>[]) {
  for (const P of all) return summon<Eq<Set<P>>>().equals(P, new Set([{ n: 1 }]));
  return false;
}
export const out = h([new Set([{ n: 1 }])]);`,
    ],
    [
      "a parameter, for a type that the function derives",
      `function h(P: number) {
  /** @derive(Eq, Clone) */ interface Line { p: P; all: P[] }
  const line: Line = { p: { n: P }, all: [{ n: P }] };
  return Line.Eq.equals(line, Line.Clone.clone(line));
}
export const out = h(1);`,
    ],
  ])("doesn't hide the type's instance: %s", (_, source) => {
    expect(outOf(P + source)).toBe(true);
  });
});
