/**
 * Integration tests for typeclass operator rewriting.
 *
 * Tests the source-based approach: @op JSDoc annotations on typeclass method signatures.
 *
 * Verifies that binary expressions like `a + b` get rewritten to
 * typeclass method calls (e.g., `numericPoint.add(a, b)`) when the
 * left operand's type has a matching instance.
 */

import * as path from "node:path";
import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { transformCode } from "../src/pipeline.js";
import { config } from "@typesugar/core";

beforeEach(() => {
  config.set({ resolution: { mode: "automatic" } });
});

afterEach(() => {
  config.reset();
});

// ============================================================================
// Source-Based Approach: @op JSDoc annotations
// ============================================================================

describe("Source-based operator rewriting with @op annotations", () => {
  it("rewrites a + b using @op annotation on typeclass method", () => {
    const code = `
/** @typeclass */
interface Numeric<A> {
  /** @op + */ add(a: A, b: A): A;
  /** @op - */ sub(a: A, b: A): A;
  /** @op * */ mul(a: A, b: A): A;
}

interface Point { x: number; y: number; }

/** @impl Numeric<Point> */
const numericPoint: Numeric<Point> = {
  add: (a, b) => ({ x: a.x + b.x, y: a.y + b.y }),
  sub: (a, b) => ({ x: a.x - b.x, y: a.y - b.y }),
  mul: (a, b) => ({ x: a.x * b.x, y: a.y * b.y }),
};

declare const a: Point;
declare const b: Point;
const c = a + b;
    `.trim();

    const result = transformCode(code, { fileName: "op-source-add.ts" });
    // After operator rewrite + auto-inlining, the expression is fully expanded
    expect(result.code).not.toContain("a + b");
    // Should contain either inlined body or the instance call
    expect(result.code.includes("numericPoint.add") || result.code.includes("a.x + b.x")).toBe(
      true
    );
  });

  it("rewrites a === b using @op annotation for Eq", () => {
    const code = `
/** @typeclass */
interface Eq<A> {
  /** @op === */ equals(a: A, b: A): boolean;
  /** @op !== */ notEquals(a: A, b: A): boolean;
}

interface Point { x: number; y: number; }

/** @impl Eq<Point> */
const eqPoint: Eq<Point> = {
  equals: (a, b) => a.x === b.x && a.y === b.y,
  notEquals: (a, b) => a.x !== b.x || a.y !== b.y,
};

declare const a: Point;
declare const b: Point;
const c = a === b;
    `.trim();

    const result = transformCode(code, { fileName: "op-source-eq.ts" });
    expect(result.code).not.toContain("a === b");
    // Should contain either inlined body or the instance call
    expect(result.code.includes("eqPoint.equals") || result.code.includes("a.x === b.x")).toBe(
      true
    );
  });

  it("rewrites comparison operators using @op annotation for Ord", () => {
    const code = `
/** @typeclass */
interface Ord<A> {
  /** @op < */ lt(a: A, b: A): boolean;
  /** @op <= */ lte(a: A, b: A): boolean;
  /** @op > */ gt(a: A, b: A): boolean;
  /** @op >= */ gte(a: A, b: A): boolean;
}

interface Point { x: number; y: number; }

/** @impl Ord<Point> */
const ordPoint: Ord<Point> = {
  lt: (a, b) => a.x < b.x || (a.x === b.x && a.y < b.y),
  lte: (a, b) => a.x < b.x || (a.x === b.x && a.y <= b.y),
  gt: (a, b) => a.x > b.x || (a.x === b.x && a.y > b.y),
  gte: (a, b) => a.x > b.x || (a.x === b.x && a.y >= b.y),
};

declare const a: Point;
declare const b: Point;
const c = a < b;
    `.trim();

    const result = transformCode(code, { fileName: "op-source-ord.ts" });
    expect(result.code).not.toContain("a < b");
    // Should contain either inlined body or the instance call
    expect(result.code.includes("ordPoint.lt") || result.code.includes("a.x < b.x")).toBe(true);
  });

  it("leaves plain number + number alone (primitives are skipped)", () => {
    const code = `
/** @typeclass */
interface Numeric<A> {
  /** @op + */ add(a: A, b: A): A;
}

const a = 1;
const b = 2;
const c = a + b;
    `.trim();

    const result = transformCode(code, { fileName: "op-source-plain.ts" });
    // The expression "a + b" should be preserved (not rewritten to method call)
    expect(result.code).toContain("const c = a + b;");
  });

  it("does not rewrite operators for types without instances", () => {
    const code = `
/** @typeclass */
interface Numeric<A> {
  /** @op + */ add(a: A, b: A): A;
}

interface Vec3 { x: number; y: number; z: number; }
declare const a: Vec3;
declare const b: Vec3;
const c = a + b;
    `.trim();

    const result = transformCode(code, { fileName: "op-source-no-instance.ts" });
    // The expression "a + b" should be preserved (not rewritten to method call)
    expect(result.code).toContain("const c = a + b;");
  });

  it("reports ambiguity when two typeclasses provide same operator for a type", () => {
    const code = `
/** @typeclass */
interface Numeric<A> {
  /** @op + */ add(a: A, b: A): A;
}

/** @typeclass */
interface Semigroup<A> {
  /** @op + */ concat(a: A, b: A): A;
}

interface Point { x: number; y: number; }

/** @impl Numeric<Point> */
const numericPoint: Numeric<Point> = {
  add: (a, b) => ({ x: a.x + b.x, y: a.y + b.y }),
};

/** @impl Semigroup<Point> */
const semigroupPoint: Semigroup<Point> = {
  concat: (a, b) => ({ x: a.x + b.x, y: a.y + b.y }),
};

declare const a: Point;
declare const b: Point;
const c = a + b;
    `.trim();

    const result = transformCode(code, { fileName: "op-ambig.ts" });
    expect(result.diagnostics.length).toBeGreaterThan(0);
    const ambiguityDiag = result.diagnostics.find(
      (d) => d.message.includes("Ambiguous") || d.message.includes("ambiguous")
    );
    expect(ambiguityDiag).toBeDefined();
  });
});

