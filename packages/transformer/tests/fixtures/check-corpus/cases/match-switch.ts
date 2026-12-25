// MatchSwitch: `match: switch` labels with guards and type tests (PEP-065).
// As written the labels are TS2872/TS2678/TS2367/TS18004/TS2304; only the
// real errors remain. From packages/transformer/tests/check-build-agreement.test.ts.
import "@typesugar/std/syntax/match";

type Shape = { kind: "circle"; r: number } | { kind: "rect"; w: number; h: number };

export function f(s: Shape): string {
  match: switch (s) {
    case { kind: "rect", w, h } && w === h:
      return "square";
    case { kind: "rect", w } && w./*!TS2339*/length > 0:
      return "long";
    case { kind: "rect" }:
      return "rect";
    case _ && s.kind === "circle" && s.r > 9:
      return "big";
    case { kind: "circle", r }:
      return "c" + r;
  }
}

export function g(v: string | Date): number {
  match: switch (v) {
    case String(s):
      return s.length;
    case Date(d):
      return d./*!TS2551*/getFullYar();
    default:
      return 0;
  }
}

// A member of the class around it changes how TypeScript words the error
// ("Did you mean the instance member …", TS2663; the static one, TS2662).
// The pattern's name is still the case's; any other name is still an error.
export class Scale {
  static w = 2;
  r = 3;
  _ = 4;
  size(s: Shape): number {
    match: switch (s) {
      case { kind: "circle", r }:
        return r * 2 + this.r;
      case _ && s.kind === "rect" && s.w > 9:
        return this._;
      case { kind: "rect", w: w, h: height }:
        return w * height;
    }
  }
  other(s: Shape): number {
    match: switch (s) {
      case { kind: "circle", r: radius }:
        return radius;
      case { kind: "rect", h: height }:
        return height + /*!TS2663*/r;
    }
  }
}
