// MacroCallChain: a fluent match() chain's pattern names are undeclared as
// written; `r.toUpperCase()` on a number is reported by the expanded check.
// From packages/transformer/tests/check-build-agreement.test.ts.
import { match } from "@typesugar/std";

type Shape =
  | { kind: "circle"; r: number }
  | { kind: "rect"; w: number; h: number }
  | { kind: "tri"; b: number; h: number };

export function label(s: Shape): string {
  return match(s)
    .case({ kind: "circle", r }).then(r./*!TS2339*/toUpperCase())
    .case({ kind: "rect", w, h }).then(`${w}x${h}`)
    .case({ kind: "tri", b, /*!TS6133*/h }).then(`tri ${b}`);
}

export function area(s: Shape): number {
  return match(s)
    .case({ kind: "circle", r }).then(r * r * 3)
    .case({ kind: "rect", w, h }).then(w * h)
    .case({ kind: "tri", b, h }).then((b * h) / 2);
}