// ============================================================================
// Chained operators: an operand that is itself a rewritten operator
// ============================================================================

describe("Chained typeclass operators (a + b + c)", () => {
  // `a + b + c` parses as `(a + b) + c`. TypeScript types `a + b` on objects
  // as an error (any), so the outer `+` saw no instance and stayed native:
  // `numericV.add(a, b) + c`, string concatenation ("[object Object]...").
  // A method whose result is the typeclass's own type parameter
  // (`add(a: A, b: A): A`) gives its operator expression that type, so the
  // outer operator dispatches on it too (PEP-052 deferred item 6).
  const prelude = `
/** @typeclass */
export interface Num<A> {
  /** @op + */ add(a: A, b: A): A;
  /** @op * */ scale(a: A, k: number): A;
  /** @op < */ lt(a: A, b: A): boolean;
  /** @op === */ same(a: A, b: A): boolean;
}
export interface V { x: number }
/** @impl Num<V> */
export const numV: Num<V> = {
  add: (a, b) => ({ x: a.x + b.x }),
  scale: (a, k) => ({ x: a.x * k }),
  lt: (a, b) => a.x < b.x,
  same: (a, b) => a.x === b.x,
};
const a: V = { x: 1 }, b: V = { x: 2 }, c: V = { x: 3 };
`;

  function evaluate(code: string): Record<string, unknown> {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const ts = require("typescript") as typeof import("typescript");
    const js = ts.transpileModule(code, {
      compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 },
    }).outputText;
    const mod = { exports: {} as Record<string, unknown> };
    new Function("module", "exports", "require", js)(mod, mod.exports, () => ({}));
    return mod.exports;
  }

  it("rewrites every operator of a left-nested chain", () => {
    const code = `${prelude}
export const s = a + b + c;
export const four = a + b + c + a;
export const t = a + b < c;
export const u = a * 2 + b;
export const eq = a + b === c;
export const paren = (a + b) + c;
export const n = 1 + 2 + 3;
`;
    const result = transformCode(code, { fileName: "op-chain.ts" });
    expect(result.diagnostics.filter((d) => d.severity === "error")).toEqual([]);
    // No level left native (`numV.add(a, b) + c`); inlined reads `(...) + c.x` are fine.
    expect(result.code).not.toMatch(/\) (\+|<|===) [ac](?![.\w])/);
    expect(result.code).toContain("n = 1 + 2 + 3");
    expect(evaluate(result.code)).toMatchObject({
      s: { x: 6 },
      four: { x: 7 },
      t: false,
      u: { x: 4 },
      eq: true,
      paren: { x: 6 },
      n: 6,
    });
  });

  it("rewrites a chain whose right operand is a rewritten operator (precedence, parentheses)", () => {
    // review 5, item 5: only the left spine used the rewritten type, so the
    // right operand `b * 2` was typed number and `a + b * 2` was a bogus
    // "right operand must also be 'V'" error.
    const prelude2 = prelude
      .replace("/** @op < */", "/** @op - */ sub(a: A, b: A): A;\n  /** @op < */")
      .replace(
        "same: (a, b) => a.x === b.x,",
        "same: (a, b) => a.x === b.x,\n  sub: (a, b) => ({ x: a.x - b.x }),"
      );
    const code = `${prelude2}
export const p1 = a + b * 2;
export const p2 = a * 2 + b * 3;
export const p3 = a - (b - c);
export const p4 = a + (b + c) * 2;
export const p5 = a < b * 2;
export const p6 = (a + b) * 2 + (c - a);
`;
    const result = transformCode(code, { fileName: "op-chain-right.ts" });
    expect(result.diagnostics.filter((d) => d.severity === "error")).toEqual([]);
    expect(evaluate(result.code)).toMatchObject({
      p1: { x: 5 },
      p2: { x: 8 },
      p3: { x: 2 },
      p4: { x: 11 },
      p5: true,
      p6: { x: 8 },
    });
  });

  it("a const bound to a rewritten operator is an operand of its type (TypeScript types it number)", () => {
    const code = `${prelude}
const twice = a * 2;
const alias = twice;
export const l = twice + b;
export const r = b + alias;
export const t = twice < c;
`;
    const result = transformCode(code, { fileName: "op-chain-const.ts" });
    expect(result.diagnostics.filter((d) => d.severity === "error")).toEqual([]);
    expect(evaluate(result.code)).toMatchObject({ l: { x: 4 }, r: { x: 4 }, t: true });
  });

  it("a right operand that is a primitive expression is still reported", () => {
    const code = `${prelude}
export const bad = a + (1 + 2);
`;
    const result = transformCode(code, { fileName: "op-chain-right-bad.ts" });
    const errs = result.diagnostics.filter((d) => d.severity === "error");
    expect(errs).toHaveLength(1);
    expect(errs[0].message).toMatch(/right operand must also be/);
  });

  it("a comparison result (boolean) is not taken as the instance type", () => {
    const code = `${prelude}
declare const flag: boolean;
export const r = (a === b) === flag;
`;
    const result = transformCode(code, { fileName: "op-chain-bool.ts" });
    expect(result.diagnostics.filter((d) => d.severity === "error")).toEqual([]);
    expect(result.code).toMatch(/\) === flag/);
  });
});

