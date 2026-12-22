/**
 * End-to-end tests for `defineLazyPipe`: a library's `pipe` compiled into one
 * loop must behave exactly like the library's runtime `pipe`.
 *
 * The library is `fixtures/fakeremeda`, which reproduces remeda 2.60's lazy
 * pipe protocol. Each case is run twice: as written (the fixture's runtime
 * `pipe`) and as typesugar expands it; the results and the log of callback
 * calls must be identical. All cases share one transform, which costs about
 * as much as one case does.
 */
import { beforeAll, describe, expect, it } from "vitest";
import * as path from "path";
import * as ts from "typescript";
import "../macros.js";
import { defineLazyPipe } from "../lazy-pipe.js";
import * as fake from "./fixtures/fakeremeda/index.js";
// @ts-ignore -- the transformer is not a dependency of this package; load its built pipeline directly
import { transformCode } from "../../../transformer/dist/pipeline.js";
import { strictExpanded } from "./strict-expanded.js";

const FILE = path.resolve(__dirname, "__lazy_pipe_input.ts");
const HEADER = `import { pipe, map, filter, take, find, first, identity } from "./fixtures/fakeremeda/index";\n`;

defineLazyPipe({
  module: "fakeremeda",
  pipe: "pipe",
  steps: {
    map: "map",
    filter: "filter",
    take: "take",
    find: "find",
    first: "first",
  },
  semantics: "remeda",
});

interface Case {
  readonly name: string;
  /** The body of a function whose parameter `log` records callback calls. */
  readonly body: string;
  /** The result and log expected from both, where the case is about them. */
  readonly result?: string;
  readonly log?: string;
}

/** A callback that logs its item. */
const logged = (label: string, result = "x") =>
  `(x: number) => { log.push("${label} " + x); return ${result}; }`;
/** A callback that logs its item, index and the items so far. */
const loggedAll = (label: string) =>
  `(x: number, i: number, d: readonly number[]) => { log.push("${label} " + x + " i" + i + " [" + d.join() + "]"); return x; }`;

