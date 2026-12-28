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
  mapsTo?: ExpandedCheckFile["mapsTo"];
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
    mapsTo: r.mapsTo,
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

const macroError = (file: ts.SourceFile, start: number, length: number): ts.Diagnostic => ({
  category: ts.DiagnosticCategory.Error,
  code: 9101,
  file,
  start,
  length,
  messageText: "no",
});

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
      macroDiagnostics: [macroError(program.getSourceFile(FILE)!, a.indexOf("mac(u.zzz)"), 3)],
    });
    const codes = result.diagnostics.map((d) => d.code).sort();
    // The macro's error, and the user's misspelt `zzz` (on their own token).
    expect(codes).toEqual([2339, 9101]);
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

describe("checkExpandedProgram: policy 4, what a macro's error used and said", () => {
  // The macro's error is over the second directive, and the expansion has none.
  const a = `${DECL}// @ts-expect-error\nexport const v = 1;\n// @ts-expect-error\nexport const w = mac(1);\n`;
  const b = `${DECL}export const v = 1;\nexport const w = 42;\n`;

  it("is used, and all of it is left to the source check where there is one", () => {
    const file = ts.createSourceFile(FILE, a, ts.ScriptTarget.ES2022, true);
    const reportedWith = (extra: Partial<CheckExpandedProgramParams>) =>
      run({
        a,
        b,
        pairs: same(b, a, "mac", "v =", "w ="),
        extra: {
          usedDirectives: () => [a.lastIndexOf("// @ts")],
          macroDiagnostics: [macroError(file, a.indexOf("mac(1)"), 6)],
          ...extra,
        },
      }).result.diagnostics.map((d) => [d.code, d.start]);
    const unused = [2578, a.indexOf("// @ts")];
    expect(reportedWith({})).toEqual([[9101, a.indexOf("mac(1)")], unused]);
    expect(reportedWith({ keepAtProgramPosition: () => true })).toEqual([]);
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

  it("keeps it where the source as written only writes the variable, or names it in itself", () => {
    const a = `${DECL}
const read = 1;
let written = 1, element = 1, property = 1, loop = 1;
let taken = 1;
let last = 1;
function itself(): void { itself(); }
interface List { next?: List }
namespace Own { export const own = () => Own; }
written = 2; [element = 0] = [1]; ({ property } = { property: 1 });
for (loop of [1]) mac(taken = last++);
export const v = mac(read);
`;
    const b = a.replace("mac(read)", "42").replace("mac(taken = last++)", "42");
    const names = "read =|written =|element =|property =|loop =|taken =|last =|itself|List|Own";
    const { reported, dropped } = run({
      a,
      b,
      pairs: same(b, a, ...names.split("|")),
      options: { noUnusedLocals: true },
    });
    expect(reported).toEqual([
      "TS6199@let written = 1, element = 1, property = 1, loop = 1",
      "TS6133@taken",
      "TS6133@itself",
      "TS6196@List",
      "TS6133@Own",
    ]);
    expect(dropped).toEqual([
      "unused-binding-used-as-written:TS6133@read",
      "unused-binding-used-as-written:TS6133@last",
    ]);
  });

  it.each<[string, string, ts.CompilerOptions]>([
    ["variable", "let last = 1;\nlast = 2;\nexport {};\n", { noUnusedLocals: true }],
    [
      "parameter",
      "export function f(last: number): void {\n  last = 2;\n}\n",
      { noUnusedParameters: true },
    ],
  ])(
    "keeps it for a %s whose symbol a macro asked for, in a file that no macro changed",
    (_, a, option) => {
      const options = { ...OPTIONS, ...option };
      const host = hostFor({ [FILE]: a });
      const program = ts.createProgram([FILE], options, host);
      const askForSymbols = (node: ts.Node): void => {
        if (ts.isIdentifier(node)) program.getTypeChecker().getSymbolAtLocation(node);
        ts.forEachChild(node, askForSymbols);
      };
      askForSymbols(program.getSourceFile(FILE)!);
      const { diagnostics } = checkExpandedProgram({ program, host, options, expanded: new Map() });
      expect(diagnostics.map((d) => [d.code, d.start])).toEqual([[6133, a.indexOf("last")]]);
    }
  );

  it("names those of several that the source as written doesn't use", () => {
    const a = `${DECL}
import { type T, u, v as w } from "./b";
import type { T1, T2 } from "./b";
const used = 1, left = (x: number) => x, [{ inner }] = [{ inner: 1 }];
const all = 1, both = 2;
const none = (x: number) => x, neither = 2;
const { p, q } = { p: 1, q: 2 };
export function f<A, B>(): void { mac(null! as A); }
export const x = mac([u + used + all, { both, p }, 0 as T1]);
`;
    const b = a.replace("mac(null! as A)", "42").replace(/= mac\(.*\)/, "= 42");
    const { reported, dropped } = run({
      a,
      b,
      pairs: same(b, a, ..."import|const|{ p, q }|inner|<A".split("|")),
      options: { noUnusedLocals: true, noUnusedParameters: true },
      files: {
        "/p/b.ts":
          "export type T = 1; export type T1 = 1; export type T2 = 1; export const u = 1, v = 2;\n",
      },
    });
    expect(reported).toEqual([
      ...["T", "w"].map((name) => `TS6133@${name}`),
      "TS6196@T2",
      ...["left", "{ inner }"].map((name) => `TS6133@${name}`),
      "TS6199@const none = (x: number) => x, neither = 2;",
      ...["q", "B"].map((name) => `TS6133@${name}`),
    ]);
    expect(dropped).toEqual([
      "unused-binding-used-as-written:TS6133@used",
      "unused-binding-used-as-written:TS6199@const all = 1, both = 2;",
    ]);
  });

  it("drops it for a function or constant that a macro declares", () => {
    const a = 'type Shape = { kind: "Circle" };\nexport const shape: Shape = { kind: "Circle" };\n';
    const own = "function unused() {}\nfunction moved() {}\n";
    const b = a + `function Circle() {}\nconst makeCircle = 1;\n${own}`;
    const { reported, dropped } = run({
      a: a + own,
      b,
      pairs: [
        ...same(b, a, "Shape =", "kind:", "shape:"),
        [b.indexOf("Circle()"), a.indexOf('"Circle"')],
        [b.indexOf("makeCircle"), 0],
        [b.indexOf("unused"), a.length + "function ".length],
        [b.indexOf("function moved"), a.length + own.indexOf("function moved")],
        [b.indexOf("moved"), 0],
      ],
      options: { noUnusedLocals: true },
    });
    // Not one that the source binds, though the map has another name in its place.
    expect(reported).toEqual(["TS6133@unused", "TS6133@type"]);
    expect(dropped.map((d) => d.split("@")[0])).toEqual([
      "unused-binding-of-a-macro:TS6133",
      "unused-binding-of-a-macro:TS6133",
    ]);
  });
});

describe("checkExpandedProgram: policy 5, an import that a macro added", () => {
  const files = { "/p/lib.ts": "export const used = 1;\nexport const helper = 1;\n" };
  const options = { noUnusedLocals: true };
  const lines = (...text: string[]) => text.join("\n") + "\n";
  const own = 'import { used } from "./lib";';
  const added = 'import { helper } from "./lib";';
  const call = "export const v = mac(0);";

  it.each(["program", "written"] as const)("is no error, with a map to the %s", (mapsTo) => {
    const { reported, dropped } = run({
      a: lines(own, DECL, call, "export const w = used;"),
      b: lines(own, added, DECL, call, "export const w = used;"),
      // The printer maps an added line to the end of the one before it.
      pairs: [[own.length + 1 + "import { ".length, own.length - 1]],
      mapsTo,
      options,
      files,
    });
    expect(reported).toEqual([]);
    expect(dropped.map((x) => x.split(":")[0])).toEqual(["unused-binding-of-a-macro"]);
  });

  it("the user's own import that nothing uses is still one", () => {
    const a = lines(own, DECL, call);
    const { reported } = run({
      a,
      b: lines(own, added, DECL, call),
      pairs: same(own, a, "import", "used"),
      options,
      files,
    });
    expect(reported.map((r) => r.split("@")[0])).toEqual(["TS6133"]);
  });

  it("the user's own import whose use a macro removed is none, as before", () => {
    const a = lines(own, DECL, "export const v = mac(used);");
    const { reported, dropped } = run({
      a,
      b: lines(own, DECL, "export const v = 0;"),
      pairs: same(own, a, "import", "used"),
      options,
      files,
    });
    expect(reported).toEqual([]);
    expect(dropped.map((x) => x.split(":")[0])).toEqual(["unused-binding-used-as-written"]);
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

  it("is used where the derive failed, which leaves the file as it was, and only there", () => {
    const a =
      'import { Eq } from "./eq";\nimport { Ord } from "./eq";\n/** @derive(Eq) */\nexport interface T {}\n';
    const options = { ...OPTIONS, noUnusedLocals: true };
    const eq = "export interface Eq<A> { equals(x: A, y: A): boolean }\nexport type Ord = 1;\n";
    const host = hostFor({ [FILE]: a, "/p/eq.ts": eq });
    const program = ts.createProgram([FILE], options, host);
    const unused = (macroDiagnostics: ts.Diagnostic[]) =>
      checkExpandedProgram({ program, host, options, expanded: new Map(), macroDiagnostics })
        .diagnostics.filter((d) => d.code === 6133)
        .map((d) => d.start);
    const [first, second] = [0, a.lastIndexOf("import")];
    const failed = macroError(program.getSourceFile(FILE)!, a.indexOf("@derive"), 11);
    expect(unused([])).toEqual([first, second]);
    expect(unused([failed])).toEqual([second]);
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

  it("is off when the caller reports on A itself", () => {
    const a = DECL + "declare const u: { name: string };\nexport const v = mac(u.zzz);\n";
    const b = DECL + "declare const u: { name: string };\nexport const v = 42;\n";
    const { reported } = run({
      a,
      b,
      pairs: same(b, a, "mac", "n:", "u:", "v ="),
      origins: [origin(a, "mac(u.zzz)", b, "42")],
      extra: { keepAtProgramPosition: () => true },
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
      const { reported, dropped } = run({ a, b, pairs: [], options });
      expect(reported).toEqual([]);
      expect(dropped).toContain("read-from-the-source:TS1294@User");
    }
  });

  const everything = `
import fs = require("node:fs");
import Alias = Values.Inner;
export enum Plain { A }
export const enum Constant { A }
declare enum Ambient { A }
declare namespace AmbientSpace { enum Inner { A } namespace Values { const x: number } }
declare global { enum InGlobal { A } }
export namespace Values { export namespace Inner { export const x = 1; } }
export namespace Dotted.Path { export const x = 1; }
export namespace Types { export interface T {} type U = string; }
export namespace TypesAndAlias { import P = Values.Inner; export type U = typeof P; }
export namespace OnlyConstEnum { export const enum E { A } }
export namespace Merged { export type T = 1; }
export namespace Merged { export const x = 1; }
export class Box {
  constructor(
    /** Documented. */ public a: number,
    readonly b = <number>1,
    c?: string
  ) {}
}
export const cast = (x: unknown) => { return <string>/* why */ <any>x; };
export const generic = <T>(x: T) => [x as unknown, x!, x satisfies unknown];
`;
  it.each<ts.CompilerOptions>([
    { module: ts.ModuleKind.CommonJS },
    { module: ts.ModuleKind.CommonJS, isolatedModules: true },
    { module: ts.ModuleKind.CommonJS, preserveConstEnums: true },
  ])("reports what TypeScript reports for the source, whatever the map says: %j", (given) => {
    for (const a of [everything, "class C {}\nexport = C;\n"]) {
      // Every token of the expansion is mapped to one place.
      const b = `const generated = 1;\n${a}namespace User { export const eq = 1; }\n`;
      const pairs = [...b.matchAll(/\w+/g)].map((m): [number, number] => [m.index, 0]);
      const { result } = run({ a, b, pairs, options: { ...options, ...given } });
      const program = ts.createProgram(
        [FILE],
        { ...OPTIONS, ...options, ...given },
        hostFor({ [FILE]: a })
      );
      const spans = (ds: readonly ts.Diagnostic[]) =>
        ds
          .filter((d) => d.code === 1294)
          .map((d) => `${d.start}+${d.length}: ${a.slice(d.start, d.start! + d.length!)}`)
          .sort();
      const expected = program.getSemanticDiagnostics(program.getSourceFile(FILE));
      expect(spans(expected).length).toBeGreaterThan(0);
      expect(spans(result.diagnostics)).toEqual(spans(expected));
    }
  });

  it("reports what the host found where the text as written has it", () => {
    const { reported } = run({
      a: types,
      b: types + companion,
      pairs: [],
      options,
      extra: { unerasable: () => [{ start: types.indexOf("name"), length: 4 }] },
    });
    expect(reported).toEqual(["TS1294@name"]);
  });

  it("reports nothing with `noCheck`, as TypeScript", () => {
    const a = "export enum Colour { Red }\n" + types;
    const given = { a, b: a + companion, pairs: [], options: { ...options, noCheck: true } };
    expect(run(given).reported).toEqual([]);
  });

  it("applies the directives and `@ts-nocheck` of the source", () => {
    const own = "// @ts-expect-error erased by our build\nexport enum Colour { Red }\n";
    for (const [a, expected] of [
      [own, []],
      [own + "export enum Size { Big }\n", ["TS1294@Size"]],
      ["// @ts-nocheck\nexport enum Colour { Red }\n", []],
    ] as const) {
      const b = "// @ts-expect-error\n\n" + a.replace(/^\/\/ @ts-expect.*/, "") + types + companion;
      expect(run({ a: a + types, b, pairs: [], options }).reported).toEqual(expected);
    }
  });

  it("is about the expanded text where that is what is checked", () => {
    const { reported } = run({
      a: types,
      b: types + companion,
      pairs: [],
      options,
      extra: { mapPositions: false },
    });
    expect(reported).toEqual(["TS1294@User"]);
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