// ============================================================================
// Zero-cost chains: no IIFE, no intermediate object
// ============================================================================

describe("Chained operators inline to straight-line code", () => {
  // Every level of `a + b + c + d` used to be applied as an IIFE over the
  // previous level's object literal (`((a, b) => ({ ... }))(({ ... }), c)`):
  // the inliner can't substitute an object literal its body reads twice.
  // Each `p.x` now reads the literal's `x` initializer, and a value read more
  // than once (a rational's denominator) or an operand with an effect is
  // bound to a `const` before the statement.
  const prelude = `
/** @typeclass */
export interface Num<A> {
  /** @op + */ add(a: A, b: A): A;
}
export interface V { x: number; y: number }
/** @impl Num<V> */
export const numV: Num<V> = {
  add: (a, b) => ({ x: a.x + b.x, y: a.y + b.y }),
};
export interface Q { n: number; d: number }
/** @impl Num<Q> */
export const numQ: Num<Q> = {
  add: (a, b) => ({ n: a.n * b.d + b.n * a.d, d: a.d * b.d }),
};
const a: V = { x: 1, y: 10 }, b: V = { x: 2, y: 20 }, c: V = { x: 3, y: 30 }, d: V = { x: 4, y: 40 };
const p: Q = { n: 1, d: 2 }, q: Q = { n: 1, d: 3 }, r: Q = { n: 1, d: 6 }, w: Q = { n: 1, d: 4 };
export const log: string[] = [];
function mk(tag: string): V { log.push(tag); return { x: 100, y: 1000 }; }
`;

  function evaluate(code: string): Record<string, unknown> {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const ts = require("typescript") as typeof import("typescript");
    const js = ts.transpileModule(code, {
      compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 },
    }).outputText;
    const mod = { exports: {} as Record<string, unknown> };
    new Function("module", "exports", "require", js)(mod, mod.exports, () => ({}));
    return mod.exports;
  }

  const lineOf = (code: string, name: string): string =>
    code.split("\n").find((l) => l.includes(`const ${name} =`)) ?? "";

  it("a + b + c + d on a product type is one object literal (no IIFE)", () => {
    const code = `${prelude}
export const s4 = a + b + c + d;
export function f() { const t = a + b + c + d; return t; }
`;
    const result = transformCode(code, { fileName: "op-zero-cost-vec.ts" });
    expect(result.diagnostics.filter((x) => x.severity === "error")).toEqual([]);
    expect(lineOf(result.code, "s4")).toBe(
      "export const s4 = ({ x: ((a.x + b.x) + c.x) + d.x, y: ((a.y + b.y) + c.y) + d.y });"
    );
    expect(lineOf(result.code, "t")).not.toContain("=>");
    expect(evaluate(result.code)).toMatchObject({ s4: { x: 10, y: 100 } });
    expect((evaluate(result.code).f as () => unknown)()).toEqual({ x: 10, y: 100 });
  });

  it("a value read twice (a rational's denominator) is a const before the statement", () => {
    const code = `${prelude}
export const q4 = p + q + r + w;
`;
    const result = transformCode(code, { fileName: "op-zero-cost-rat.ts" });
    expect(result.diagnostics.filter((x) => x.severity === "error")).toEqual([]);
    const q4 = lineOf(result.code, "q4");
    expect(q4).toMatch(/^export const q4 = \(\{ n: .*, d: \w+ \* w\.d \}\);$/);
    expect(q4).not.toContain("=>");
    // Two denominators are shared (levels 2 and 3), each computed once.
    const consts = result.code.split("\n").filter((l) => /^const __typesugar_\w+ = /.test(l));
    expect(consts).toHaveLength(2);
    // 1/2 + 1/3 + 1/6 + 1/4 = 5/4 (unreduced: 360/288)
    const v = evaluate(result.code).q4 as { n: number; d: number };
    expect(v.n / v.d).toBeCloseTo(1.25);
  });

  it("an operand with an effect is evaluated once, in order", () => {
    const code = `${prelude}
export const m = mk("1") + mk("2") + a;
`;
    const result = transformCode(code, { fileName: "op-zero-cost-effect.ts" });
    expect(result.diagnostics.filter((x) => x.severity === "error")).toEqual([]);
    expect(lineOf(result.code, "m")).not.toContain("=>");
    const out = evaluate(result.code);
    expect(out.m).toEqual({ x: 201, y: 2010 });
    expect(out.log).toEqual(["1", "2"]);
  });

  it("outside statement position, or after an effect, it stays correct (IIFE where it must)", () => {
    const code = `${prelude}
export const g = (u: Q) => u + q + r;
declare const flag: boolean;
export const cond = !flag ? p + q + r : p;
export const after = (log.push("first"), p + q + r);
export const second = 0, third = mk("3") + mk("4") + a;
`;
    const result = transformCode(code, { fileName: "op-zero-cost-positions.ts" });
    expect(result.diagnostics.filter((x) => x.severity === "error")).toEqual([]);
    // No const is hoisted out of these positions.
    expect(result.code).not.toMatch(/^const __typesugar_/m);
    const out = evaluate(
      result.code.replace("declare const flag: boolean;", "const flag = false;")
    );
    const third = { n: 1 * 3 * 6 + 1 * 2 * 6 + 1 * 6, d: 36 };
    expect((out.g as (u: unknown) => { n: number; d: number })(p0()).n).toBe(third.n);
    expect(out.cond).toEqual(third);
    expect(out.after).toEqual(third);
    expect(out.third).toEqual({ x: 201, y: 2010 });
    expect(out.log).toEqual(["first", "3", "4"]);
    function p0() {
      return { n: 1, d: 2 };
    }
  });

  // Review 7: hoisting an effectful operand moved it in front of a read the
  // statement does first. `pv + (bump() + bump())` read pv AFTER both bumps.
  it("an effect is not hoisted in front of an earlier read of mutable state", () => {
    const code = `${prelude}
let pv: V = { x: 1, y: 10 };
function bump(): V { pv = { x: 1000, y: 1000 }; return { x: 0, y: 0 }; }
export const t1 = pv + (bump() + bump());
let pq: Q = { n: 1, d: 2 };
function bq(): Q { pq = { n: 7, d: 7 }; return { n: 1, d: 3 }; }
export const t2 = pq + (bq() + r);
class Walker {
  pos: V = { x: 1, y: 1 };
  step(): V { this.pos = { x: 50, y: 50 }; return { x: 0, y: 0 }; }
  walk(): V { return this.pos + (this.step() + this.step()); }
}
export const t3 = new Walker().walk();
`;
    const result = transformCode(code, { fileName: "op-hoist-order.ts" });
    expect(result.diagnostics.filter((x) => x.severity === "error")).toEqual([]);
    const out = evaluate(result.code);
    expect(out.t1).toEqual({ x: 1, y: 10 });
    // 1/2 + (1/3 + 1/6) = 1/2 + 9/18
    expect(out.t2).toEqual({ n: 1 * 18 + 9 * 2, d: 36 });
    expect(out.t3).toEqual({ x: 1, y: 1 });
  });

  it("an effect is still hoisted after a const or literal operand (nothing it can change)", () => {
    const code = `${prelude}
export const k = a + (mk("1") + mk("2"));
`;
    const result = transformCode(code, { fileName: "op-hoist-const-left.ts" });
    expect(result.diagnostics.filter((x) => x.severity === "error")).toEqual([]);
    expect(lineOf(result.code, "k")).not.toContain("=>");
    const out = evaluate(result.code);
    expect(out.k).toEqual({ x: 201, y: 2010 });
    expect(out.log).toEqual(["1", "2"]);
  });

  it("hoisted consts go after the statement's leading comment, and its JSDoc stays on it", () => {
    const code = `${prelude}
// Two made-up vectors.
/** The sum. */
export const m2 = mk("1") + mk("2");
`;
    const result = transformCode(code, { fileName: "op-hoist-comment.ts" });
    expect(result.diagnostics.filter((x) => x.severity === "error")).toEqual([]);
    const lines = result.code.split("\n");
    const comment = lines.findIndex((l) => l.includes("// Two made-up vectors."));
    const firstConst = lines.findIndex((l) => /^const __typesugar_/.test(l));
    const doc = lines.findIndex((l) => l.includes("/** The sum. */"));
    const stmt = lines.findIndex((l) => l.startsWith("export const m2 ="));
    expect(comment).toBeGreaterThanOrEqual(0);
    expect(firstConst).toBeGreaterThan(comment);
    expect(doc).toBeGreaterThan(firstConst);
    expect(stmt).toBe(doc + 1);
  });
});

