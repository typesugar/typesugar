/**
 * What a `match: switch` case binds: elements after an array's rest, and names
 * that the generated code also uses (PEP-070 Wave 0). `[a, ...mid, z]` printed
 * `const [a, ...mid, z] = x`, a syntax error, and a binding called `_ext`
 * printed `const _ext = _ext`, which throws. Every assertion runs the output.
 */
import { describe, it, expect } from "vitest";
import { transformAndRun } from "./match-exec-helpers.js";

const run = (code: string): Record<string, (...args: unknown[]) => unknown> => {
  const r = transformAndRun(`import "@typesugar/std/syntax/match";\n${code}`);
  expect(r.errors).toEqual([]);
  expect(r.runError).toBeUndefined();
  return r.exports as Record<string, (...args: unknown[]) => unknown>;
};

describe("match: switch: elements after a rest", () => {
  it("binds them from the end, and needs enough elements for all of them", () => {
    const { f } = run(`
export function f(t: { kind: "a"; xs: number[] } | { kind: "b" }): unknown {
  match: switch (t) {
    case { kind: "a", xs: [a, ...mid, y, z] }:
      return [a, mid, y, z];
    default:
      return "other";
  }
}
`);
    expect(f({ kind: "a", xs: [1, 2, 3, 4, 5] })).toEqual([1, [2, 3], 4, 5]);
    expect(f({ kind: "a", xs: [1, 2, 3] })).toEqual([1, [], 2, 3]);
    expect(f({ kind: "a", xs: [1, 2] })).toBe("other");
    expect(f({ kind: "a", xs: null })).toBe("other");
    expect(f({ kind: "b" })).toBe("other");
  });

  it("tests a literal or a shape after the rest, and binds inside it", () => {
    const { f } = run(`
type Item = { tag: "end"; n: number } | { tag: "item" };
export function f(t: { items: (Item | string)[] }): unknown {
  match: switch (t) {
    case { items: [...before, "stop"] }:
      return ["stop", before.length];
    case { items: [_, ..._, { tag: "end", n }] }:
      return ["end", n];
    case { items: [...[first], _] }:
      return ["first", first];
    default:
      return "other";
  }
}
`);
    expect(f({ items: ["a", "b", "stop"] })).toEqual(["stop", 2]);
    expect(f({ items: ["stop", "b", { tag: "end", n: 7 }] })).toEqual(["end", 7]);
    expect(f({ items: [{ tag: "end", n: 7 }] })).toEqual(["first", undefined]);
    expect(f({ items: ["x", "y"] })).toEqual(["first", "x"]);
    expect(f({ items: [] })).toBe("other");
  });

  it("reads them in a guard, and doesn't count the case as covering the variant", () => {
    const { f } = run(`
export function f(t: { xs: number[] }): unknown {
  match: switch (t) {
    case { xs: [a, ...mid, z] } && a === z && mid.length > 0:
      return mid;
    default:
      return "other";
  }
}
`);
    expect(f({ xs: [1, 2, 1] })).toEqual([2]);
    expect(f({ xs: [1, 1] })).toBe("other");
    const r = transformAndRun(`import "@typesugar/std/syntax/match";
export function g(t: { kind: "a"; xs: number[] } | { kind: "b" }): unknown {
  match: switch (t) {
    case { kind: "a", xs: [a, ...mid, z] }: return [a, mid, z];
    case { kind: "b" }: return "b";
  }
}
`);
    expect(r.errors).toEqual([expect.stringContaining("TS9226")]);
  });
});

describe("match: switch: bindings named like a generated variable", () => {
  it("binds _ext from a hand-written extractor", () => {
    const { f, box } = run(`import { type Destructure } from "@typesugar/std";
class Box { constructor(public v: number) {} }
export const box = (v: number) => new Box(v);
/** @impl Destructure<typeof Box, unknown, number> */
export const destructureBox: Destructure<typeof Box, any, number> = {
  extract: (b: any) => (b instanceof Box ? b.v : undefined),
};
export function f(b: unknown): unknown {
  match: switch (b) {
    case Box(_ext):
      return _ext;
    default:
      return "other";
  }
}
`);
    expect(f(box(7))).toBe(7);
    expect(f(1)).toBe("other");
  });

  it("binds _m, _geom and _excl_kind beside a scrutinee that is read once", () => {
    const { call, prop, rest } = run(`
type T = { kind: "a"; v: { _m: number } } | { kind: "b" };
const id = (t: T): T => t;
export function call(t: T): unknown {
  match: switch (id(t)) {
    case { kind: "a", v: { _m } }:
      return _m;
    default:
      return "other";
  }
}
export function prop(t: { geom: { kind: "a"; v: number } | { kind: "b" } }): unknown {
  match: switch (t.geom) {
    case { kind: "a", v: _geom }:
      return _geom;
    default:
      return "other";
  }
}
export function rest(t: { kind: "a"; _excl_kind: number; w: number } | { kind: "b" }): unknown {
  match: switch (t) {
    case { kind: "a", _excl_kind, ...more }:
      return [_excl_kind, more];
    default:
      return "other";
  }
}
`);
    expect(call({ kind: "a", v: { _m: 5 } })).toBe(5);
    expect(prop({ geom: { kind: "a", v: 6 } })).toBe(6);
    expect(rest({ kind: "a", _excl_kind: 1, w: 2 })).toEqual([1, { w: 2 }]);
  });
});