const COMPILED: readonly Case[] = [
  {
    name: "map, filter, take(2): the mapper runs 3 times",
    body: `return pipe([1, 2, 3, 4, 5], map(${logged("map")}), filter((x: number) => x % 2 === 1), take(2));`,
    result: "[1, 3]",
    log: "map 1; map 2; map 3",
  },
  {
    name: "two takes",
    body: `return pipe([1, 2, 3, 4, 5, 6, 7], map(${logged("a")}), take(4), map(${logged("b")}), take(2));`,
  },
  {
    name: "each step counts its own index and gets the items that reached it",
    body: `return pipe([1, 2, 3], map(${loggedAll("m1")}), filter((x: number) => x % 2 === 1), map(${loggedAll("m2")}), take(5));`,
    log: "m1 1 i0 [1]; m2 1 i0 [1]; m1 2 i1 [1,2]; m1 3 i2 [1,2,3]; m2 3 i1 [1,3]",
  },
  ...["2.5", "0", "-1", "Number.NaN", "Infinity"].map((n) => ({
    name: `take(${n})`,
    body: `return pipe([1, 2, 3], map(${logged("map")}), take(${n}));`,
  })),
  {
    name: "find and first return undefined when nothing is left",
    body: `return [
      pipe([1, 2, 3], map((x: number) => x * 2), find((x: number) => x > 6)),
      pipe([1, 2, 3], map((x: number) => x * 10), filter(() => false), first()),
      pipe([1, 2, 3], map((x: number) => x * 10), first()),
    ];`,
    result: "[undefined, undefined, 10]",
  },
  {
    name: "a reducing step followed by more steps",
    body: `return pipe([[1, 2], [3]], map((x: number[]) => x), first(), map((x: number) => x * 10));`,
  },
  {
    name: "a Set as input",
    body: `return pipe(new Set([1, 2, 3, 4]), map(${logged("map")}), take(2));`,
  },
  {
    name: "const-bound and declared callbacks",
    body: `const double = ${logged("d", "x * 2")}; function odd(x: number) { return x % 2 === 1; }
      return pipe([1, 2, 3, 4, 5], filter(odd), map(double), take(2));`,
  },
  // pipe decides at run time whether its input is an array; types can lie.
  {
    name: "a generator typed as an array, nothing can stop early",
    body: `function* upTo(n: number) { for (let i = 1; i <= n; i++) yield i; }
      return pipe(upTo(4) as unknown as readonly number[], map(${loggedAll("m")}), filter((x: number) => x > 1));`,
  },
  {
    name: "a lone step on an iterator: a one-step item-by-item run",
    body: `return [
      pipe([0, 1, 2, 3].values() as unknown as number[], filter((x: number, i: number) => { log.push("f " + x + " " + i); return x % 2 === 0; })),
      pipe([5, 6, 7].values() as unknown as number[], find((x: number) => x > 5)),
    ];`,
  },
  {
    name: "a lone take(0) on an iterator stops pulling after one item",
    body: `const it = [1, 2, 3].values(); pipe(it as unknown as number[], take(0)); return [...it];`,
    result: "[2, 3]",
  },
  {
    name: "an input whose array-ness the checker can't tell",
    body: `const xs: number[] | Set<number> = Math.random() > 2 ? new Set([9]) : [1, 2];
      return pipe(xs as number[], map((x: number) => x), take(1));`,
  },
  {
    name: "the input grows while a fused run reads it",
    body: `const xs = [1, 2, 3]; return pipe(xs, map((x: number) => { if (x === 1) xs.push(4); return x; }), take(10));`,
  },
  // Runs pipe would not fuse keep their step-by-step order.
  {
    name: "nothing can stop early: one whole step at a time",
    body: `return pipe([1, 2, 3], map(${logged("map")}), filter(${logged("filter", "true")}));`,
    log: "map 1; map 2; map 3; filter 1; filter 2; filter 3",
  },
  {
    name: "a sparse array, nothing can stop early: holes are skipped",
    body: `return pipe([1, , 3] as number[], map(${logged("map")}), filter(() => true));`,
  },
  {
    name: "a non-lazy step between lazy runs",
    body: `return pipe([1, 2, 3, 4], map((x: number) => x + 1), take(3), (xs: number[]) => xs.reverse(), map((x: number) => x * 2), take(2));`,
  },
];

/** Calls that can't be proved equivalent, left as written. */
const LEFT: readonly Case[] = [
  {
    name: "a callback held in a variable that is reassigned",
    body: `let f = (x: number) => x * 2; f = (x: number) => x * 3; return pipe([1, 2, 3], map(f), take(2));`,
  },
  {
    name: "a function declaration that is reassigned",
    body: `function f(x: number): number { return x; } f = ((x: number, i: number, d: any) => d.length) as any;
      return pipe([1, 2, 3], map(f), take(2));`,
  },
  ...["[f] = [g]", "({ f } = { f: g })", "({ g: f = g } = { g })", "for (f of [g]) {}"].map(
    (assign) => ({
      name: `a function declaration that is reassigned by ${assign}`,
      body: `function f(x: number): number { return x; } const g: any = (_x: number, _i: number, d: any) => d.length; ${assign};
      return pipe([1, 2, 3], map(f), take(2));`,
    })
  ),
  {
    name: "a step held in a const",
    body: `const m = map((x: number) => x * 2); return pipe([1, 2, 3], m, take(2));`,
  },
  {
    name: "a step the library didn't declare",
    body: `return pipe([1, 2, 3], identity<number[]>(), map((x: number) => x), take(1));`,
  },
  {
    name: "a callback with a defaulted third parameter (it would see the sentinel)",
    body: `return pipe([1, 2, 3], map((x: number, i: number, d: readonly number[] = []) => d.length), take(2));`,
  },
  {
    name: "another function called pipe",
    body: `function pipe<T>(x: T, ...fs: ((x: T) => T)[]): T { return fs.reduce((a, f) => f(a), x); }
      return pipe(1, (x) => x + 1);`,
  },
];

/** mulberry32: deterministic, so a failure names a reproducible case. */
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