describe("Operators on a type parameter dispatch to the dictionary in scope", () => {
  // In generic code (`a + b` with `a, b: A`) no instance can be resolved from
  // the operand's type: it is a type parameter. The instance is a VALUE in
  // scope, the function's dictionary (`c: Calc<A>`), as in a hand-written
  // `c.add(a, b)`. Before this, the operator stayed native JavaScript, and a
  // specialization of the function inlined that native body for the
  // concrete instance: `addThenScale(x, y, x)` on objects returned NaN.
  const prelude = `
/** @typeclass */
export interface Calc<A> {
  /** @op + */ add(a: A, b: A): A;
  /** @op - */ subtract(a: A, b: A): A;
  /** @op * */ multiply(a: A, b: A): A;
  /** @op === */ equal(a: A, b: A): boolean;
  /** @op - */ negate(a: A): A;
}
export type Big = { v: number };
/** @impl Calc<Big> */
export const calcBig: Calc<Big> = {
  add: (a, b) => ({ v: a.v + b.v }),
  subtract: (a, b) => ({ v: a.v - b.v }),
  multiply: (a, b) => ({ v: a.v * b.v }),
  equal: (a, b) => a.v === b.v,
  negate: (a) => ({ v: -a.v }),
};
export const x: Big = { v: 1 }, y: Big = { v: 2 };
`;

  function evaluate(code: string): Record<string, unknown> {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const ts = require("typescript") as typeof import("typescript");
    const js = ts.transpileModule(code, {
      compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 },
    }).outputText;
    const mod = { exports: {} as Record<string, unknown> };
    new Function("module", "exports", "require", js)(mod, mod.exports, () => ({
      implicit: () => {
        throw new Error("implicit() was not filled in");
      },
    }));
    return mod.exports;
  }

  const errors = (r: { diagnostics: Array<{ severity: string }> }) =>
    r.diagnostics.filter((d) => d.severity === "error");
  /** The generic function's own (emitted, not specialized) body. */
  const bodyOf = (code: string, name: string): string => {
    const start = code.indexOf(`function ${name}`);
    // Redundant parentheses around a rewritten operand are kept from the source.
    const body = start === -1 ? "" : code.slice(start, code.indexOf("\n}\n", start) + 2);
    return body.replace(/\((\w+\.\w+\([^()]*\))\)/g, "$1");
  };

  it("a chain on a dictionary parameter's type parameter calls the dictionary", () => {
    const code = `${prelude}
export function addThenScale<A>(c: Calc<A>, a: A, b: A, k: A): A {
  return (a + b) * k;
}
export function neg<A>(c: Calc<A>, a: A): A {
  return -a;
}
export function same<A>(c: Calc<A>, a: A, b: A): boolean {
  return a === b;
}
`;
    const result = transformCode(code, { fileName: "op-tparam-param.ts" });
    expect(errors(result)).toEqual([]);
    expect(bodyOf(result.code, "addThenScale")).toContain("return c.multiply(c.add(a, b), k);");
    expect(bodyOf(result.code, "neg")).toContain("return c.negate(a);");
    expect(bodyOf(result.code, "same")).toContain("return c.equal(a, b);");
    const out = evaluate(result.code) as Record<string, (...args: unknown[]) => unknown>;
    expect(out.addThenScale(out.calcBig, { v: 1 }, { v: 2 }, { v: 3 })).toEqual({ v: 9 });
    expect(out.neg(out.calcBig, { v: 1 })).toEqual({ v: -1 });
  });

  it("the dictionary may be an enclosing function's parameter, a tagged const, or typed through an alias", () => {
    const code = `${prelude}
type MyCalc<T> = Calc<T>;
export function adder<A>(calculator: MyCalc<A>) {
  return (a: A, b: A) => a + b;
}
export function viaHolder<A>(holder: { calculator: Calc<A> }, a: A, b: A): A {
  /** @impl */ const calculator: Calc<A> = holder.calculator;
  return a - b;
}
`;
    const result = transformCode(code, { fileName: "op-tparam-scope.ts" });
    expect(errors(result)).toEqual([]);
    expect(bodyOf(result.code, "adder")).toContain("calculator.add(a, b)");
    expect(bodyOf(result.code, "viaHolder")).toContain("return calculator.subtract(a, b);");
    const out = evaluate(result.code) as Record<string, (...args: unknown[]) => unknown>;
    const add = out.adder(out.calcBig) as (a: unknown, b: unknown) => unknown;
    expect(add({ v: 1 }, { v: 2 })).toEqual({ v: 3 });
    expect(out.viaHolder({ calculator: out.calcBig }, { v: 5 }, { v: 2 })).toEqual({ v: 3 });
  });

  it("a specialization inlines the instance for the dispatched operators", () => {
    const code = `${prelude}
export function addThenScale<A>(c: Calc<A>, a: A, b: A, k: A): A {
  return (a + b) * k;
}
export const r = addThenScale(calcBig, x, y, x);
`;
    const result = transformCode(code, { fileName: "op-tparam-spec.ts" });
    expect(errors(result)).toEqual([]);
    expect(result.code).not.toMatch(/\(a \+ b\) \* k/);
    expect(evaluate(result.code).r).toEqual({ v: 3 });
  });

  it("an implicit() dictionary works the same way", () => {
    const code = `import { implicit } from "@typesugar/typeclass";
${prelude}
export function addThenScale<A>(a: A, b: A, k: A, c: Calc<A> = implicit()): A {
  return (a + b) * k;
}
export const r = addThenScale(x, y, x);
`;
    const result = transformCode(code, { fileName: "op-tparam-implicit.ts" });
    expect(errors(result)).toEqual([]);
    expect(bodyOf(result.code, "addThenScale")).toContain("return c.multiply(c.add(a, b), k);");
    expect(evaluate(result.code).r).toEqual({ v: 3 });
  });

  it("a shadowed dictionary is not used", () => {
    const code = `${prelude}
export function f<A>(c: Calc<A>, a: A, b: A) {
  return (c: number) => a + b;
}
`;
    const result = transformCode(code, { fileName: "op-tparam-shadow.ts" });
    expect(bodyOf(result.code, "f")).not.toContain("c.add");
  });

  it("two dictionaries for the same type parameter are an ambiguity error", () => {
    const code = `${prelude}
export function f<A>(c: Calc<A>, d: Calc<A>, a: A, b: A) {
  return a + b;
}
`;
    const result = transformCode(code, { fileName: "op-tparam-ambiguous.ts" });
    expect(
      errors(result)
        .map((d) => (d as unknown as { message: string }).message)
        .join("\n")
    ).toMatch(/Ambiguous Calc instance for type 'A': c, d/);
    expect(bodyOf(result.code, "f")).toContain("return a + b;");
  });

  it("without a dictionary in scope the operator is left alone", () => {
    const code = `${prelude}
export function f<A>(a: A, b: A) {
  return a + b;
}
`;
    const result = transformCode(code, { fileName: "op-tparam-none.ts" });
    expect(bodyOf(result.code, "f")).toContain("return a + b;");
  });
  it("an alias that changes the type argument is not a dictionary for the parameter", () => {
    // `CalcOfList<A>` is `Calc<A[]>`: its methods take arrays, not `A`.
    const code = `${prelude}
type CalcOfList<T> = Calc<T[]>;
export function f<A>(c: CalcOfList<A>, a: A, b: A) {
  return a + b;
}
`;
    const result = transformCode(code, { fileName: "op-tparam-alias-shift.ts" });
    expect(bodyOf(result.code, "f")).toContain("return a + b;");
  });

  it("a specialization keeps the dispatch to a dictionary that is not a parameter", () => {
    const code = `${prelude}
/** @typeclass */
export interface Show<A> {
  show(a: A): string;
}
/** @impl Show<Big> */
export const showBig: Show<Big> = { show: (a) => "big " + a.v };
export function f<A>(s: Show<A>, holder: { calc: Calc<A> }, a: A, b: A): string {
  /** @impl */ const calc: Calc<A> = holder.calc;
  return s.show(a + b);
}
export const r = f(showBig, { calc: calcBig }, x, y);
`;
    const result = transformCode(code, { fileName: "op-tparam-spec-local.ts" });
    expect(errors(result)).toEqual([]);
    expect(evaluate(result.code).r).toBe("big 3");
  });
  it("an alias chain that passes the type parameter through is a dictionary; one that moves it is not", () => {
    const code = `${prelude}
type MyCalc<T> = Calc<T>;
type MyCalc2<T> = MyCalc<T>;
type Swapped<X, T> = Calc<T>;
export function g<A>(s: MyCalc2<A>, a: A, b: A): A {
  return a + b;
}
export function h<A, B>(s: Swapped<A, B>, a: A, b: A) {
  return a + b;
}
`;
    const result = transformCode(code, { fileName: "op-tparam-alias-chain.ts" });
    expect(bodyOf(result.code, "g")).toContain("return s.add(a, b);");
    expect(bodyOf(result.code, "h")).toContain("return a + b;");
  });
  it("a specialization dispatches an operator inside a dictionary call's arguments", () => {
    const code = `${prelude}
/** @typeclass */
export interface Show<A> {
  show(a: A): string;
}
/** @impl Show<Big> */
export const showBig: Show<Big> = { show: (a) => "big " + a.v };
export function f<A>(c: Calc<A>, s: Show<A>, a: A, b: A): string {
  return s.show(a + b);
}
export function g<A>(c: Calc<A>, s: Show<A>, a: A, b: A): string {
  const t = s.show(a - b);
  return t;
}
export const r = f(calcBig, showBig, x, y);
export const q = g(calcBig, showBig, y, x);
`;
    const result = transformCode(code, { fileName: "op-tparam-spec-arg.ts" });
    expect(errors(result)).toEqual([]);
    const out = evaluate(result.code);
    expect(out.r).toBe("big 3");
    expect(out.q).toBe("big 1");
  });
});

