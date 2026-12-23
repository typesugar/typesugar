// Labels outside a block's statement list (PEP-070 Wave 0): after `if`, in a loop with no
// braces, in a `case` and under another label. The names a pattern or a step
// binds are undeclared as written; the errors in their uses remain.
import "@typesugar/std/syntax/do";
import "@typesugar/std/syntax/match";
import "@typesugar/std/syntax/numeric/ops";
import type { Numeric } from "@typesugar/std";

type Shape = { kind: "circle"; r: number } | { kind: "rect"; w: number; h: number };

export function area(s: Shape, on: boolean): number {
  if (!on) return 0;
  else
    match: switch (s) {
      case { kind: "circle", r }:
        return r * r;
      case { kind: "rect", w, h }:
        return w * h./*!TS2339*/length;
    }
}

export function afterIf(s: Shape, on: boolean): string {
  if (on)
    match: switch (s) {
      case { kind: "circle", r }:
        return r./*!TS2551*/toFixd(1);
      case { kind: "rect" }:
        return "rect";
    }
  return "off";
}

export function inCase(shapes: Shape[], n: number): string {
  switch (n) {
    case 1:
      for (const s of shapes)
        outer: match: switch (s) {
          case { kind: "circle", r }:
            if (r > 1) break outer;
            return "small";
          default:
            return s./*!TS2339*/r;
        }
    default:
      return "none";
  }
}

export function nested(s: Shape, t: Shape): number {
  match: switch (s) {
    case { kind: "circle", r }: {
      match: switch (t) {
        case { kind: "circle", r: other }:
          return r + other;
        case { kind: "rect", w }:
          return r + w./*!TS2339*/length;
      }
    }
    case { kind: "rect" }:
      return 0;
  }
}

export function steps(n: number, log: number[]): number[] {
  switch (n) {
    case 1:
      seq: {
        a << [1, 2];
        b << [a, a./*!TS2339*/length];
      }
      yield: {
        log.push(b);
      }
  }
  return log;
}

// As written, `any`: an operator on two objects, and the parameter of a
// callback given to an extension method. The macro knows both types.
type Signed = { sign: "neg"; n: number } | { sign: "pos"; n: number };
const signed = (n: number): Signed => (n < 0 ? { sign: "neg", n } : { sign: "pos", n });

/** @impl Numeric<Signed> */
export const signedNumeric: Numeric<Signed> = {
  add: (a, b) => signed(a.n + b.n),
  sub: (a, b) => signed(a.n - b.n),
  mul: (a, b) => signed(a.n * b.n),
  div: (a, b) => signed(a.n / b.n),
  pow: (a, b) => signed(a.n ** b.n),
  negate: (a) => signed(-a.n),
  abs: (a) => signed(Math.abs(a.n)),
  signum: (a) => signed(Math.sign(a.n)),
  fromNumber: signed,
  toNumber: (a) => a.n,
  zero: () => signed(0),
  one: () => signed(1),
};

/** @extension */
export function via<A>(s: Signed, f: (x: Signed) => A): A {
  return f(s);
}

export function ofSum(a: Signed, b: Signed): number {
  match: switch (a + b) {
    case { sign: "neg" }:
      return -1;
    case { sign: "pos", n }:
      return n;
  }
}

export function inCallback(a: Signed, on: boolean): number {
  return a.via((x): number => {
    if (on) return 0;
    else
      match: switch (x) {
        case { sign: "neg" }:
          return -1;
        case { sign: "pos", n }:
          return n;
      }
  });
}