function generatedPipes(n: number, seed: number): string[] {
  const next = rng(seed);
  const pick = <T>(xs: readonly T[]): T => xs[Math.floor(next() * xs.length)];
  const callback = (label: string, result: string): string => {
    const [params, extra] = pick([
      ["x: number", ""],
      ["x: number, i: number", ` + " i" + i`],
      ["x: number, i: number, d: readonly number[]", ` + " i" + i + " [" + d.join() + "]"`],
    ]);
    return `(${params}) => { log.push("${label} " + x${extra}); return ${result}; }`;
  };
  return Array.from({ length: n }, () => {
    const input = pick([
      "[1, 2, 3, 4, 5, 6]",
      "[] as number[]",
      "[1, , 3, , 5] as number[]",
      "new Set([4, 3, 2, 1]) as unknown as number[]",
      "[7, 8, 9].values() as unknown as number[]",
      "(function* () { yield 1; yield 2; yield 3; yield 4; })() as unknown as number[]",
    ]);
    const steps: string[] = [];
    const length = 1 + Math.floor(next() * 5);
    for (let k = 0; k < length; k++) {
      const p = next();
      if (p < 0.3) steps.push(`map(${callback("s" + k, `x + ${k + 1}`)})`);
      else if (p < 0.55) steps.push(`filter(${callback("s" + k, `x % ${2 + k} !== 0`)})`);
      else if (p < 0.75) {
        steps.push(`take(${pick(["0", "-1", "0.5", "1", "2.5", "3", "Number.NaN", "Infinity"])})`);
      } else if (p < 0.83) steps.push("(xs: number[]) => xs");
      else {
        // A reducing step ends the pipe (what follows would iterate a number).
        steps.push(p < 0.92 ? `find(${callback("s" + k, `x > ${k + 2}`)})` : "first()");
        break;
      }
    }
    return `return pipe(${input}, ${steps.join(", ")});`;
  });
}

const GENERATED = generatedPipes(200, Number(process.env.PIPE_SEED ?? 68));
const BODIES = [...COMPILED, ...LEFT].map((c) => c.body).concat(GENERATED);
const SOURCE =
  HEADER + BODIES.map((b, k) => `export function c${k}(log: string[]) { ${b} }`).join("\n");

function execute(code: string): Record<string, any> {
  const js = ts.transpileModule(code, {
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2022,
    },
  }).outputText;
  const module = { exports: {} as Record<string, any> };
  new Function("require", "module", "exports", js)(() => fake, module, module.exports);
  return module.exports;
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

function outcome(f: (log: string[]) => unknown): {
  result: string;
  log: string;
} {
  const log: string[] = [];
  let result: string;
  try {
    result = show(f(log));
  } catch (e) {
    result = `throws ${String(e)}`;
  }
  return { result, log: log.join("; ") };
}

let written: Record<string, any>;
let compiled: Record<string, any>;
/** The compiled text of each function. */
const emitted = new Map<string, string>();

beforeAll(() => {
  const code = transformCode(SOURCE, { fileName: FILE }).code as string;
  written = execute(SOURCE);
  compiled = execute(code);
  const file = ts.createSourceFile("out.ts", code, ts.ScriptTarget.Latest);
  for (const s of file.statements) {
    if (ts.isFunctionDeclaration(s)) emitted.set(s.name!.text, s.getText(file));
  }
}, 120_000);