describe("An operator with an instance for a similar type only", () => {
  const TYPES = `
/** @typeclass */
interface Num<A> {
  /** @op + */ add(a: A, b: A): A;
  /** @op - */ negate(a: A): A;
  /** @op === */ equals(a: A, b: A): boolean;
}
interface Note { n: number }
interface Memo { n: number; by?: string }
declare const memo: Memo, other: Memo, note: Note;
`;
  const INSTANCE = `/** @impl Num<Note> */
const numNote: Num<Note> = {
  add: (a, b) => ({ n: a.n + b.n }),
  negate: (a) => ({ n: 0 - a.n }),
  equals: (a, b) => a.n === b.n,
};
`;
  const transform = (code: string, fileName = "op-near.ts") => {
    const { code: out, diagnostics } = transformCode(code, { fileName });
    return { out, errors: diagnostics.filter((d) => d.severity === "error").map((d) => d.message) };
  };

  it.each([
    ["memo === other", "'===' on 'Memo'"],
    ["memo + other", "'+' on 'Memo'"],
    ["-memo", "'-' on 'Memo'"],
    ["memo + other === memo", "'+' on 'Memo'"],
    ["[memo] === [other]", "Memo[]"],
  ])("%s is TS9001, and names the instance and the field", (expression, use) => {
    const own = expression.startsWith("[")
      ? INSTANCE.replaceAll("Num<Note>", "Num<Note[]>")
      : INSTANCE;
    const { errors } = transform(`${TYPES}${own}export const r = ${expression};`);
    expect(errors.length).toBeGreaterThan(0);
    expect(errors[0]).toContain("TS9001");
    expect(errors[0]).toContain(use);
    expect(errors[0]).toContain("which has no `by`");
    expect(errors[0]).toContain("or write an instance for it.");
  });

  it("is left alone when the only instance is in the typeclass's package, which the file doesn't import", () => {
    // In this folder, where the package can be found.
    const { out, errors } = transform(
      `import type { Eq, Ord } from "typesugar";
import "@typesugar/std/syntax/eq/ops";
import "@typesugar/std/syntax/ord/ops";
class Day extends Date {}
declare const x: Day, y: Day;
export const r = [x === y, x < y];`,
      path.join(__dirname, "op-near.ts")
    );
    expect(errors).toEqual([]);
    expect(out).toContain("[x === y, x < y]");
  });

  it("is left alone with no instance in scope, and rewritten with one that reads all of the value", () => {
    expect(transform(`${TYPES}export const r = memo === other;`)).toEqual({
      out: expect.stringContaining("memo === other"),
      errors: [],
    });
    const literal = transform(
      `${TYPES}${INSTANCE.replaceAll("Note", "Memo")}const one = { n: 1 }, two = { n: 1 };
export const r = one === two;`
    );
    expect(literal.errors).toEqual([]);
    expect(literal.out).not.toContain("one === two");
  });
});
