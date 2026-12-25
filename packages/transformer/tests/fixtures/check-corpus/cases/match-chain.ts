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

// A member of the class around it changes how TypeScript words the error
// ("Did you mean the instance member …", TS2663; the static one, TS2662).
// The pattern's name is still the arm's; any other name is still an error.
export class Scale {
  static w = 2;
  r = 3;
  size(s: Shape): number {
    return match(s)
      .case({ kind: "circle", r }).then(r * 2 + this.r)
      .case({ kind: "rect", w: w, h: height }).then(w * height)
      .case({ kind: "tri" }).then(/*!TS2663*/r);
  }
}
