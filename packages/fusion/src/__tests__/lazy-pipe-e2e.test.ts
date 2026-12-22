/**
 * End-to-end tests for `defineLazyPipe` (PEP-068): a library's `pipe` compiled
 * into one loop must behave exactly like the library's runtime `pipe`.
 *
 * The library is `fixtures/fakeremeda`, which reproduces remeda 2.60's lazy
 * pipe protocol. Each case is run twice: as written (the fixture's runtime
 * `pipe`) and as typesugar expands it; the results and the log of callback
 * calls must be identical. A case that must NOT be compiled asserts that the
 * expansion left the `pipe(` call in place.
 */
import { describe, it, expect, beforeAll } from "vitest";
import * as path from "path";
import * as ts from "typescript";
import "../macros.js";
import { defineLazyPipe } from "../lazy-pipe.js";
import * as fake from "./fixtures/fakeremeda/index.js";
// @ts-ignore -- the transformer is not a dependency of this package; load its built pipeline directly
import { transformCode } from "../../../transformer/dist/pipeline.js";
import { strictExpanded } from "./strict-expanded.js";

const FILE = path.resolve(__dirname, "__lazy_pipe_input.ts");
const HEADER = `import { pipe, map, filter, take, find, first, identity } from "./fixtures/fakeremeda/index";\nexport const log: string[] = [];\n`;

beforeAll(() => {
  defineLazyPipe({
    module: "fakeremeda",
    pipe: "pipe",
    steps: { map: "map", filter: "filter", take: "take", find: "find", first: "first" },
    semantics: "remeda",
  });
});

