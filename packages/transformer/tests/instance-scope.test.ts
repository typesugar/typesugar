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

describe("the companion of a type that a function declares", () => {
  const LOCAL = `function f() {
  /** @derive(Eq) */ interface Local { x: number }
  return summon<Eq<Set<Local>>>().equals(new Set([{ x: 1 }]), new Set([{ x: 1 }]));
}
`;

  it("isn't used for a type of the file with the same fields", () => {
    const { code, said } = transformed(`${LOCAL}interface Point { x: number }
export const points = (a: Point[]) => summon<Eq<Point[]>>().equals(a, a);
export const out = f();
`);
    expect(said).toContain("[TS9001] No instance found for `Eq<Point[]>`");
    expect(said).toContain("Add `/** @derive(Eq) */` to Point");
    expect(code.slice(code.indexOf("points ="))).not.toContain("Local.Eq");
  });

  it("nor for one of another function", () => {
    const { code, said } = transformed(`${LOCAL}function g() {
  interface Mine { x: number }
  return summon<Eq<Mine>>().equals({ x: 1 }, { x: 1 });
}
export const out = [f(), g()];
`);
    expect(said).toContain("[TS9009]");
    expect(run({ "main.ts": code }, "main.ts", { "@typesugar/std": std }).out).toEqual([
      true,
      true,
    ]);
  });

  it("doesn't tie with an instance of the file where it can't be read", () => {
    expect(
      outOf(`${LOCAL}/** @impl */ const never: Eq<{ x: number }> = { equals: () => false, notEquals: () => true };
export const out = [f(), summon<Eq<{ x: number }[]>>().equals([{ x: 1 }], [{ x: 1 }])];
`)
    ).toEqual([true, false]);
  });

  it("is named where only the function's result has the type, with the way to use it", () => {
    const { said } = transformed(`function mint() {
  /** @derive(Eq) */
  interface Coin { x: number }
  const coin: Coin = { x: 1 };
  return coin;
}
export const coins = summon<Eq<Set<ReturnType<typeof mint>>>>();
`);
    expect(said).toContain("Coin.Eq (main.ts:6) is Eq<Coin>, and Coin doesn't mean that type here");
    expect(said).toContain("Move Coin to the top level of the file, or use Coin.Eq where Coin");
  });

  it("competes like any other where it can be read", () => {
    expect(
      outOf(`function g() {
  /** @derive(Eq) */ interface Local { x: number }
  const inner = () => same(new Set<Local>([{ x: 1 }]), new Set<Local>([{ x: 1 }]));
  return [same<{ x: number }>({ x: 1 }, { x: 1 }), same<Local>({ x: 1 }, { x: 2 }), inner()];
}
export const out = g();
`)
    ).toEqual([true, false, true]);
  });

  it("isn't used above the type in the same block, which runs first", () => {
    const { said } = transformed(`function g() {
  const early = summon<Eq<{ x: number }>>();
  /** @derive(Eq) */ interface Local { x: number }
  return [early, summon<Eq<Local>>()];
}
export const out = g();
`);
    expect(said.match(/\[TS\d+\] .*/g)).toEqual([
      "[TS9001] No instance found for `Eq<{ x: number }>`",
    ]);
  });

  it("isn't used where a value hides the type's name", () => {
    const { code, said } = transformed(`export function f() {
  /** @derive(Eq) */ interface Row { n: number }
  const row: Row = { n: 1 };
  { const Row = 1; return summon<Eq<Row>>().equals(row, { n: Row }); }
}
`);
    expect(said).toContain("[TS9009] No instance for `Eq<Row>` in scope");
    expect(code).not.toMatch(/Row\.Eq\.equals/);
  });

  it("can be used in a function above it, also if another function has a type of its name", () => {
    const { code, said } = transformed(`export function first() {
  /** @derive(Eq) */ interface Row { a: string }
  return summon<Eq<Row>>();
}
export function second() {
  const eq = () => summon<Eq<Row>>();
  /** @derive(Eq) */ interface Row { n: number }
  return eq();
}
`);
    expect(said).toBe("");
    expect(code).toContain("const eq = () => Row.Eq;");
  });

  it("is that of the nearest type, for one name in several blocks", () => {
    expect(
      outOf(`/** @derive(Eq) */ interface Row { a: string }
type Top = Row;
function f() {
  /** @derive(Eq) */ interface Row { x: number }
  /** @derive(Eq) */ interface Both { top: Top; row: Row }
  const both: Both = { top: { a: "a" }, row: { x: 1 } };
  return [
    summon<Eq<Set<Row>>>().equals(new Set([{ x: 1 }]), new Set([{ x: 2 }])),
    summon<Eq<Set<Top>>>().equals(new Set([{ a: "a" }]), new Set([{ a: "a" }])),
    Both.Eq.equals(both, { ...both, top: { a: "b" } }),
    Both.Eq.equals(both, { top: { a: "a" }, row: { x: 1 } }),
  ];
}
export const out = f();
`)
    ).toEqual([false, true, false, true]);
  });
});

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