const callsPipe = (k: number) => /\bpipe\(/.test(emitted.get(`c${k}`)!);

function check(c: Case, k: number): void {
  const want = outcome(written[`c${k}`]);
  expect(outcome(compiled[`c${k}`])).toEqual(want);
  if (c.result !== undefined) expect(want.result).toBe(c.result);
  if (c.log !== undefined) expect(want.log).toBe(c.log);
}

describe("a compiled pipe behaves as the runtime pipe", () => {
  COMPILED.forEach((c, k) =>
    it(c.name, () => {
      check(c, k);
      expect(callsPipe(k)).toBe(false);
    })
  );

  it("generated pipes", () => {
    const base = COMPILED.length + LEFT.length;
    let left = 0;
    GENERATED.forEach((body, j) => {
      const k = base + j;
      expect(outcome(compiled[`c${k}`]), body).toEqual(outcome(written[`c${k}`]));
      if (callsPipe(k)) left++;
    });
    expect(left).toBeLessThan(GENERATED.length / 4);
  });
});

describe("a pipe that can't be proved equivalent is left as written", () => {
  LEFT.forEach((c, j) =>
    it(c.name, () => {
      const k = COMPILED.length + j;
      check(c, k);
      expect(callsPipe(k)).toBe(true);
    })
  );
});

/** Each body in its own function `s<k>`, type-checked as written and compiled. */
const strict = (name: string, bodies: readonly string[]) =>
  strictExpanded(
    path.resolve(__dirname, name),
    HEADER.replace(", identity", "") +
      bodies.map((b, k) => `export function s${k}() { ${b} }`).join("\n")
  );

describe("the compiled code type-checks where the source does", () => {
  it("adds no errors", () => {
    const { code, source, expanded } = strict("__lazy_pipe_strict_input.ts", [
      // Untyped callbacks: fused with take, run whole, with index and data, alone.
      "return pipe([1, 2, 3], map((x) => x * 2), filter((x) => x > 2), take(1));",
      "return pipe([1, 2, 3], map((x) => x + 1), filter((x) => x % 2 === 0));",
      "return pipe([1, 2, 3], map((x, i, d) => x + i + d.length), take(2));",
      "return [pipe([1, 2], filter((x) => x > 1)), pipe([1, 2], map((x) => x * 3), find((x) => x > 3))];",
      // A callback with no parameters, a plain function step, a Set.
      "return pipe([1, 2, 3], map((x) => x * 10), filter(() => false), first());",
      "return pipe([1, 2, 3], map((x) => x), take(2), (xs) => xs.length);",
      "return pipe(new Set([1, 2]) as unknown as number[], map((x) => x), take(1));",
      // A generic callback and a type predicate that read the data.
      "const third = <T,>(x: T, _i: number, _d: readonly T[]): T => x; return pipe([1, 2], map(third));",
      "const third = <T,>(x: T, _i: number, _d: readonly T[]): T => x; return pipe([1, 2], map(third), take(1));",
      `const isNum = (x: number | string, _i: number, _d: readonly unknown[]): x is number => typeof x === "number";
       const r: number[] = pipe([1, "a"] as (number | string)[], filter(isNum)); return r;`,
      "return pipe([1, 2, 3], map(function (this: void, x) { return x + 1; }), take(2));",
    ]);
    expect(source).toEqual([]);
    expect(expanded).toEqual([]);
    expect(code).not.toMatch(/\bpipe\(/);
  }, 120_000);

  it("leaves the call when a step's type is declared inside a callback", () => {
    const { code, source, expanded } = strict("__lazy_pipe_strict_local.ts", [
      "return pipe([1, 2, 3], map((x) => { class Box { constructor(public v: number) {} } return new Box(x); }), filter((b) => b.v > 1), take(1));",
    ]);
    expect(source).toEqual([]);
    expect(code).toMatch(/\bpipe\(/);
    expect(expanded).toEqual([]);
  }, 120_000);

  // A callback is declared with the type its step gives it, and a call whose
  // step can't give one (its overloads failed) is left as written.
  it("doesn't hide an error in the call", () => {
    const bodies = [
      "return pipe([1, 2, 3], map((x, _i, d: string) => x + d.length), take(2));",
      "return pipe([1, 2, 3], map((x, _i, d: string) => x + d.length));",
      "return pipe([1, 2, 3], map((x) => x), take<string>(1));",
      "return pipe([1, 2, 3], map((x) => x), filter((x) => String(x)), take(2));",
    ];
    const { source, expanded } = strict("__lazy_pipe_strict_errors.ts", bodies);
    const inFunctions = (errors: string[]) => new Set(errors.map((e) => e.split(":")[0]));
    const all = new Set(bodies.map((_, k) => `s${k}`));
    expect(inFunctions(source)).toEqual(all);
    expect(inFunctions(expanded)).toEqual(all);
  }, 120_000);
});
