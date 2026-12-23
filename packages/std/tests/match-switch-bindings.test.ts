/**
 * What a `match: switch` case binds: elements after an array's rest, and names
 * that the generated code also uses (PEP-070 Wave 0). `[a, ...mid, z]` printed
 * `const [a, ...mid, z] = x`, a syntax error, and a binding called `_ext`
 * printed `const _ext = _ext`, which throws. Every assertion runs the output.
 */
import { describe, it, expect } from "vitest";
import * as path from "node:path";
import { transformCode } from "@typesugar/transformer";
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

  it("reports a rest that tests, isn't last or isn't the only one", () => {
    // All of these matched arrays they shouldn't, or crashed the transform.
    const patterns = [
      "[a, ...[7], z]",
      "[a, ...[7]]",
      "[a, ...[], z]",
      "[...[a, ...ys, z], l]",
      "[a, ...[b, ...c, z]]",
      "[a, ...m, ...z]",
    ];
    const r = transformAndRun(`import "@typesugar/std/syntax/match";
export function f(t: { xs: number[] }): unknown {
  ${patterns
    .map((p) => `match: switch (t) { case { xs: ${p} }: return a; default: break; }`)
    .join("\n  ")}
}
`);
    const rest = expect.stringContaining("a rest element in a match: switch case is a name or `_`");
    const one = expect.stringContaining("an array pattern has one rest element");
    expect(r.errors).toEqual([rest, rest, rest, rest, rest, one]);
  });

  it.each([
    ["an expression", "{ a: 1 + 2 }", "unsupported pattern in a match: switch case"],
    ["a call", "{ a: g() }", "g is not a class"],
    ["an expression two levels down", "{ q: { a: 1 + 2 } }", "unsupported pattern"],
    ["a pattern as an object's rest", "{ a, ...{ b } }", "the rest of an object pattern"],
    ["the same, one level down", "{ q: { a, ...{ b } } }", "the rest of an object pattern"],
  ])("reports %s, which it can't test or bind", (_name, pattern, message) => {
    const r = transformAndRun(`import "@typesugar/std/syntax/match";
declare const g: () => number;
export function f(t: { a: number; b: number; q: { a: number; b: number } }): unknown {
  match: switch (t) { case ${pattern}: return 1; default: return 2; }
}
`);
    expect(r.errors).toEqual([expect.stringContaining(message)]);
  });

  it("type-checks what it reads from an element that it tests", () => {
    const { code, diagnostics } = transformCode(
      `import "@typesugar/std/syntax/match";
type Item = { tag: "end"; n: number } | { tag: "item" };
export function f(t: { items: Item[] }): number {
  match: switch (t) {
    case { items: [..._, { tag: "end", n }] }:
      return n;
    default:
      return 0;
  }
}
`,
      { fileName: path.resolve(import.meta.dirname, "__match_switch_end.ts"), strictOutput: true }
    );
    expect(diagnostics.map((d) => d.message)).toEqual([]);
    expect(code).not.toContain("match:");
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

  it("reads names from outside the switch: an enclosing case's, a parameter, a guard's own", () => {
    const { closure, block, param, guard } = run(`
type T = { kind: "t"; _m: string } | { kind: "u" };
type K = { kind: "a"; y: number } | { kind: "b" };
const id = (k: K): K => k;
export function closure(t: T, k: K): unknown {
  match: switch (t) {
    case { kind: "t", _m }:
      return [1].map(() => {
        match: switch (id(k)) {
          case { kind: "a", y }: return [_m, y];
          case { kind: "b" }: return _m;
        }
      });
    case { kind: "u" }: return "u";
  }
}
export function block(t: T, k: K): unknown {
  match: switch (t) {
    case { kind: "t", _m }:
      match: switch (id(k)) {
        case { kind: "a", y }: return [_m, y];
        case { kind: "b" }: return _m;
      }
    case { kind: "u" }: return "u";
  }
}
export function param(t: K, _excl_kind: string): unknown {
  match: switch (t) {
    case { kind: "a", ...more }: return [_excl_kind, more];
    default: return "other";
  }
}
export function guard(t: { xs: number[] }): unknown {
  match: switch (t) {
    case { xs: [a, ...m, z] } && [1, 2].some((t) => t === z): return [a, m];
    default: return "other";
  }
}
`);
    const [t, k] = [
      { kind: "t", _m: "mine" },
      { kind: "a", y: 3 },
    ];
    expect(closure(t, k)).toEqual([["mine", 3]]);
    expect(block(t, k)).toEqual(["mine", 3]);
    expect(param(k, "arg")).toEqual(["arg", { y: 3 }]);
    expect([guard({ xs: [5, 6, 2] }), guard({ xs: [5, 6, 7] })]).toEqual([[5, [6]], "other"]);
  });

  it("reads quoted keys, and leaves every named key out of a rest", () => {
    const { direct, one, tested, ignored, nested } = run(`
type T = { "x-k": "a"; "y-v": number; w: number } | { "x-k": "b" };
type K = { kind: "a"; y: number; w: { z: number; u: number } } | { kind: "b" };
export function direct(t: T): unknown {
  match: switch (t) {
    case { "x-k": "a", "y-v": y, ...more }: return [y, more];
    case { "x-k": "b" }: return "b";
  }
}
export function one(t: T): unknown {
  match: switch (t) {
    case { "x-k": "a", "y-v": y }: return y;
    case { "x-k": "b" }: return "b";
  }
}
export function tested(t: T): unknown {
  match: switch (t) {
    case { "x-k": "a", "y-v": y, w } && y > 1: return y + w;
    case { "x-k": "a", ...more }: return more;
    case { "x-k": "b" }: return "b";
  }
}
export function ignored(k: K): unknown {
  match: switch (k) {
    case { kind: "a", y: _, ...more }: return more;
    case { kind: "b" }: return "b";
  }
}
export function nested(k: K): unknown {
  match: switch (k) {
    case { kind: "a", w: { z: _, ...more } }: return more;
    case { kind: "b" }: return "b";
  }
}
`);
    const [a, b] = [{ "x-k": "a", "y-v": 1, w: 2 }, { "x-k": "b" }];
    expect([direct(a), direct(b)]).toEqual([[1, { w: 2 }], "b"]);
    expect([one(a), one(b)]).toEqual([1, "b"]);
    expect([tested(a), tested({ ...a, "y-v": 5 }), tested(b)]).toEqual([
      { "y-v": 1, w: 2 },
      7,
      "b",
    ]);
    const k = { kind: "a", y: 1, w: { z: 2, u: 3 } };
    expect([ignored(k), nested(k)]).toEqual([{ w: { z: 2, u: 3 } }, { u: 3 }]);
  });

  it("a case for a null the type doesn't show is reached after the object cases", () => {
    const { f } = run(`
type T = { kind: "a"; y: number } | { kind: "b" };
export function f(ts: T[]): unknown {
  match: switch (ts[0]) {
    case { kind: "a", y }: return y;
    case { kind: "b" }: return "b";
    case null: return "null";
    case undefined: return "none";
  }
}
`);
    expect([f([{ kind: "a", y: 1 }]), f([{ kind: "b" }]), f([null]), f([])]).toEqual([
      1,
      "b",
      "null",
      "none",
    ]);
  });
});
