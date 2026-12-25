/**
 * `match:` — the statement form of pattern matching (Turf case study, F21).
 *
 * Every behavioural assertion runs the emitted JavaScript (match-exec-helpers),
 * so control flow — break, return, continue, throw, fallthrough — is checked
 * by executing it, not by grepping the output.
 */

import { describe, it, expect } from "vitest";
import * as ts from "typescript";
import * as fs from "node:fs";
import * as path from "node:path";
import { fileURLToPath } from "node:url";
import { transformCode } from "@typesugar/transformer";
import { transformAndRun } from "./match-exec-helpers.js";

const ACTIVATE = `import "@typesugar/std/syntax/match";\n`;

const GEOMETRY = `
type Geometry =
  | { type: "Point"; coordinates: number[] }
  | { type: "LineString"; coordinates: number[][] }
  | { type: "Polygon"; coordinates: number[][][] };
`;

/** The emitted JavaScript of `code` compiled through the transformer (no macros: as written). */
function js(code: string): string {
  return transformAndRun(code).js;
}

describe("match: switch — literal cases", () => {
  const body = `
export function kind(type: "Point" | "LineString" | "Polygon"): number {
  let n = 0;
  // a comment the output keeps
  switch (type) {
    case "Point":
      n = 1;
      break;
    case "LineString":
      n = 2;
      break;
    case "Polygon":
      return 3;
  }
  return n;
}
`;

  it("compiles to the hand-written switch, byte for byte, with no runtime import", () => {
    const handWritten = js(body);
    const withLabel = transformAndRun(
      ACTIVATE + body.replace("  switch (type)", "  match: switch (type)")
    );
    expect(withLabel.errors).toEqual([]);
    expect(withLabel.warnings).toEqual([]);
    expect(withLabel.js).toBe(handWritten);
    expect(withLabel.js).not.toContain("typesugar");
    expect((withLabel.exports.kind as (t: string) => number)("LineString")).toBe(2);
  });

  it("reports a missing case as TS9226, naming it", () => {
    const r = transformAndRun(`${ACTIVATE}
export function f(t: "a" | "b" | "c"): number {
  match: switch (t) {
    case "a":
      return 1;
    case "b":
      return 2;
  }
  return 0;
}
`);
    expect(r.errors).toEqual([
      expect.stringContaining('Non-exhaustive match — missing cases: "c"'),
    ]);
  });

  it("counts grouped (fall-through) cases, constants and enum members", () => {
    const r = transformAndRun(`${ACTIVATE}
enum Dir { Up, Down }
const C = "c" as const;
export function f(t: "a" | "b" | "c", d: Dir): string {
  let out = "";
  match: switch (t) {
    case "a":
    case "b":
      out += "ab";
      break;
    case C:
      out += "c";
  }
  match: switch (d) {
    case Dir.Up:
      out += "^";
      break;
    case Dir.Down:
      out += "v";
      break;
  }
  return out;
}
`);
    expect(r.errors).toEqual([]);
    const f = r.exports.f as (t: string, d: number) => string;
    expect(f("b", 1)).toBe("abv");
    expect(f("c", 0)).toBe("c^");
  });

  it("checks booleans and nullable literal unions", () => {
    const r = transformAndRun(`${ACTIVATE}
export function f(b: boolean, k: "x" | null): void {
  match: switch (b) {
    case true:
      break;
  }
  match: switch (k) {
    case "x":
      break;
  }
}
`);
    expect(r.errors).toEqual([
      expect.stringContaining("missing cases: false"),
      expect.stringContaining("missing cases: null"),
    ]);
  });

  it("a default: covers the rest; one that only throws keeps the check on", () => {
    const r = transformAndRun(`${ACTIVATE}
export function covered(t: "a" | "b"): number {
  match: switch (t) {
    case "a":
      return 1;
    default:
      return 0;
  }
}
export function safetyNet(t: "a" | "b"): number {
  match: switch (t) {
    case "a":
      return 1;
    default:
      throw new Error("unknown " + t);
  }
}
`);
    expect(r.errors).toEqual([expect.stringContaining('missing cases: "b"')]);
  });

  it("warns about a default: that can never run, but not about a throwing safety net", () => {
    const r = transformAndRun(`${ACTIVATE}
export function dead(t: "a" | "b"): number {
  match: switch (t) {
    case "a":
      return 1;
    case "b":
      return 2;
    default:
      return 0;
  }
}
export function net(t: "a" | "b"): number {
  match: switch (t) {
    case "a":
      return 1;
    case "b":
      return 2;
    default:
      throw new Error("not a or b");
  }
}
`);
    expect(r.errors).toEqual([]);
    expect(r.warnings).toEqual([expect.stringContaining("unreachable default")]);
  });

  it("a default after a case on a plain object's literal-typed field is not 'unreachable'", () => {
    // `version: 1` made Cfg a "one-variant discriminated union", so the
    // default was reported unreachable: it is a defensive branch on a plain
    // object type, which isn't enumerable.
    const r = transformAndRun(`${ACTIVATE}
interface Cfg { version: 1; name: string }
export function g(c: Cfg): string {
  match: switch (c) {
    case { version: 1, name }:
      return name;
    default:
      return "other";
  }
}
`);
    expect(r.errors).toEqual([]);
    expect(r.warnings).toEqual([]);
    expect((r.exports.g as (c: unknown) => string)({ version: 1, name: "a" })).toBe("a");
  });

  it("keeps every control-flow form: break, return, continue, throw, fallthrough", () => {
    const r = transformAndRun(`${ACTIVATE}
export function run(items: ("skip" | "stop" | "boom" | "a" | "b")[]): string {
  let log = "";
  for (const it of items) {
    match: switch (it) {
      case "skip":
        continue;
      case "stop":
        return log + "|stop";
      case "boom":
        throw new Error("boom:" + log);
      case "a":
        log += "a";
      // falls through
      case "b":
        log += "b";
        break;
    }
    log += ".";
  }
  return log;
}
`);
    expect(r.errors).toEqual([]);
    const run = r.exports.run as (xs: string[]) => string;
    expect(run(["a", "b", "skip", "a"])).toBe("ab.b.ab.");
    expect(run(["a", "stop", "b"])).toBe("ab.|stop");
    expect(() => run(["b", "boom"])).toThrow("boom:b.");
  });

  it("`break match;` leaves the switch: the label is kept when the body names it", () => {
    const r = transformAndRun(`${ACTIVATE}
export function g(xs: ("c" | "r" | "t")[]): number {
  let n = 0;
  for (const x of xs) {
    match: switch (x) {
      case "c":
        continue;
      case "r":
        n++;
        break;
      case "t":
        for (let i = 0; i < 3; i++) {
          if (n > 5) break match;
          n += 10;
        }
        n += 100;
        break;
    }
    n += 1000;
  }
  return n;
}
`);
    expect(r.errors).toEqual([]);
    expect(r.runError).toBeUndefined();
    const g = r.exports.g as (xs: string[]) => number;
    // "r": 1, +1000; "t": n > 5 at once, so break match skips the +100; +1000; "c": continue.
    expect(g(["r", "t", "c"])).toBe(2001);
    // "t" first: n += 10 once, then n > 5, break match: no +100.
    expect(g(["t"])).toBe(1010);
  });

  it("`break match;` in a pattern switch and in nested match: switches targets its own switch", () => {
    const r = transformAndRun(`${ACTIVATE}${GEOMETRY}
export function f(gs: Geometry[], stop: boolean): string {
  let log = "";
  for (const geom of gs) {
    match: switch (geom) {
      case { type: "Point", coordinates }:
        if (stop) break match;
        log += "P" + coordinates.length;
        break;
      case { type: "LineString", coordinates }:
        match: switch (coordinates.length > 1 ? "many" : "one") {
          case "many":
            if (stop) break match;
            log += "M";
            break;
          case "one":
            log += "O";
            break;
        }
        log += "L";
        break;
      case { type: "Polygon" }:
        log += "G";
        break;
    }
    log += ".";
  }
  return log;
}
`);
    expect(r.errors).toEqual([]);
    expect(r.runError).toBeUndefined();
    const f = r.exports.f as (gs: unknown[], stop: boolean) => string;
    const gs = [
      { type: "Point", coordinates: [1, 2] },
      { type: "LineString", coordinates: [[1], [2]] },
      { type: "Polygon", coordinates: [] },
    ];
    expect(f(gs, false)).toBe("P2.ML.G.");
    expect(f(gs, true)).toBe(".L.G.");
  });

  it("without the activation import it is a plain labelled switch, with the TS9224 hint", () => {
    const r = transformAndRun(`
export function f(t: "a" | "b"): number {
  match: switch (t) {
    case "a":
      return 1;
  }
  return 0;
}
`);
    expect(r.errors).toEqual([]);
    expect(r.warnings).toEqual([expect.stringContaining("@typesugar/std/syntax/match")]);
    expect(r.js).toContain("match: switch");
  });

  it("leaves an ordinary label on a block or loop alone", () => {
    const r = transformAndRun(`${ACTIVATE}
export function f(): number {
  let n = 0;
  match: for (let i = 0; i < 3; i++) {
    if (i === 2) break match;
    n++;
  }
  return n;
}
`);
    expect(r.errors).toEqual([]);
    expect(r.warnings).toEqual([]);
    expect((r.exports.f as () => number)()).toBe(2);
  });
});

