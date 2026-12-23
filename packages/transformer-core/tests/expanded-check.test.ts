/**
 * PEP-060 item 3 W1: the expanded-program check's policy, one rule at a time.
 *
 * Each test builds program A over a small source file and hands the checker
 * an "expansion" written by hand: the expanded text, a source map from it
 * back to A's text (token offsets), and the macro output spans
 * (origin-tags.ts) the transformer would record. That pins the policy
 * independently of any one macro; the CLI tests run it end to end.
 */

import { describe, it, expect } from "vitest";
import * as ts from "typescript";
import type { RawSourceMap } from "@typesugar/core";
import {
  checkExpandedProgram,
  type CheckExpandedProgramParams,
  type ExpandedCheckFile,
} from "../src/expanded-check.js";
import type { OriginSpan } from "../src/origin-tags.js";

const FILE = "/p/a.ts";
const OPTIONS: ts.CompilerOptions = {
  target: ts.ScriptTarget.ES2022,
  module: ts.ModuleKind.ESNext,
  moduleResolution: ts.ModuleResolutionKind.Bundler,
  strict: true,
  skipLibCheck: true,
  types: [],
};

const VLQ = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
function vlq(value: number): string {
  let v = value < 0 ? (-value << 1) | 1 : value << 1;
  let out = "";
  do {
    let digit = v & 31;
    v >>>= 5;
    if (v > 0) digit |= 32;
    out += VLQ[digit];
  } while (v > 0);
  return out;
}

function lineCol(text: string, pos: number): [number, number] {
  const before = text.slice(0, pos);
  const line = before.split("\n").length - 1;
  return [line, pos - (before.lastIndexOf("\n") + 1)];
}

/** A source map from `pairs` of (offset in `gen`, offset in `orig`). */
function sourceMap(gen: string, orig: string, pairs: Array<[number, number]>): RawSourceMap {
  const sorted = [...pairs].sort((a, b) => a[0] - b[0]);
  let mappings = "";
  let line = 0;
  let prevCol = 0;
  let prevOrigLine = 0;
  let prevOrigCol = 0;
  for (const [g, o] of sorted) {
    const [gl, gc] = lineCol(gen, g);
    const [ol, oc] = lineCol(orig, o);
    while (line < gl) {
      mappings += ";";
      line++;
      prevCol = 0;
    }
    if (mappings.length > 0 && !mappings.endsWith(";")) mappings += ",";
    mappings += vlq(gc - prevCol) + vlq(0) + vlq(ol - prevOrigLine) + vlq(oc - prevOrigCol);
    prevCol = gc;
    prevOrigLine = ol;
    prevOrigCol = oc;
  }
  return { version: 3, sources: [FILE], names: [], mappings, file: FILE } as RawSourceMap;
}

/** Each occurrence of `token` in `gen` (in order) mapped to the same occurrence in `orig`. */
function same(gen: string, orig: string, ...tokens: string[]): Array<[number, number]> {
  const out: Array<[number, number]> = [];
  for (const t of tokens) {
    let g = gen.indexOf(t);
    let o = orig.indexOf(t);
    while (g >= 0 && o >= 0) {
      out.push([g, o]);
      g = gen.indexOf(t, g + t.length);
      o = orig.indexOf(t, o + t.length);
    }
  }
  return out;
}

function hostFor(files: Record<string, string>): ts.CompilerHost {
  const host = ts.createCompilerHost(OPTIONS);
  const readFile = host.readFile.bind(host);
  const fileExists = host.fileExists.bind(host);
  const getSourceFile = host.getSourceFile.bind(host);
  host.readFile = (f) => files[f] ?? readFile(f);
  host.fileExists = (f) => f in files || fileExists(f);
  host.directoryExists = (d) => d === "/p" || ts.sys.directoryExists(d);
  host.getSourceFile = (f, v, onError, create) =>
    f in files ? ts.createSourceFile(f, files[f], v, true) : getSourceFile(f, v, onError, create);
  return host;
}

interface Run {
  a: string;
  b: string;
  pairs: Array<[number, number]>;
  origins?: OriginSpan[];
  options?: ts.CompilerOptions;
  extra?: Partial<CheckExpandedProgramParams>;
  /** Other files of the program. */
  files?: Record<string, string>;
}