function execute(code: string): Record<string, any> {
  const js = ts.transpileModule(code, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText;
  const mod = { exports: {} as Record<string, any> };
  const req = (id: string) => {
    if (id === "./fixtures/fakeremeda/index") return fake;
    throw new Error("unexpected require: " + id);
  };
  new Function("require", "module", "exports", js)(req, mod, mod.exports);
  return mod.exports;
}

function show(v: unknown): string {
  if (v === undefined) return "undefined";
  if (Array.isArray(v)) {
    const parts: string[] = [];
    for (let i = 0; i < v.length; i++) parts.push(i in v ? show(v[i]) : "<hole>");
    return `[${parts.join(", ")}]`;
  }
  return JSON.stringify(v) ?? String(v);
}

function outcome(code: string): { r: string; log: string } {
  try {
    const out = execute(code);
    return { r: show(out.r), log: out.log.join("; ") };
  } catch (e) {
    return { r: `throws ${String(e)}`, log: "" };
  }
}

/** Expand `body`, and check the compiled code behaves like the runtime pipe. */
function same(body: string, { compiled = true }: { compiled?: boolean } = {}) {
  const src = HEADER + body;
  const expanded = transformCode(src, { fileName: FILE }).code as string;
  if (compiled) expect(expanded).not.toMatch(/\bpipe\(/);
  else expect(expanded).toMatch(/\bpipe\(/);
  const want = outcome(src);
  const got = outcome(expanded);
  expect(got).toEqual(want);
  return { expanded, want };
}

describe("defineLazyPipe: fused runs behave like the runtime pipe", () => {
  it("map, filter, take(2): the mapper runs 3 times", () => {
    const { want } = same(`
export const r = pipe([1, 2, 3, 4, 5], map((x: number) => { log.push("map " + x); return x; }), filter((x: number) => x % 2 === 1), take(2));
`);
    expect(want).toEqual({ r: "[1, 3]", log: "map 1; map 2; map 3" });
  });

  it("two takes", () => {
    same(`
export const r = pipe([1, 2, 3, 4, 5, 6, 7], map((x: number) => { log.push("a " + x); return x; }), take(4), map((x: number) => { log.push("b " + x); return x; }), take(2));
`);
  });

  it("each step counts its own index and gets the items that reached it", () => {
    const { want } = same(`
export const r = pipe(
  [1, 2, 3, 4, 5],
  map((x: number, i: number, d: readonly number[]) => { log.push("m1 " + x + " i" + i + " [" + d.join() + "]"); return x; }),
  filter((x: number) => x % 2 === 1),
  map((x: number, i: number, d: readonly number[]) => { log.push("m2 " + x + " i" + i + " [" + d.join() + "]"); return x; }),
  take(5),
);
`);
    expect(want.log).toContain("m2 3 i1 [1,3]");
  });

  it("take(2.5), take(0), take(-1), take(NaN), take(Infinity)", () => {
    for (const n of ["2.5", "0", "-1", "Number.NaN", "Infinity"]) {
      same(`
export const r = pipe([1, 2, 3], map((x: number) => { log.push("map " + x); return x; }), take(${n}));
`);
    }
  });

  it("find and first return undefined when nothing is left", () => {
    same(`
export const r = [
  pipe([1, 2, 3], map((x: number) => x * 2), find((x: number) => x > 6)),
  pipe([1, 2, 3], map((x: number) => x * 10), filter(() => false), first()),
  pipe([1, 2, 3], map((x: number) => x * 10), first()),
];
`);
  });

  it("a reducing step followed by more steps", () => {
    same(`
export const r = pipe([[1, 2], [3]], map((x: number[]) => x), first(), map((x: number) => x * 10));
`);
  });

  it("a Set as input", () => {
    same(`
export const r = pipe(new Set([1, 2, 3, 4]), map((x: number) => { log.push("map " + x); return x; }), take(2));
`);
  });

  it("a const-bound callback", () => {
    same(`
const double = (x: number) => { log.push("d " + x); return x * 2; };
function odd(x: number) { return x % 2 === 1; }
export const r = pipe([1, 2, 3, 4, 5], filter(odd), map(double), take(2));
`);
  });
});

describe("defineLazyPipe: pipe's runtime Array.isArray decisions are kept (types can lie)", () => {
  it("a generator typed as an array, nothing can stop early", () => {
    same(`
function* upTo(n: number) { for (let i = 1; i <= n; i++) yield i; }
const input = (): readonly number[] => upTo(4) as unknown as readonly number[];
export const r = pipe(input(), map((x: number, i: number, d: readonly number[]) => { log.push(x + " " + i + " [" + d.join() + "]"); return x; }), filter((x: number) => x > 1));
`);
  });

  it("a lone step on an iterator: a one-step item-by-item run", () => {
    same(`
export const r = [
  pipe([0, 1, 2, 3].values() as unknown as number[], filter((x: number, i: number) => { log.push("f " + x + " " + i); return x % 2 === 0; })),
  pipe([5, 6, 7].values() as unknown as number[], find((x: number) => x > 5)),
];
`);
  });

  it("a lone take(0) on an iterator stops pulling after one item", () => {
    const { want } = same(`
const it = [1, 2, 3].values();
pipe(it as unknown as number[], take(0));
export const r = [...it];
`);
    expect(want.r).toBe("[2, 3]");
  });

  it("an input whose array-ness the checker can't tell", () => {
    same(`
const xs: number[] | Set<number> = Math.random() > 2 ? new Set([9]) : [1, 2];
export const r = pipe(xs as number[], map((x: number) => x), take(1));
`);
  });

  it("the input grows while a fused run reads it", () => {
    same(`
const xs = [1, 2, 3];
export const r = pipe(xs, map((x: number) => { if (x === 1) xs.push(4); return x; }), take(10));
`);
  });
});

describe("defineLazyPipe: runs pipe would not fuse keep their step-by-step order", () => {
  it("nothing can stop early: one whole step at a time", () => {
    const { want, expanded } = same(`
export const r = pipe([1, 2, 3], map((x: number) => { log.push("map " + x); return x; }), filter((x: number) => { log.push("filter " + x); return true; }));
`);
    expect(want.log).toBe("map 1; map 2; map 3; filter 1; filter 2; filter 3");
    // pipe decides at runtime; the compiled code keeps the same check.
    expect(expanded).toMatch(/Array\.isArray/);
  });

  it("a sparse array, nothing can stop early: holes are skipped", () => {
    same(`
// eslint-disable-next-line no-sparse-arrays
export const r = pipe([1, , 3] as number[], map((x: number) => { log.push("map " + x); return x; }), filter(() => true));
`);
  });

  it("a non-lazy step between lazy runs", () => {
    same(`
export const r = pipe([1, 2, 3, 4], map((x: number) => x + 1), take(3), (xs: number[]) => xs.reverse(), map((x: number) => x * 2), take(2));
`);
  });
});

describe("defineLazyPipe: calls it can't prove equivalent are left as written", () => {
  it("a callback passed by reference that isn't a const function", () => {
    same(
      `
let f = (x: number) => x * 2;
f = (x: number) => x * 3;
export const r = pipe([1, 2, 3], map(f), take(2));
`,
      { compiled: false }
    );
  });

  it("a step that isn't a declared step call", () => {
    same(
      `
const m = map((x: number) => x * 2);
export const r = pipe([1, 2, 3], m, take(2));
`,
      { compiled: false }
    );
  });

  it("a non-lazy library step after a reducing one leaves the type unknown", () => {
    same(
      `
export const r = pipe([1, 2, 3], identity<number[]>(), map((x: number) => x), take(1));
`,
      { compiled: false }
    );
  });

  it("a callback with a defaulted third parameter (it would see the sentinel)", () => {
    same(
      `
export const r = pipe([1, 2, 3], map((x: number, i: number, d: readonly number[] = []) => d.length), take(2));
`,
      { compiled: false }
    );
  });

  it("a pipe of another module is not touched", () => {
    const src = `function pipe<T>(x: T, ...fs: ((x: T) => T)[]): T { return fs.reduce((a, f) => f(a), x); }
export const r = pipe(1, (x) => x + 1);
`;
    const expanded = transformCode(src, { fileName: FILE }).code as string;
    expect(expanded).toMatch(/\bpipe\(1/);
  });
});

describe("defineLazyPipe: generated pipes behave like the runtime pipe", () => {
  // mulberry32: deterministic, so a failure names a reproducible case.
  function rng(seed: number): () => number {
    let a = seed >>> 0;
    return () => {
      a = (a + 0x6d2b79f5) >>> 0;
      let t = a;
      t = Math.imul(t ^ (t >>> 15), t | 1);
      t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }
  const INPUTS = [
    "[1, 2, 3, 4, 5, 6]",
    "[] as number[]",
    "[1, , 3, , 5] as number[]",
    "new Set([4, 3, 2, 1]) as unknown as number[]",
    "[7, 8, 9].values() as unknown as number[]",
    "(function* () { yield 1; yield 2; yield 3; yield 4; })() as unknown as number[]",
  ];
  const COUNTS = ["0", "-1", "0.5", "1", "2.5", "3", "Number.NaN", "Infinity"];
  const PARAMS = [
    "x: number",
    "x: number, i: number",
    "x: number, i: number, d: readonly number[]",
  ];

  function callback(r: () => number, label: string, body: string): string {
    const params = PARAMS[Math.floor(r() * PARAMS.length)];
    const extra = params.includes("d:")
      ? ` + " i" + i + " [" + d.join() + "]"`
      : params.includes("i:")
        ? ` + " i" + i`
        : "";
    return `(${params}) => { log.push(${JSON.stringify(label)} + " " + x${extra}); return ${body}; }`;
  }

  function genPipe(r: () => number, c: number): string {
    const input = INPUTS[Math.floor(r() * INPUTS.length)];
    const steps: string[] = [];
    const n = 1 + Math.floor(r() * 5);
    for (let k = 0; k < n; k++) {
      const pick = r();
      const label = `c${c}s${k}`;
      if (pick < 0.3) steps.push(`map(${callback(r, label, `x + ${k + 1}`)})`);
      else if (pick < 0.55) steps.push(`filter(${callback(r, label, `x % ${2 + k} !== 0`)})`);
      else if (pick < 0.75) steps.push(`take(${COUNTS[Math.floor(r() * COUNTS.length)]})`);
      else if (pick < 0.83) steps.push(`(xs: number[]) => xs`);
      else {
        // A reducing step ends the pipe (what follows would iterate a number).
        steps.push(pick < 0.92 ? `find(${callback(r, label, `x > ${k + 2}`)})` : `first()`);
        break;
      }
    }
    return `pipe(${input}, ${steps.join(", ")})`;
  }

  it("200 generated pipes give the same results and calls", () => {
    const r = rng(Number(process.env.PIPE_SEED ?? 68));
    const cases = Array.from({ length: 200 }, (_, c) => genPipe(r, c));
    const body = cases
      .map(
        (p, c) =>
          `export const r${c} = (() => { try { return ${p}; } catch (e) { return "throws " + String(e); } })();`
      )
      .join("\n");
    const src = HEADER + body + "\n";
    const expanded = transformCode(src, { fileName: FILE }).code as string;
    const runtime = execute(src);
    const compiled = execute(expanded);
    expect(expanded.match(/\bpipe\(/g)?.length ?? 0).toBeLessThan(cases.length / 4);
    for (let c = 0; c < cases.length; c++) {
      expect(show(compiled[`r${c}`]), cases[c]).toBe(show(runtime[`r${c}`]));
    }
    expect(compiled.log).toEqual(runtime.log);
  });
});

// PEP-060 item 3: the compiled code is what gets type-checked, so it must
// type-check wherever the source does (remeda case study, W0: callbacks lost
// their contextual types, unused labels, a `never` iterated, zero-parameter
// callbacks called with an argument).
describe("defineLazyPipe: the compiled code type-checks where the source does", () => {
  const STRICT_FILE = path.resolve(__dirname, "__lazy_pipe_strict_input.ts");
  const HEAD = `import { pipe, map, filter, take, find, first } from "./fixtures/fakeremeda/index";\n`;

  it.each([
    [
      "untyped callbacks, fused with take",
      `export const r = pipe([1, 2, 3], map((x) => x * 2), filter((x) => x > 2), take(1));`,
    ],
    [
      "untyped callbacks, nothing stops early",
      `export const r = pipe([1, 2, 3], map((x) => x + 1), filter((x) => x % 2 === 0));`,
    ],
    [
      "index and data parameters",
      `export const r = pipe([1, 2, 3], map((x, i, d) => x + i + d.length), take(2));`,
    ],
    [
      "a lone step and a reducing step",
      `export const r = [pipe([1, 2], filter((x) => x > 1)), pipe([1, 2], map((x) => x * 3), find((x) => x > 3))];`,
    ],
    [
      "a callback with no parameters",
      `export const r = pipe([1, 2, 3], map((x) => x * 10), filter(() => false), first());`,
    ],
    [
      "a plain function step",
      `export const r = pipe([1, 2, 3], map((x) => x), take(2), (xs) => xs.length);`,
    ],
    [
      "a Set input",
      `export const r = pipe(new Set([1, 2]) as unknown as number[], map((x) => x), take(1));`,
    ],
    [
      "a generic callback reading the data, run whole",
      `const third = <T>(x: T, _i: number, _d: readonly T[]): T => x;\nexport const r = pipe([1, 2], map(third));`,
    ],
    [
      "a generic callback reading the data, fused",
      `const third = <T>(x: T, _i: number, _d: readonly T[]): T => x;\nexport const r = pipe([1, 2], map(third), take(1));`,
    ],
    [
      "a type predicate reading the data, run whole",
      `const isNum = (x: number | string, _i: number, _d: readonly unknown[]): x is number => typeof x === "number";\nexport const r: number[] = pipe([1, "a"] as (number | string)[], filter(isNum));`,
    ],
    [
      "a callback with a \`this\` parameter",
      `export const r = pipe([1, 2, 3], map(function (this: void, x) { return x + 1; }), take(2));`,
    ],
  ])("%s", (_name, body) => {
    const { code, source, expanded } = strictExpanded(STRICT_FILE, HEAD + body + "\n");
    expect(source).toEqual([]);
    expect(code).not.toMatch(/\bpipe\(/);
    expect(expanded).toEqual([]);
  });

  it("a type declared inside a callback, named by the next step: the call is left as written", () => {
    const { code, source, expanded } = strictExpanded(
      STRICT_FILE,
      HEAD +
        `export const r = pipe([1, 2, 3], map((x) => { class Box { constructor(public v: number) {} } return new Box(x); }), filter((b) => b.v > 1), take(1));\n`
    );
    expect(source).toEqual([]);
    expect(code).toMatch(/\bpipe\(/);
    expect(expanded).toEqual([]);
  });

  // An error in a callback's call is not hidden by the compilation: a
  // callback is declared with the type its step gives it, and a call whose
  // step can't give one (its overloads failed) is left as written.
  it.each([
    [
      "a data parameter annotated with the wrong type",
      `export const r = pipe([1, 2, 3], map((x, _i, d: string) => x + d.length), take(2));`,
    ],
    [
      "the same, run whole",
      `export const r = pipe([1, 2, 3], map((x, _i, d: string) => x + d.length));`,
    ],
    [
      "a step's type argument that doesn't fit",
      `export const r = pipe([1, 2, 3], map((x) => x), take<string>(1));`,
    ],
    [
      "a predicate that returns a string",
      `export const r = pipe([1, 2, 3], map((x) => x), filter((x) => String(x)), take(2));`,
    ],
  ])("%s is still an error", (_name, body) => {
    const { source, expanded } = strictExpanded(STRICT_FILE, HEAD + body + "\n");
    expect(source).not.toEqual([]);
    expect(expanded).not.toEqual([]);
  });
});