describe("match: switch — destructuring patterns", () => {
  it("compiles object patterns to a switch on the discriminant plus destructuring", () => {
    const r = transformAndRun(`${ACTIVATE}${GEOMETRY}
export function describe(geom: Geometry): string {
  match: switch (geom) {
    case { type: "Point", coordinates: [x, y] }:
      return "P" + (x + y);
    case { type: "LineString", coordinates }:
      for (const c of coordinates) if (c.length === 0) return "empty";
      return "L" + coordinates.length;
    case { type: "Polygon" }:
      return "G";
  }
}
`);
    expect(r.errors).toEqual([]);
    expect(r.code).toContain("switch (geom.type)");
    expect(r.code).toMatch(/case "Point": \{\s*const \[x, y\] = geom\.coordinates;/);
    expect(r.code).toMatch(/case "LineString": \{\s*const coordinates = geom\.coordinates;/);
    expect(r.code).toMatch(/case "Polygon":\s*return "G";/);
    expect(r.code).not.toMatch(/=>|MatchError|typesugar/);
    const d = r.exports.describe as (g: unknown) => string;
    expect(d({ type: "Point", coordinates: [1, 2] })).toBe("P3");
    expect(d({ type: "LineString", coordinates: [[0], [1]] })).toBe("L2");
    expect(d({ type: "LineString", coordinates: [[]] })).toBe("empty");
    expect(d({ type: "Polygon", coordinates: [] })).toBe("G");
  });

  it("reports a missing variant as TS9226", () => {
    const r = transformAndRun(`${ACTIVATE}${GEOMETRY}
export function f(geom: Geometry): number {
  match: switch (geom) {
    case { type: "Point", coordinates: [x] }:
      return x;
  }
  return 0;
}
`);
    expect(r.errors).toEqual([
      expect.stringContaining('missing variants: "LineString", "Polygon" (discriminant: "type")'),
    ]);
  });

  it("binds several properties, rest and nested destructuring in one const", () => {
    const r = transformAndRun(`${ACTIVATE}
type Shape =
  | { kind: "rect"; w: number; h: number; style: { fill: string } }
  | { kind: "circle"; r: number; label: string };
export function f(s: Shape): string {
  match: switch (s) {
    case { kind: "rect", w, h, style: { fill } }:
      return fill + w * h;
    case { kind: "circle", ...rest }:
      return JSON.stringify(rest);
  }
}
`);
    expect(r.errors).toEqual([]);
    expect(r.code).toContain("const { w, h, style: { fill } } = s;");
    expect(r.code).toContain("const { kind: _excl_kind, ...rest } = s;");
    const f = r.exports.f as (s: unknown) => string;
    expect(f({ kind: "rect", w: 2, h: 3, style: { fill: "red" } })).toBe("red6");
    expect(f({ kind: "circle", r: 1, label: "c" })).toBe('{"r":1,"label":"c"}');
  });

  it("hoists a non-identifier scrutinee into a const, read once", () => {
    const r = transformAndRun(`${ACTIVATE}${GEOMETRY}
let reads = 0;
const holder = { get geometry(): Geometry { reads++; return { type: "Point", coordinates: [4, 5] }; } };
export function f(): number {
  match: switch (holder.geometry) {
    case { type: "Point", coordinates: [x, y] }:
      return x * y;
    default:
      return -1;
  }
}
export const count = () => reads;
`);
    expect(r.errors).toEqual([]);
    expect(r.code).toMatch(/const _geometry = holder\.geometry;\s*switch \(_geometry\.type\)/);
    expect((r.exports.f as () => number)()).toBe(20);
    expect((r.exports.count as () => number)()).toBe(1);
  });

  it("keeps break / continue / fallthrough meaning inside pattern cases", () => {
    const r = transformAndRun(`${ACTIVATE}${GEOMETRY}
export function sum(gs: Geometry[]): number {
  let total = 0;
  for (const g of gs) {
    match: switch (g) {
      case { type: "Point", coordinates: [x] }:
        if (x < 0) continue;
        total += x;
        break;
      case { type: "LineString" }:
        total += 100;
      // falls through
      case { type: "Polygon" }:
        total += 1000;
        break;
    }
    total += 1;
  }
  return total;
}
`);
    expect(r.errors).toEqual([]);
    const sum = r.exports.sum as (g: unknown[]) => number;
    expect(
      sum([
        { type: "Point", coordinates: [5] },
        { type: "Point", coordinates: [-5] },
        { type: "LineString", coordinates: [] },
      ])
    ).toBe(5 + 1 + 1100 + 1);
  });

  it("uses the built-in extractors on fp's Option (A | null) with a switch(true)", () => {
    const r = transformAndRun(`${ACTIVATE}
import { Some, None, type Option } from "@typesugar/fp";
export function show(o: Option<number>): string {
  match: switch (o) {
    case Some(v):
      return "some " + v;
    case None:
      return "none";
  }
}
`);
    expect(r.errors).toEqual([]);
    // fp's Option is @opaque: `o != null` doesn't narrow it for the checker,
    // so `v` is asserted to the payload type destructureSome declares.
    expect(r.code).toMatch(
      /switch \(true\) \{\s*case o != null: \{\s*const v = o as unknown as number;/
    );
    // The last case covers what is left, so it is the default: TypeScript
    // sees that no value leaves the switch (PEP-060 item 3, TS2366).
    expect(r.code).toMatch(/default:\s*return "none";/);
  });

  it("mixes case null with object patterns (switch(true), null-safe tests)", () => {
    const r = transformAndRun(`${ACTIVATE}${GEOMETRY}
export function f(g: Geometry | null): string {
  match: switch (g) {
    case { type: "Point", coordinates: [x] }:
      return "P" + x;
    case null:
      return "null";
    default:
      return "other";
  }
}
`);
    expect(r.errors).toEqual([]);
    expect(r.code).toContain('case g != null && g.type === "Point": {');
    const f = r.exports.f as (g: unknown) => string;
    expect(f(null)).toBe("null");
    expect(f({ type: "Point", coordinates: [7] })).toBe("P7");
    expect(f({ type: "Polygon", coordinates: [] })).toBe("other");
  });

  it("rejects bindings on a case that falls through with no body", () => {
    const r = transformAndRun(`${ACTIVATE}${GEOMETRY}
export function f(g: Geometry): number {
  match: switch (g) {
    case { type: "Point", coordinates }:
    case { type: "LineString" }:
      return 1;
    default:
      return 0;
  }
}
`);
    expect(r.errors).toEqual([expect.stringContaining("binds names but has no statements")]);
  });

  it("the expanded code type-checks: the bound names have the variant's types", () => {
    const r = transformAndRun(`${ACTIVATE}${GEOMETRY}
export function f(geom: Geometry): number {
  match: switch (geom) {
    case { type: "Point", coordinates: [x, y] }:
      return x + y;
    case { type: "LineString", coordinates }:
      return coordinates[0][0];
    case { type: "Polygon", coordinates }:
      return coordinates[0][0][0];
  }
}
`);
    expect(r.errors).toEqual([]);
    const program = ts.createProgram({
      rootNames: ["/x.ts"],
      options: { strict: true, noEmit: true, target: ts.ScriptTarget.ES2022, types: [] },
      host: (() => {
        const h = ts.createCompilerHost({});
        const orig = h.getSourceFile.bind(h);
        h.getSourceFile = (fn, lv, ...rest) =>
          fn === "/x.ts" ? ts.createSourceFile(fn, r.code, lv, true) : orig(fn, lv, ...rest);
        h.fileExists = (fn) => fn === "/x.ts" || ts.sys.fileExists(fn);
        return h;
      })(),
    });
    const diags = ts.getPreEmitDiagnostics(program).filter((d) => d.file?.fileName === "/x.ts");
    expect(diags.map((d) => ts.flattenDiagnosticMessageText(d.messageText, "\n"))).toEqual([]);
  });
});

// PEP-065 Wave 1: every case label is a literal, a constant or a pattern.
// Before, a label the switch form didn't recognise (an attempted guard, a
// type test, a call) compiled with no error as a value case, and its bound
// names threw ReferenceError at run time.
describe("match: switch — case labels (PEP-065)", () => {
  const SHAPE = `type Shape = { kind: "circle"; r: number } | { kind: "rect"; w: number; h: number };\n`;

  it("rejects a call to an ordinary function, suggesting a const or a guard", () => {
    const r = transformAndRun(`${ACTIVATE}
const twice = (n: number) => n * 2;
export function h(n: number, m: number): string {
  match: switch (n) {
    case twice(m):
      return "double";
    default:
      return "other";
  }
}
`);
    expect(r.errors).toEqual([
      expect.stringMatching(
        /literal, a constant or a pattern; `twice\(m\)`[\s\S]*const c = twice\(m\)[\s\S]*case _ && n === twice\(m\)/
      ),
    ]);
  });

  it("rejects computed values: arithmetic, ||, a template with substitutions", () => {
    const r = transformAndRun(`${ACTIVATE}
export function h(n: number, m: number, s: string): number {
  match: switch (n) {
    case m + 1:
      return 1;
    case m || 2:
      return 2;
    default:
      return 0;
  }
}
export function k(s: string, x: string): number {
  match: switch (s) {
    case \`a\${x}\`:
      return 1;
    default:
      return 0;
  }
}
`);
    expect(r.errors).toHaveLength(3);
    for (const e of r.errors) expect(e).toContain("literal, a constant or a pattern");
  });

  it("an unguarded `case _:` points at default:", () => {
    const r = transformAndRun(`${ACTIVATE}
export function h(n: 1 | 2): number {
  match: switch (n) {
    case 1:
      return 1;
    case _:
      return 0;
  }
}
`);
    expect(r.errors).toEqual([expect.stringContaining("`case _:` matches every value")]);
  });

  it("accepts a template literal without substitutions as a literal", () => {
    const r = transformAndRun(`${ACTIVATE}
export function h(s: "a" | "b"): number {
  match: switch (s) {
    case \`a\`:
      return 1;
    case "b":
      return 2;
  }
}
`);
    expect(r.errors).toEqual([]);
    expect((r.exports.h as (s: string) => number)("a")).toBe(1);
  });

  it("a pattern name that is also the scrutinee's name reads the scrutinee from a const", () => {
    // `const s = s.s` would throw (TDZ): the case's binding hides the scrutinee.
    const r = transformAndRun(`${ACTIVATE}
type T = { kind: "a"; s: number } | { kind: "b"; n: number };
export function f(s: T): number {
  match: switch (s) {
    case { kind: "a", s }:
      return s;
    case { kind: "b", n }:
      return n;
  }
}
`);
    expect(r.errors).toEqual([]);
    const f = r.exports.f as (t: unknown) => number;
    expect(f({ kind: "a", s: 3 })).toBe(3);
    expect(f({ kind: "b", n: 4 })).toBe(4);
  });
});

// PEP-065 Wave 2: guards. `case P && cond:` tries the next case when the
// condition is false; the condition can use the names P binds.
describe("match: switch — guards (PEP-065)", () => {
  const SHAPE = `type Shape = { kind: "circle"; r: number } | { kind: "rect"; w: number; h: number };\n`;

  it("a failing guard tries the next case; the guard reads the pattern's names", () => {
    const r = transformAndRun(`${ACTIVATE}${SHAPE}
export function f(s: Shape): string {
  match: switch (s) {
    case { kind: "rect", w, h } && w === h:
      return "square " + w;
    case { kind: "rect", w, h }:
      return "rect " + w * h;
    case { kind: "circle", r } && r > 0:
      return "circle " + r;
    case { kind: "circle" }:
      return "dot";
  }
}
`);
    expect(r.errors).toEqual([]);
    const f = r.exports.f as (s: unknown) => string;
    expect(f({ kind: "rect", w: 2, h: 2 })).toBe("square 2");
    expect(f({ kind: "rect", w: 2, h: 3 })).toBe("rect 6");
    expect(f({ kind: "circle", r: 1 })).toBe("circle 1");
    expect(f({ kind: "circle", r: 0 })).toBe("dot");
    // The guard reads the fields themselves; the body binds them as before.
    expect(r.code).toMatch(/case s\.kind === "rect" && s\.w === s\.h: \{\s*const \{ w, h \} = s;/);
  });

  it("an unguarded switch keeps its discriminant switch", () => {
    const r = transformAndRun(`${ACTIVATE}${SHAPE}
export function f(s: Shape): number {
  match: switch (s) {
    case { kind: "rect", w, h }:
      return w * h;
    case { kind: "circle", r }:
      return r;
  }
}
`);
    expect(r.errors).toEqual([]);
    expect(r.code).toMatch(/switch \(s\.kind\)/);
  });

  it("guards literal cases and `_` (a computed comparison)", () => {
    const r = transformAndRun(`${ACTIVATE}
const twice = (n: number) => n * 2;
export function f(n: number, m: number, loud: boolean): string {
  match: switch (n) {
    case 0 && loud:
      return "ZERO";
    case 0:
      return "zero";
    case _ && n === twice(m):
      return "double";
    default:
      return "other";
  }
}
`);
    expect(r.errors).toEqual([]);
    const f = r.exports.f as (n: number, m: number, loud: boolean) => string;
    expect(f(0, 9, true)).toBe("ZERO");
    expect(f(0, 9, false)).toBe("zero");
    expect(f(6, 3, false)).toBe("double");
    expect(f(5, 3, false)).toBe("other");
  });

  it("a guard is truthy, as .if() is: a guard that isn't a boolean still matches", () => {
    // switch (true) compares each case with ===, so `true && "a"` would never match.
    const r = transformAndRun(`${ACTIVATE}
type N = { kind: "named"; name: string } | { kind: "anon" };
export function f(n: N, xs: number[]): string {
  match: switch (n) {
    case { kind: "named", name } && name:
      return "named " + name;
    case _ && xs.length:
      return "xs";
    default:
      return "other";
  }
}
`);
    expect(r.errors).toEqual([]);
    const f = r.exports.f as (n: unknown, xs: number[]) => string;
    expect(f({ kind: "named", name: "a" }, [])).toBe("named a");
    expect(f({ kind: "named", name: "" }, [])).toBe("other");
    expect(f({ kind: "anon" }, [1])).toBe("xs");
    expect(f({ kind: "anon" }, [])).toBe("other");
    // A boolean guard is emitted as written.
    expect(r.code).not.toMatch(/!!\(?n\.kind/);
  });

  it("a guarded case covers nothing: the unguarded variants must still be covered", () => {
    const r = transformAndRun(`${ACTIVATE}${SHAPE}
export function f(s: Shape): string {
  match: switch (s) {
    case { kind: "rect", w, h } && w === h:
      return "square";
    case { kind: "circle" }:
      return "circle";
  }
  return "?";
}
`);
    expect(r.errors).toEqual([expect.stringContaining("rect")]);
  });

  it("a guarded case with no statements of its own falls through; its names serve the guard", () => {
    const r = transformAndRun(`${ACTIVATE}${SHAPE}
export function f(s: Shape): string {
  match: switch (s) {
    case { kind: "rect", w, h } && w === h:
    case { kind: "circle" }:
      return "round-ish";
    case { kind: "rect" }:
      return "rect";
  }
}
`);
    expect(r.errors).toEqual([]);
    const f = r.exports.f as (s: unknown) => string;
    expect(f({ kind: "rect", w: 2, h: 2 })).toBe("round-ish");
    expect(f({ kind: "rect", w: 2, h: 3 })).toBe("rect");
    expect(f({ kind: "circle", r: 1 })).toBe("round-ish");
  });

  it("leaves a name the guard itself rebinds alone", () => {
    const r = transformAndRun(`${ACTIVATE}${SHAPE}
export function f(s: Shape, xs: number[]): string {
  match: switch (s) {
    case { kind: "rect", w } && xs.some((w) => w > 10) && w > 0:
      return "big";
    default:
      return "other";
  }
}
`);
    expect(r.errors).toEqual([]);
    expect(r.code).toContain("xs.some((w) => w > 10) && s.w > 0");
    const f = r.exports.f as (s: unknown, xs: number[]) => string;
    expect(f({ kind: "rect", w: 1, h: 1 }, [11])).toBe("big");
    expect(f({ kind: "rect", w: 1, h: 1 }, [1])).toBe("other");
  });

  it("binds nested and extractor names in a guard", () => {
    const r = transformAndRun(`${ACTIVATE}
import { Some, None, type Option } from "@typesugar/fp";
type P = { kind: "p"; at: [number, number] } | { kind: "q" };
export function f(p: P): string {
  match: switch (p) {
    case { kind: "p", at: [x, y] } && x === y:
      return "diagonal";
    default:
      return "off";
  }
}
export function g(o: Option<number>): string {
  match: switch (o) {
    case Some(v) && v > 0:
      return "positive";
    case Some(v):
      return "some " + v;
    case None:
      return "none";
  }
}
`);
    expect(r.errors).toEqual([]);
    const f = r.exports.f as (p: unknown) => string;
    expect(f({ kind: "p", at: [3, 3] })).toBe("diagonal");
    expect(f({ kind: "p", at: [3, 4] })).toBe("off");
    const g = r.exports.g as (o: unknown) => string;
    expect(g(5)).toBe("positive");
    expect(g(-1)).toBe("some -1");
    expect(g(null)).toBe("none");
  });

  it("rejects a rest binding in a guard (it has no single place to read from)", () => {
    const r = transformAndRun(`${ACTIVATE}${SHAPE}
export function f(s: Shape): number {
  match: switch (s) {
    case { kind: "rect", ...rest } && rest.w > 0:
      return 1;
    default:
      return 0;
  }
}
`);
    expect(r.errors).toEqual([expect.stringContaining("rest")]);
  });

  it("asks to name a scrutinee that isn't a plain name when suggesting a guard", () => {
    const r = transformAndRun(`${ACTIVATE}
const twice = (n: number) => n * 2;
export function h(o: { n: number }, m: number): string {
  match: switch (o.n) {
    case twice(m):
      return "double";
    default:
      return "other";
  }
}
`);
    expect(r.errors).toEqual([expect.stringContaining("name the scrutinee")]);
  });
});

// PEP-065 Wave 3 (D1-a): a literal, an extractor, a type test or a regex
// below the top level TESTS; an object or array shape without one still
// destructures, and `[x, y, ...[]]` opts into an exact length.
describe("match: switch — nested tests, type tests, regex (PEP-065)", () => {
  it("tests a nested literal, and moves on (not throws) when an optional parent is missing", () => {
    const r = transformAndRun(`${ACTIVATE}
type T = { kind: "a"; inner?: { tag: "x" | "y" } } | { kind: "b" };
export function f(t: T): string {
  match: switch (t) {
    case { kind: "a", inner: { tag: "x" } }:
      return "ax";
    case { kind: "a" }:
      return "a";
    case { kind: "b" }:
      return "b";
  }
}
`);
    expect(r.errors).toEqual([]);
    const f = r.exports.f as (t: unknown) => string;
    expect(f({ kind: "a", inner: { tag: "x" } })).toBe("ax");
    expect(f({ kind: "a", inner: { tag: "y" } })).toBe("a");
    expect(f({ kind: "a" })).toBe("a");
    expect(f({ kind: "b" })).toBe("b");
  });

  it("a case with a nested test covers less than its variant", () => {
    const r = transformAndRun(`${ACTIVATE}
type T = { kind: "a"; n: 1 | 2 } | { kind: "b" };
export function f(t: T): string {
  match: switch (t) {
    case { kind: "a", n: 1 }:
      return "a1";
    case { kind: "b" }:
      return "b";
  }
  return "?";
}
`);
    expect(r.errors).toEqual([expect.stringContaining("Non-exhaustive")]);
  });

  it("tests nested extractors, and binds through them", () => {
    const r = transformAndRun(`${ACTIVATE}
import { Some, None, type Option } from "@typesugar/fp";
type Slot = { kind: "slot"; value: Option<number> } | { kind: "empty" };
export function f(s: Slot): string {
  match: switch (s) {
    case { kind: "slot", value: Some(v) }:
      return "some " + v;
    case { kind: "slot", value: None }:
      return "none";
    case { kind: "empty" }:
      return "empty";
    // Not needed since F19 (next test); a default still compiles.
    default:
      return "?";
  }
}
`);
    expect(r.errors).toEqual([]);
    const f = r.exports.f as (s: unknown) => string;
    expect(f({ kind: "slot", value: 4 })).toBe("some 4");
    expect(f({ kind: "slot", value: null })).toBe("none");
    expect(f({ kind: "empty" })).toBe("empty");
  });

  // Review of #121, round 4: the switch's top-level object test accepts a
  // function with the pattern's fields, as the fluent test and the coverage
  // check do.
  it("a function with the pattern's fields matches an object case", () => {
    const r = transformAndRun(`${ACTIVATE}import { match } from "@typesugar/std";
type In = { w: "x" } | { w: "y" };
type B = (() => number) & { kind: "b"; v: In };
type U = { kind: "a"; v: In } | B | null;
export function f(u: U): string {
  match: switch (u) {
    case null:
      return "null";
    case { v: { w: "x" } }:
      return "x";
    case { v: { w: "y" } }:
      return "y";
  }
}
`);
    expect(r.errors).toEqual([]);
    const f = r.exports.f as (u: unknown) => string;
    expect(f(Object.assign(() => 1, { kind: "b", v: { w: "x" } }))).toBe("x");
    expect(f({ kind: "a", v: { w: "y" } })).toBe("y");
    expect(f(null)).toBe("null");
  });

  // Review of #121, round 5: a nested object pattern tests that the value
  // is an object, as in the fluent form, so it neither binds a string's
  // fields nor destructures null.
  it("a nested object pattern only matches an object", () => {
    const R = `class Ok<T, E> { constructor(readonly value: T) {} }
class Err<T, E> { constructor(readonly error: E) {} }
type Result<T, E> = Ok<T, E> | Err<T, E>;
/** @impl import("@typesugar/std").Destructure<typeof Ok, Result<unknown, unknown>, unknown>
 *  @destructure has value -> value */
const destructureOk = { extract: <T, E>(r: Result<T, E>): T | undefined => ("value" in r ? r.value : undefined) };
/** @impl import("@typesugar/std").Destructure<typeof Err, Result<unknown, unknown>, unknown>
 *  @destructure has error -> error */
const destructureErr = { extract: <T, E>(r: Result<T, E>): E | undefined => ("error" in r ? r.error : undefined) };
export const err = (e: unknown) => new Err(e);
`;
    const r = transformAndRun(`${ACTIVATE}${R}
export function f(r: Result<number, string | { kind: string }>): string {
  match: switch (r) {
    case Ok(v):
      return "ok " + v;
    case Err({ kind }):
      return "obj " + kind;
    case Err(s):
      return "str " + String(s);
  }
}
`);
    expect(r.errors).toEqual([]);
    const f = r.exports.f as (x: unknown) => string;
    const err = r.exports.err as (e: unknown) => unknown;
    expect(f(err("x"))).toBe("str x");
    expect(f(err({ kind: "k" }))).toBe("obj k");
    const missing = transformAndRun(`${ACTIVATE}${R}
export function g(r: Result<number, string | { kind: "k" }>): string {
  match: switch (r) {
    case Ok(v):
      return "ok";
    case Err({ kind }):
      return "obj " + kind;
  }
}
type S = { kind: "a"; a: { b: number } | null } | { kind: "z" };
export function h(s: S): string {
  match: switch (s) {
    case { kind: "a", a: { b } }:
      return "b " + b;
    case { kind: "z" }:
      return "z";
  }
}
`);
    expect(missing.errors.filter((e) => /Non-exhaustive/.test(e))).toHaveLength(2);
  });

  // Review of #121, round 6: a field is destructured without a test only
  // when every member that may reach the case has it, always set.
  it("keeps the object test when a member may reach the case without the field set", () => {
    const r = transformAndRun(`${ACTIVATE}
type T = { k: "a"; p: { x: number } } | Record<string, unknown>;
export function f(t: T): string {
  match: switch (t) {
    case { k: "a", p: { x } }:
      return "x " + x;
    default:
      return "other";
  }
}
class CA { readonly kind = "a" as const; declare data: { x: number }; }
class CB { readonly kind = "b" as const; }
export function g(u: CA | CB): string {
  match: switch (u) {
    case { kind: "a", data: { x } }:
      return "x " + x;
    default:
      return "other";
  }
}
export const mkA = () => new CA();
`);
    expect(r.errors).toEqual([]);
    expect((r.exports.f as (t: unknown) => string)({ k: "a", p: null })).toBe("other");
    expect((r.exports.f as (t: unknown) => string)({ k: "a", p: { x: 1 } })).toBe("x 1");
    expect((r.exports.g as (u: unknown) => string)((r.exports.mkA as () => unknown)())).toBe(
      "other"
    );
  });

  // Review of #121, round 7: a setter-only field reads as undefined, a field
  // without strictPropertyInitialization may be unset, and without
  // strictNullChecks any field may be null.
  it("keeps the object test for setter-only fields and unchecked initialization", () => {
    const CASES = `
export function f(s: S | T2): string {
  match: switch (s) {
    case { k: "a", inner: { x } }:
      return "x " + x;
    case { k: "b" }:
      return "b";
  }
}
class T2 { readonly k = "b" as const; }
`;
    const setter = transformAndRun(`${ACTIVATE}${CASES}
class S { readonly k = "a" as const; set inner(v: { x: number }) {} }`);
    expect(setter.errors.filter((e) => /Non-exhaustive/.test(e))).toHaveLength(1);
    const unset = transformAndRun(
      `${ACTIVATE}${CASES}
class S { readonly k = "a" as const; inner: { x: number }; }`,
      { compilerOptions: { strict: true, strictPropertyInitialization: false } }
    );
    expect(unset.errors.filter((e) => /Non-exhaustive/.test(e))).toHaveLength(1);
    const loose = transformAndRun(
      `${ACTIVATE}
class C { constructor(public k: "a", public inner: { x: number }) {} }
export function f(c: C): string {
  match: switch (c) {
    case { k: "a", inner: { x } }:
      return "x " + x;
    default:
      return "other";
  }
}
export const mk = (inner: unknown) => new C("a", inner as { x: number });
`,
      { strict: false }
    );
    expect(loose.errors).toEqual([]);
    // The default takes the null the types can't show, so it isn't unreachable.
    expect(loose.warnings).toEqual([]);
    const mk = loose.exports.mk as (i: unknown) => unknown;
    expect((loose.exports.f as (c: unknown) => string)(mk(null))).toBe("other");
    expect((loose.exports.f as (c: unknown) => string)(mk({ x: 2 }))).toBe("x 2");
  });

  // A union matched by its variants' fields is complete without
  // strictNullChecks too, as TypeScript's own switch check has it. The cases
  // keep their tests, so a null field takes no case.
  describe("nested object patterns without strictNullChecks", () => {
    const COND = `
type Cond =
  | { op: "is"; value: { kind: "text"; text: string } | { kind: "none" } }
  | { op: "between"; value: { low: number; high: number } };
`;
    const loose = { strict: false } as const;

    it("cover the variant, and a null field takes no case", () => {
      const r = transformAndRun(
        `${ACTIVATE}${COND}
export function show(c: Cond): string {
  let out = "no case";
  match: switch (c) {
    case { op: "is", value: { kind: "text", text } }:
      out = "is " + text;
      break;
    case { op: "between", value: { low, high } }:
      out = low + ".." + high;
      break;
    case { op: "is", value: { kind: "none" } }:
      out = "is none";
      break;
  }
  return out;
}
`,
        loose
      );
      expect(r.errors).toEqual([]);
      expect(r.warnings).toEqual([]);
      const show = r.exports.show as (c: unknown) => string;
      expect(show({ op: "is", value: { kind: "text", text: "x" } })).toBe("is x");
      expect(show({ op: "is", value: { kind: "none" } })).toBe("is none");
      expect(show({ op: "between", value: { low: 1, high: 2 } })).toBe("1..2");
      // The last case binds nothing; it must not become the default.
      expect(show({ op: "is", value: null })).toBe("no case");
      expect(show({ op: "between", value: null })).toBe("no case");
    });

    it("a missing case is still reported", () => {
      const r = transformAndRun(
        `${ACTIVATE}${COND}
export function show(c: Cond): string {
  match: switch (c) {
    case { op: "is", value: { kind: "text", text } }:
      return "is " + text;
    case { op: "between", value: { low, high } }:
      return low + ".." + high;
  }
}
`,
        loose
      );
      expect(r.errors).toEqual([expect.stringContaining('missing variants: "is" (')]);
    });

    it("a field that may be missing by its declaration still needs a default", () => {
      const r = transformAndRun(
        `${ACTIVATE}
type A = { k: "a"; inner?: { x: number } } | { k: "b" };
type B = { k: "a"; inner: any } | { k: "b" };
type E = { k: "a"; e: undefined; s: { x: number } } | { k: "b"; e: { m: string } };
type V = { k: "a"; e: void | { y: number }; s: { x: number } } | { k: "b" };
class C { readonly k = "a" as const; inner: { x: number }; }
class D { readonly k = "b" as const; }
export function a(v: A) { match: switch (v) { case { k: "a", inner: { x } }: return x; case { k: "b" }: return 0; } }
export function b(v: B) { match: switch (v) { case { k: "a", inner: { x } }: return x; case { k: "b" }: return 0; } }
export function e(v: E) { match: switch (v) { case { k: "a", e, s: { x } }: return e ?? x; case { k: "b" }: return 0; } }
export function w(v: V) { match: switch (v) { case { k: "a", e, s: { x } }: return e ?? x; case { k: "b" }: return 0; } }
export function c(v: C | D) { match: switch (v) { case { k: "a", inner: { x } }: return x; case { k: "b" }: return 0; } }
`,
        // strictPropertyInitialization does nothing without strictNullChecks.
        { compilerOptions: { strict: true, strictNullChecks: false } }
      );
      expect(r.errors.filter((e) => /Non-exhaustive/.test(e))).toHaveLength(5);
    });
  });

  // Review of #121, round 8: strictPropertyInitialization checks only
  // instance fields with an identifier, private or computed name, and no
  // definite-assignment check reaches a namespace's \`let\`.
  it("keeps the object test for fields nothing checks are assigned", () => {
    const CASES = (scrutinee: string) => `
export function f(s: ${scrutinee} | T2): string {
  match: switch (s) {
    case { k: "a", inner: { x } }:
      return "x " + x;
    case { k: "b" }:
      return "b";
  }
}
class T2 { readonly k = "b" as const; }
`;
    for (const [decl, scrutinee] of [
      [`class S { readonly k = "a" as const; "inner": { x: number }; }`, "S"],
      [`class S { static readonly k = "a" as const; static inner: { x: number }; }`, "typeof S"],
      [`namespace S { export const k = "a"; export let inner: { x: number }; }`, "typeof S"],
    ]) {
      const r = transformAndRun(`${ACTIVATE}${decl}${CASES(scrutinee)}`);
      expect(
        r.errors.filter((e) => /Non-exhaustive/.test(e)),
        decl
      ).toHaveLength(1);
    }
  });

  // Review of #121, round 9: nothing checks assignment in a file that isn't
  // type-checked, or for a JSDoc-only JS field; ambient declarations nested
  // in a .ts file are trusted.
  it("keeps the object test for fields in unchecked files; trusts nested ambient ones", () => {
    const CASES = `
export function f(s: S | T2): string {
  match: switch (s) {
    case { k: "a", inner: { x } }:
      return "x " + x;
    case { k: "b" }:
      return "b";
  }
}
class T2 { readonly k = "b" as const; }
`;
    const nocheck = transformAndRun(`// @ts-nocheck
${ACTIVATE}class S { readonly k = "a" as const; inner: { x: number }; }${CASES}`);
    expect(nocheck.errors.filter((e) => /Non-exhaustive/.test(e))).toHaveLength(1);

    // JS files are read from disk (module resolution doesn't go through
    // transformCode's readFile), so each one is written next to this test.
    const here = path.dirname(fileURLToPath(import.meta.url));
    const main = path.resolve(here, "__match_r9_main.ts");
    const jsPath = path.resolve(here, "__match_r9_s.js");
    const jsCase = (js: string, checkJs: boolean) => {
      fs.writeFileSync(jsPath, js);
      try {
        const out = transformCode(`${ACTIVATE}import { S } from "./__match_r9_s.js";${CASES}`, {
          fileName: main,
          compilerOptions: { strict: true, allowJs: true, checkJs },
        });
        return (out.diagnostics ?? [])
          .map((d: { message?: string }) => String(d.message))
          .filter((m) => /Non-exhaustive/.test(m)).length;
      } finally {
        fs.rmSync(jsPath, { force: true });
      }
    };
    // `k` is cast to its literal type: a plain `k = "a"` in JS is `string`.
    const K = `k = /** @type {const} */ ("a");`;
    const field = `export class S { ${K} /** @type {{ x: number }} */ inner`;
    // Control: S resolves, and an initialized field is trusted.
    expect(jsCase(`${field} = { x: 3 }; }`, false)).toBe(0);
    expect(jsCase(`${field}; }`, false)).toBe(1);
    expect(
      jsCase(
        `export class S { ${K} constructor(ok) { /** @type {{ x: number }} */ this.inner; if (ok) this.inner = { x: 1 }; } }`,
        true
      )
    ).toBe(1);

    const ambient = transformAndRun(`${ACTIVATE}
declare namespace S { export const k: "a"; export const inner: { x: number }; }
export function f(s: typeof S | T2): string {
  match: switch (s) {
    case { k: "a", inner: { x } }:
      return "x " + x;
    case { k: "b" }:
      return "b";
  }
}
class T2 { readonly k = "b" as const; }
`);
    expect(ambient.errors.filter((e) => /Non-exhaustive/.test(e))).toEqual([]);
  });

  // neverthrow case study F19 (the reverse nesting): Some/None inside a
  // field cover the field's type, so no default is needed.
  it("Some/None inside a field cover it, in both forms", () => {
    const SLOT = `import { Some, None, type Option } from "@typesugar/fp";
import { match } from "@typesugar/std";
type Slot = { kind: "slot"; value: Option<number> } | { kind: "empty" };
`;
    const r = transformAndRun(`${ACTIVATE}${SLOT}
export function f(s: Slot): string {
  match: switch (s) {
    case { kind: "slot", value: Some(v) }:
      return "some " + v;
    case { kind: "slot", value: None }:
      return "none";
    case { kind: "empty" }:
      return "empty";
  }
}
export const g = (s: Slot) =>
  match(s).case({ kind: "slot", value: Some(v) }).then("some " + v)
    .case({ kind: "slot", value: None }).then("none")
    .case({ kind: "empty" }).then("empty");
`);
    expect(r.errors).toEqual([]);
    for (const fn of [r.exports.f, r.exports.g] as ((s: unknown) => string)[]) {
      expect(fn({ kind: "slot", value: 4 })).toBe("some 4");
      expect(fn({ kind: "slot", value: null })).toBe("none");
      expect(fn({ kind: "empty" })).toBe("empty");
    }
    const missing = transformAndRun(`${ACTIVATE}${SLOT}
export function f(s: Slot): string {
  match: switch (s) {
    case { kind: "slot", value: Some(v) }:
      return "some " + v;
    case { kind: "empty" }:
      return "empty";
  }
}
`);
    expect(missing.errors.join("\n")).toMatch(/Non-exhaustive/);
  });

  it("an extractor's literal argument is a test (Some(0))", () => {
    const r = transformAndRun(`${ACTIVATE}
import { Some, None, type Option } from "@typesugar/fp";
export function f(o: Option<number>): string {
  match: switch (o) {
    case Some(0):
      return "zero";
    case Some(n):
      return "some " + n;
    case None:
      return "none";
  }
}
`);
    expect(r.errors).toEqual([]);
    const f = r.exports.f as (o: unknown) => string;
    expect(f(0)).toBe("zero");
    expect(f(3)).toBe("some 3");
    expect(f(null)).toBe("none");
  });

  it("[x, y, ...[]] tests the exact length; [x, y, z] still destructures", () => {
    const r = transformAndRun(`${ACTIVATE}
type G = { type: "Point"; coordinates: number[] } | { type: "Line"; coordinates: number[][] };
export function f(g: G): string {
  match: switch (g) {
    case { type: "Point", coordinates: [x, y, ...[]] }:
      return "2d " + x + "," + y;
    case { type: "Point", coordinates: [x, y, z] }:
      return "3d " + x + "," + y + "," + z;
    case { type: "Line" }:
      return "line";
  }
}
`);
    expect(r.errors).toEqual([]);
    const f = r.exports.f as (g: unknown) => string;
    expect(f({ type: "Point", coordinates: [1, 2] })).toBe("2d 1,2");
    expect(f({ type: "Point", coordinates: [1, 2, 3] })).toBe("3d 1,2,3");
    expect(f({ type: "Point", coordinates: [1] })).toBe("3d 1,undefined,undefined");
  });

  it("an unmarked nested array keeps the hand-written discriminant switch", () => {
    const r = transformAndRun(`${ACTIVATE}
type G = { type: "Point"; coordinates: number[] } | { type: "Line"; coordinates: number[][] };
export function f(g: G): number {
  match: switch (g) {
    case { type: "Point", coordinates: [x, y] }:
      return x + y;
    case { type: "Line" }:
      return 0;
  }
}
`);
    expect(r.errors).toEqual([]);
    expect(r.code).toMatch(/switch \(g\.type\)/);
    expect(r.code).toContain("const [x, y] = g.coordinates;");
  });

  it("top-level type tests bind the narrowed value", () => {
    const r = transformAndRun(`${ACTIVATE}
export function g(t: string | Date): number {
  match: switch (t) {
    case String(s):
      return s.length;
    case Date(d):
      return d.getFullYear();
    // As in the fluent form, type tests don't count toward exhaustiveness.
    default:
      return -1;
  }
}
`);
    expect(r.errors).toEqual([]);
    const g = r.exports.g as (t: unknown) => number;
    expect(g("abc")).toBe(3);
    expect(g(new Date(2020, 1, 1))).toBe(2020);
  });

  it("a class with no Destructure instance is an instanceof test", () => {
    const r = transformAndRun(`${ACTIVATE}
class Circle { constructor(public r: number) {} }
class Square { constructor(public side: number) {} }
export function area(s: Circle | Square): number {
  match: switch (s) {
    case Circle(c):
      return 3 * c.r * c.r;
    case Square(q):
      return q.side * q.side;
    default:
      return 0;
  }
}
export const out = [area(new Circle(1)), area(new Square(2))];
`);
    expect(r.errors).toEqual([]);
    expect(r.exports.out).toEqual([3, 4]);
  });

  it("a regex case tests a string", () => {
    const r = transformAndRun(`${ACTIVATE}
export function h(s: string): number {
  match: switch (s) {
    case /^a/:
      return 1;
    case /^b/ && s.length > 1:
      return 2;
    default:
      return 0;
  }
}
`);
    expect(r.errors).toEqual([]);
    const h = r.exports.h as (s: string) => number;
    expect(h("apple")).toBe(1);
    expect(h("bb")).toBe(2);
    expect(h("b")).toBe(0);
    expect(h("c")).toBe(0);
  });

  it("a case with a nested test still binds rest elements at any depth", () => {
    const r = transformAndRun(`${ACTIVATE}
type T =
  | { kind: "a"; inner: { tag: "x" | "y"; p: number; q: number }; xs: number[] }
  | { kind: "b"; inner: { tag: "x" | "y" }; o: { "p-1": number; q: number } };
export function f(t: T): unknown {
  match: switch (t) {
    case { kind: "a", inner: { tag: "x", ...more }, xs: [h, ...[a, b]] }:
      return [more, h, a, b];
    case { kind: "b", inner: { tag: "x" }, o: { "p-1": p, ...rest } }:
      return [p, rest];
    default:
      return 0;
  }
}
`);
    expect(r.errors).toEqual([]);
    const f = r.exports.f as (t: unknown) => unknown;
    expect(f({ kind: "a", inner: { tag: "x", p: 1, q: 2 }, xs: [7, 8, 9] })).toEqual([
      { p: 1, q: 2 },
      7,
      8,
      9,
    ]);
    expect(f({ kind: "b", inner: { tag: "x" }, o: { "p-1": 1, q: 2 } })).toEqual([1, { q: 2 }]);
    expect(f({ kind: "b", inner: { tag: "y" }, o: { "p-1": 1, q: 2 } })).toBe(0);
  });

  it("combines a nested test with a guard", () => {
    const r = transformAndRun(`${ACTIVATE}
type T = { kind: "a"; inner: { tag: "x" | "y"; n: number } } | { kind: "b" };
export function f(t: T): string {
  match: switch (t) {
    case { kind: "a", inner: { tag: "x", n } } && n > 5:
      return "big x";
    case { kind: "a" }:
      return "a";
    case { kind: "b" }:
      return "b";
  }
}
`);
    expect(r.errors).toEqual([]);
    const f = r.exports.f as (t: unknown) => string;
    expect(f({ kind: "a", inner: { tag: "x", n: 9 } })).toBe("big x");
    expect(f({ kind: "a", inner: { tag: "x", n: 1 } })).toBe("a");
    expect(f({ kind: "a", inner: { tag: "y", n: 9 } })).toBe("a");
  });
});

// PEP-060 item 3: the expanded program is what gets type-checked, so a
// `match: switch` whose cases cover the type must not leave TypeScript a way
// out of the switch (TS2366 "lacks ending return statement" on a function
// that returns from every arm; neverthrow case study).
describe("match: switch — the output type-checks when the cases cover the type", () => {
  const here = path.dirname(fileURLToPath(import.meta.url));
  const RESULT = `import "@typesugar/std/syntax/match";
class Ok<T, E> { constructor(readonly value: T) {} }
class Err<T, E> { constructor(readonly error: E) {} }
type Result<T, E> = Ok<T, E> | Err<T, E>;
/** @impl import("@typesugar/std").Destructure<typeof Ok, Result<unknown, unknown>, unknown>
 *  @destructure has value -> value */
const destructureOk = { extract: <T, E>(r: Result<T, E>): T | undefined => ("value" in r ? r.value : undefined) };
/** @impl import("@typesugar/std").Destructure<typeof Err, Result<unknown, unknown>, unknown>
 *  @destructure has error -> error */
const destructureErr = { extract: <T, E>(r: Result<T, E>): E | undefined => ("error" in r ? r.error : undefined) };
type ParseError = { kind: "parse" } | { kind: "range"; value: number };
`;
  /**
   * Expand `code`, then type-check the expanded text under `strict` (the
   * transformer's `strictOutput` check is deliberately lax, and TS2366 needs
   * strict null checks).
   */
  const strict = (code: string, name: string) => {
    const fileName = path.resolve(here, `__match_switch_${name}.ts`);
    const options: ts.CompilerOptions = {
      strict: true,
      noEmit: true,
      target: ts.ScriptTarget.ES2022,
      module: ts.ModuleKind.ESNext,
      moduleResolution: ts.ModuleResolutionKind.Bundler,
      types: [],
    };
    const out = transformCode(RESULT + code, { fileName, compilerOptions: options });
    const expanded = out.code as string;
    const host = ts.createCompilerHost(options);
    const getSourceFile = host.getSourceFile.bind(host);
    host.getSourceFile = (f, lang, ...rest) =>
      f === fileName ? ts.createSourceFile(f, expanded, lang) : getSourceFile(f, lang, ...rest);
    const program = ts.createProgram([fileName], options, host);
    const messages = [
      ...(out.diagnostics ?? []).map((d: { message?: string }) => String(d.message)),
      ...ts
        .getPreEmitDiagnostics(program, program.getSourceFile(fileName))
        .map((d) => `TS${d.code}: ${ts.flattenDiagnosticMessageText(d.messageText, " ")}`),
    ];
    return { code: expanded, messages };
  };

  it("a guarded arm, then arms that cover: the last binding arm is the default", () => {
    const { code, messages } = strict(
      `
export function describe(r: Result<{ id: number }, ParseError>): string {
  match: switch (r) {
    case Ok(u) && u.id >= 100:
      return "big " + u.id;
    case Ok(u):
      return "user " + u.id;
    case Err(e):
      return "error " + e.kind;
  }
}
`,
      "bind"
    );
    expect(messages).toEqual([]);
    expect(code).toMatch(/default: \{\s*const e = r\.error;/);
  });

  it("a last case that binds nothing is the default, whatever the earlier tests narrow", () => {
    const { code, messages } = strict(
      `
type T = { kind: "a"; n: number } | { kind: "b" } | null;
export function f(t: T): string {
  match: switch (t) {
    case { kind: "a", n } && n > 5:
      return "big";
    case { kind: "a" }:
      return "a";
    case { kind: "b" }:
      return "b";
    case null:
      return "none";
  }
}
`,
      "nobind"
    );
    expect(messages).toEqual([]);
    expect(code).toMatch(/default: return "none";/);
  });

  it("nested extractors before a binding arm: the last arm keeps its test", () => {
    // `"value" in r && "value" in r.value` failing doesn't narrow `r`, so
    // `r.error` in a default wouldn't type-check: the case stays a case, and
    // TypeScript still sees a way out of the switch (a known gap, PEP-060).
    const { code, messages } = strict(
      `
export function nested(r: Result<Result<number, string>, string>): string {
  match: switch (r) {
    case Ok(Ok(v)):
      return "ok " + v;
    case Ok(Err(e)):
      return "inner " + e;
    case Err(e):
      return "outer " + e;
  }
}
`,
      "nested"
    );
    expect(code).not.toMatch(/default:/);
    expect(messages).toEqual([expect.stringMatching(/^TS2366/)]);
  });
});