function run(r: Run) {
  const options = { ...OPTIONS, ...r.options };
  const host = hostFor({ ...r.files, [FILE]: r.a });
  const program = ts.createProgram([FILE], options, host);
  const entry: ExpandedCheckFile = {
    text: r.b,
    map: () => sourceMap(r.b, r.a, r.pairs),
    origins: () => r.origins ?? [],
  };
  const result = checkExpandedProgram({
    program,
    host,
    options,
    expanded: new Map([[FILE, entry]]),
    ...r.extra,
  });
  const at = (d: ts.Diagnostic) =>
    `TS${d.code}@${d.file && d.start !== undefined ? d.file.text.slice(d.start, d.start + (d.length ?? 0)) : "-"}`;
  return {
    result,
    reported: result.diagnostics.map(at),
    dropped: result.dropped.map((x) => `${x.reason}:${at(x.diagnostic)}`),
    program,
  };
}

/** The origin span of `invocation` in `a`, whose output is `output` in `b`. */
function origin(a: string, invocation: string, b: string, output: string): OriginSpan {
  const start = a.indexOf(invocation);
  const genStart = b.indexOf(output);
  expect(start, invocation).toBeGreaterThanOrEqual(0);
  expect(genStart, output).toBeGreaterThanOrEqual(0);
  return {
    start,
    end: start + invocation.length,
    macro: "mac",
    genStart,
    genEnd: genStart + output.length,
  };
}

const DECL = "declare function mac(n: unknown): number;\n";

describe("checkExpandedProgram: policy 2, generated code", () => {
  const a = DECL + "export const v = mac(1);\n";
  const out = '(() => { const q: number = "gen"; return 0; })()';
  const b = DECL + `export const v = ${out};\n`;

  it("an error only in a macro's output is reported at the invocation, as generated", () => {
    const { result, reported } = run({
      a,
      b,
      pairs: same(b, a, "mac", "n:", "v ="),
      origins: [origin(a, "mac(1)", b, out)],
    });
    expect(reported).toEqual(["TS2322@mac"]);
    const [d] = result.diagnostics;
    expect(result.generated.has(d)).toBe(true);
    // The expanded snippet comes with it.
    expect(ts.flattenDiagnosticMessageText(d.relatedInformation![0].messageText, "")).toMatch(
      /In the expansion of 'mac'/
    );
  });

  it("an error on the user's own token inside the call is placed at that token", () => {
    const a2 = DECL + "declare const u: { name: string };\nexport const v = mac(u.zzz);\n";
    const b2 =
      DECL +
      "declare const u: { name: string };\nexport const v = wrap(u.zzz);\ndeclare function wrap(x: unknown): number;\n";
    const { result, reported } = run({
      a: a2,
      b: b2,
      pairs: same(b2, a2, "u.", "zzz", "v ="),
      origins: [origin(a2, "mac(u.zzz)", b2, "wrap(u.zzz)")],
    });
    expect(reported).toEqual(["TS2339@zzz"]);
    expect(result.generated.size).toBe(0);
  });

  it("a token a macro copied from outside the invocation counts as generated (placed at the call)", () => {
    const a3 = "function orig(n: number) { return n; }\nexport const r = orig(2);\n";
    const copy = "const __copy = (n: number) => n.nope;";
    const b3 = `function orig(n: number) { return n; }\n${copy}\nexport const r = __copy(2);\n`;
    // The copy's `n`s map to the original declaration's.
    const nInA = a3.indexOf("n:");
    const pairs: Array<[number, number]> = [
      ...same(b3, a3, "orig(n", "return n", "r ="),
      [b3.indexOf("(n:") + 1, nInA],
      [b3.indexOf("=> n") + 3, nInA],
      [b3.indexOf("__copy(2)") + 7, a3.indexOf("orig(2)") + 5],
    ];
    const { result, reported } = run({
      a: a3,
      b: b3,
      pairs,
      origins: [origin(a3, "orig(2)", b3, copy), origin(a3, "orig(2)", b3, "__copy(2)")],
    });
    expect(reported).toEqual(["TS2339@orig"]);
    expect(result.generated.size).toBe(1);
  });
});

describe("checkExpandedProgram: policy 3, cascades", () => {
  const a = DECL + "declare const u: { name: string };\nexport const v = mac(u.zzz);\n";
  const out = '(() => { const q: number = "gen"; return u.zzz.length; })()';
  const b = DECL + `declare const u: { name: string };\nexport const v = ${out};\n`;
  const macroError = (program: ts.Program): ts.Diagnostic => {
    const sf = program.getSourceFile(FILE)!;
    return {
      category: ts.DiagnosticCategory.Error,
      code: 9999,
      file: sf,
      start: a.indexOf("mac(u.zzz)"),
      length: 3,
      messageText: "mac failed",
    };
  };

  it("drops a generated error inside a call that reported its own, keeps the user's", () => {
    const host = hostFor({ [FILE]: a });
    const program = ts.createProgram([FILE], OPTIONS, host);
    const result = checkExpandedProgram({
      program,
      host,
      options: OPTIONS,
      expanded: new Map([
        [
          FILE,
          {
            text: b,
            map: () => sourceMap(b, a, same(b, a, "mac", "n:", "u:", "u.", "zzz", "v =")),
            origins: () => [origin(a, "mac(u.zzz)", b, out)],
          },
        ],
      ]),
      macroDiagnostics: [macroError(program)],
    });
    const codes = result.diagnostics.map((d) => d.code).sort();
    // The macro's error, and the user's misspelt `zzz` (on their own token).
    expect(codes).toEqual([2339, 9999]);
    expect(result.dropped.map((x) => `${x.reason}:${x.diagnostic.code}`)).toEqual(["cascade:2322"]);
  });
});

describe("checkExpandedProgram: policy 4, directives as written", () => {
  const a =
    "// @ts-expect-error\nexport const a: string = 1;\n// @ts-expect-error\nexport const b: string = 'ok';\n";
  // The expansion left the directives out of the printed text.
  const b = "export const a: string = 1;\nexport const b: string = 'ok';\n";

  it("applies them after mapping, and reports the unused one on the text as written", () => {
    const { result, reported, dropped } = run({
      a,
      b,
      pairs: same(b, a, "a:", "1;", "b:", "'ok'"),
    });
    expect(dropped).toEqual(["directive:TS2322@a"]);
    expect(reported).toEqual(["TS2578@// @ts-expect-error"]);
    // The second directive, the one over the line with no error.
    expect(result.diagnostics[0].start).toBe(a.lastIndexOf("// @ts-expect-error"));
  });
});

describe("checkExpandedProgram: policy 4, a directive the printer moved", () => {
  // The printer kept the comment but put the `else` on its own line, so in
  // B the directive sits over the wrong line.
  const a = "declare let v: string;\nif (v) v = 'x';\n// @ts-expect-error\nelse v = 1;\n";
  const b = "declare let v: string;\nif (v)\n    v = 'x';\n// @ts-expect-error\nelse\n    v = 1;\n";

  it("is applied where it was written, not where B has it", () => {
    const { reported, dropped } = run({
      a,
      b,
      pairs: same(b, a, "declare", "v:", "if", "v)", "v = 'x'", "// @ts", "else", "v = 1", "1;"),
    });
    expect(reported).toEqual([]);
    expect(dropped).toEqual(["directive:TS2322@v"]);
  });
});

describe("checkExpandedProgram: policy 5, unused bindings", () => {
  const a = DECL + "const keep = 1;\nexport const v = mac(keep);\n";
  const b = DECL + "const keep = 1;\nexport const v = 42;\n";

  it("drops B's unused-binding error for a binding the source as written uses", () => {
    const { reported, dropped } = run({
      a,
      b,
      pairs: same(b, a, "mac", "keep =", "v ="),
      origins: [origin(a, "mac(keep)", b, "42")],
      options: { noUnusedLocals: true },
    });
    expect(reported).toEqual([]);
    expect(dropped).toEqual(["unused-binding-used-as-written:TS6133@keep"]);
  });
});

describe("checkExpandedProgram: policy 5, an import a JSDoc @derive tag activates", () => {
  it("is used as written (F23), though nothing in B references it", () => {
    const a =
      'import { Eq } from "./eq";\n/** @derive(Eq) */\nexport interface T {\n  x: number;\n}\n';
    const b = a + "export namespace T {}\n";
    const { reported, dropped } = run({
      a,
      b,
      pairs: same(b, a, "import", "Eq", "T {", "x:"),
      options: { noUnusedLocals: true },
      files: { "/p/eq.ts": "export interface Eq<A> { equals(x: A, y: A): boolean }\n" },
    });
    expect(reported).toEqual([]);
    expect(dropped.map((x) => x.split(":")[0])).toEqual(["unused-binding-used-as-written"]);
  });

  it("an import no tag names is still unused", () => {
    const a =
      'import { Eq } from "./eq";\n/** @derive(Ord) */\nexport interface T {\n  x: number;\n}\n';
    const { reported } = run({
      a,
      b: a,
      pairs: same(a, a, "import", "Eq", "T {", "x:"),
      options: { noUnusedLocals: true },
      files: { "/p/eq.ts": "export interface Eq<A> { equals(x: A, y: A): boolean }\n" },
    });
    expect(reported.map((r) => r.split("@")[0])).toEqual(["TS6133"]);
  });
});

describe("checkExpandedProgram: policy 2, a binding the expansion made", () => {
  it("is placed at the user's name in the pattern near the case label it came from", () => {
    const a =
      DECL +
      'declare const s: { kind: "a"; h: number };\nexport const v = mac({ kind: "a", h });\n';
    const out = '(() => { switch (s.kind) { case "a": { const h = s.h; return 0; } } })()';
    const b = DECL + `declare const s: { kind: "a"; h: number };\nexport const v = ${out};\n`;
    const pairs: Array<[number, number]> = [
      ...same(b, a, "mac", "n:", "s:", "v ="),
      [b.indexOf('"a": {'), a.indexOf('"a", h')],
    ];
    const { result, reported } = run({
      a,
      b,
      pairs,
      origins: [origin(a, 'mac({ kind: "a", h })', b, out)],
      options: { noUnusedLocals: true },
    });
    expect(reported).toEqual(["TS6133@h"]);
    expect(result.diagnostics[0].start).toBe(a.indexOf("h })"));
    expect(result.generated.size).toBe(0);
  });
});

describe("checkExpandedProgram: policy 8, a decorator the printer drops", () => {
  const a =
    "declare function deco(t: unknown): void;\n@deco\nexport interface I {\n  x: number;\n}\n";
  const b = "declare function deco(t: unknown): void;\nexport interface I {\n  x: number;\n}\n";

  it("gets A's error, without the rules", () => {
    let filtered = 0;
    const { reported } = run({
      a,
      b,
      pairs: same(b, a, "declare", "deco(", "t:", "export", "I {", "x:"),
      extra: {
        filterDiscarded: (ds) => {
          filtered += ds.length;
          return [];
        },
      },
    });
    expect(reported).toEqual(["TS1206@@"]);
    expect(filtered).toBe(0);
  });

  it("is the macro's inside its invocation", () => {
    const { reported } = run({
      a,
      b,
      pairs: same(b, a, "declare", "deco(", "t:", "export", "I {", "x:"),
      origins: [
        {
          start: a.indexOf("@deco"),
          end: a.indexOf("}\n", a.indexOf("@deco")) + 1,
          macro: "deco",
          genStart: b.indexOf("export interface"),
          genEnd: b.length - 1,
        },
      ],
    });
    expect(reported).toEqual([]);
  });
});

describe("checkExpandedProgram: policy 6, syntax errors", () => {
  it("a file with a syntax error in A gets A's error and none of B's", () => {
    const a = "export const x: string = 1;\nexport const y = (;\n";
    const b = "export const x: string = 1;\nexport const y = 0;\n";
    const { reported, dropped } = run({ a, b, pairs: same(b, a, "x:", "1;", "y =") });
    expect(reported).toEqual(["TS1109@;"]);
    expect(dropped).toEqual(["syntax-error-in-file:TS2322@x"]);
  });
});

describe("checkExpandedProgram: policy 7, duplicates", () => {
  it("two B errors at the same mapped place are one", () => {
    const a =
      "declare const u: { name: string };\nexport const z = twice(u.zzz);\ndeclare function twice(x: unknown): unknown;\n";
    const b =
      "declare const u: { name: string };\nexport const z = [u.zzz, u.zzz];\ndeclare function twice(x: unknown): unknown;\n";
    const zzz = a.indexOf("zzz");
    const pairs: Array<[number, number]> = [
      ...same(b, a, "u:", "z =", "twice(x"),
      [b.indexOf("zzz"), zzz],
      [b.lastIndexOf("zzz"), zzz],
    ];
    const { reported, dropped } = run({ a, b, pairs });
    expect(reported).toEqual(["TS2339@zzz"]);
    expect(dropped).toEqual(["duplicate:TS2339@zzz"]);
  });
});

describe("checkExpandedProgram: policy 7 keeps distinct errors at one place", () => {
  it("two different errors placed at the same invocation are both reported", () => {
    const a = DECL + "export const v = mac(1);\n";
    const out = '(() => { const p: number = "a"; const q: boolean = 2; return 0; })()';
    const b = DECL + `export const v = ${out};\n`;
    const { result, dropped } = run({
      a,
      b,
      pairs: same(b, a, "mac", "n:", "v ="),
      origins: [origin(a, "mac(1)", b, out)],
    });
    expect(result.diagnostics.map((d) => d.code).sort()).toEqual([2322, 2322]);
    expect(dropped).toEqual([]);
    expect(result.unaccounted).toEqual([]);
  });
});

describe("checkExpandedProgram: policy 8, discarded code", () => {
  it("a directive over discarded code A finds an error in counts as used", () => {
    const a =
      DECL +
      "declare const u: { name: string };\n// @ts-expect-error\nexport const v = mac(u.zzz);\n";
    const b =
      DECL + "declare const u: { name: string };\n// @ts-expect-error\nexport const v = 42;\n";
    const { reported } = run({
      a,
      b,
      pairs: same(b, a, "mac", "n:", "u:", "// @ts", "v ="),
      origins: [origin(a, "mac(u.zzz)", b, "42")],
    });
    expect(reported).toEqual([]);
  });

  it("reports A's errors in an argument the macro dropped, through the filter", () => {
    const a = DECL + "declare const u: { name: string };\nexport const v = mac(u.zzz);\n";
    const b = DECL + "declare const u: { name: string };\nexport const v = 42;\n";
    const filtered: number[] = [];
    const { reported } = run({
      a,
      b,
      pairs: same(b, a, "mac", "n:", "u:", "v ="),
      origins: [origin(a, "mac(u.zzz)", b, "42")],
      extra: {
        filterDiscarded: (ds) => {
          filtered.push(...ds.map((d) => d.code));
          return ds;
        },
      },
    });
    expect(reported).toEqual(["TS2339@zzz"]);
    expect(filtered).toEqual([2339]);
  });

  it("is off when the caller reports all of A itself", () => {
    const a = DECL + "declare const u: { name: string };\nexport const v = mac(u.zzz);\n";
    const b = DECL + "declare const u: { name: string };\nexport const v = 42;\n";
    const { reported } = run({
      a,
      b,
      pairs: same(b, a, "mac", "n:", "u:", "v ="),
      origins: [origin(a, "mac(u.zzz)", b, "42")],
      extra: { checkDiscarded: false },
    });
    expect(reported).toEqual([]);
  });
});

describe("checkExpandedProgram: policy 9, erasableSyntaxOnly", () => {
  const options = { erasableSyntaxOnly: true };
  const types = "export interface User {\n  name: string;\n}\n";
  const companion = "export namespace User {\n  export const eq = 1;\n}\n";

  it("accepts a namespace that a macro generates, beside or inside the user's types", () => {
    for (const [a, b] of [
      [types, types + companion],
      [`namespace Types {\n${types}}\n`, `namespace Types {\n${types}${companion}}\n`],
    ]) {
      const pairs = same(b, a, "Types", "interface", "User {", "name");
      // The companion's name is the interface's own node.
      pairs.push([b.indexOf("User {", b.indexOf("namespace User")), a.indexOf("User {")]);
      const { reported, dropped } = run({ a, b, pairs, options });
      expect(reported).toEqual([]);
      expect(new Set(dropped)).toEqual(new Set(dropped.filter((d) => d.startsWith("generated-"))));
      expect(dropped.length).toBeGreaterThan(0);
    }
  });

  it("reports what the user wrote, in a file that a macro changed", () => {
    const own =
      "enum Colour {\n  Red,\n}\nnamespace Util {\n  export const one = 1;\n}\n" +
      "class Pixel {\n  constructor(public x: number) {}\n}\nconst n = <number>Colour.Red;\n" +
      "export { Util, Pixel, n };\n";
    const { reported } = run({
      a: own + types,
      b: own + types + companion,
      pairs: same(own + types + companion, own + types, "Colour {", "Util {", "public", "<number>"),
      options,
    });
    expect(reported.sort()).toEqual(
      ["TS1294@<number>", "TS1294@Colour", "TS1294@Util", "TS1294@public x: number"].sort()
    );
  });

  it("isn't judged in the expanded text itself, where nothing says what was written", () => {
    const { reported } = run({
      a: types,
      b: types + companion,
      pairs: [],
      options,
      extra: { mapPositions: false },
    });
    expect(reported).toEqual([]);
  });
});

describe("checkExpandedProgram: policy 1, one map through the preprocessing layers", () => {
  it("an error in a file the macros left alone lands where it was written", () => {
    // A's text has a line the preprocessor added (as the HKT rewrite adds
    // an import); the text as written doesn't.
    const prefix = "type __Added = 1;\n";
    const written = "export const s: string = 1;\n";
    const a = prefix + written;
    const host = hostFor({ [FILE]: a });
    const program = ts.createProgram([FILE], OPTIONS, host);
    const result = checkExpandedProgram({
      program,
      host,
      options: OPTIONS,
      expanded: new Map(),
      written: () => ({
        text: written,
        layers: [{ toOriginal: (p) => (p >= prefix.length ? p - prefix.length : null) }],
      }),
    });
    expect(result.diagnostics.map((d) => d.code)).toEqual([2322]);
    const [d] = result.diagnostics;
    expect(d.file!.text).toBe(written);
    expect(d.file!.getLineAndCharacterOfPosition(d.start!)).toEqual({ line: 0, character: 13 });
  });
});
