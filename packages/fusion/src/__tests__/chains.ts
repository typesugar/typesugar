/**
 * The chains fusion-e2e.test.ts runs both ways: as written and inside
 * `fused()`. Each case is the body of a function whose parameter `log`
 * records what the callbacks and the source did.
 */
export interface Chain {
  readonly name: string;
  /** Statements before the chain. */
  readonly pre?: string;
  readonly expr: string;
  /** The log expected from both, joined with spaces. */
  readonly log?: string;
}

const ARR = "const arr: number[] = [1, 2, 3, 4];";
/** `gen(n)` yields 0..n-1 and logs each pull and the close. */
const GEN = `function* gen(n: number): Generator<number> {
  try { for (let i = 0; i < n; i++) { log.push("pull" + i); yield i; } } finally { log.push("closed"); }
}`;

const on = (pre: string, exprs: readonly string[]): Chain[] =>
  exprs.map((expr) => ({ name: expr, pre, expr }));

export const CHAINS: readonly Chain[] = [
  // Every supported step and terminal.
  ...on(ARR, [
    "arr.map((x) => x * 2).reduce((a, b) => a + b, 0)",
    "arr.map((x) => x * 2).filter((x) => x > 5).reduce((a, b) => a + b, 0)",
    "arr.map((x) => x + 1).map((x) => x * 2).reduce((a, b) => a.concat([b]), [] as number[])",
    "arr.filter((x) => x > 1).map((x) => x * 2).filter((x) => x < 8).reduce((a, b) => a + b, 0)",
    "arr.map((x) => x * 2).find((x) => x > 5)",
    "arr.filter((x) => x > 0).some((x) => x === 3)",
    "arr.map((x) => x > 0).every((x) => x)",
    "arr.map((x) => x > 2).every((x) => x)",
    "arr.filter((x) => x > 2).forEach((x) => { log.push(x); })",
    "lazy(arr).filter((x) => x > 0).toArray()",
    "lazy(arr).map((x) => x * x).sum()",
    "lazy(arr).filter((x) => x % 2 === 0).count()",
    "lazy(arr).filter((x) => x > 1).first()",
    "lazy(arr).filter((x) => x > 10).first()",
    "lazy(arr).map((x) => x * 2).last()",
    "lazy(arr).filter((x) => x > 9).last()",
    "lazy(arr).map((x) => x * 2).find((x) => x > 100)",
    "lazy(arr).map((x) => x > 2).every((x) => x)",
    "lazy(arr).map((x) => x * 2).some((x) => x > 7)",
    "lazy(arr).filter((x) => x > 2).forEach((x) => { log.push(x); })",
    "lazy(arr).map((x) => x * 2).take(3).toArray()",
    "lazy(arr).filter((x) => x > 1).take(2).reduce((a, b) => a + b, 0)",
    "lazy(arr).take(10).map((x) => x * x).sum()",
    "lazy(arr).take(3).take(2).toArray()",
  ]),

  // What an Array callback receives.
  {
    name: "the element index to map",
    expr: "[1, 2, 3].map((x, i) => x * i).reduce((a, b) => a + b, 0)",
  },
  {
    name: "the element index to reduce",
    expr: "[1, 2, 3].reduce((a, b, i) => a + b * i, 0)",
  },
  {
    name: "each stage has its own index",
    expr: "[5, 6, 7, 8].filter((x) => x % 2 === 0).map((x, i) => i).reduce((a, b) => a + b * 10, 0)",
  },
  {
    name: "a function reference gets (value, index, array)",
    expr: `["1", "2", "3"].map(parseInt).some((n) => Number.isNaN(n))`,
  },
  {
    name: "the source array to the first stage",
    pre: ARR,
    expr: "arr.map((x, i, all) => all === arr && all.length > i).every((ok) => ok)",
  },
  {
    name: "this is not rebound",
    pre: `${ARR} const obj = { m(this: any, x: number) { return this === undefined ? x : -1; } };`,
    expr: "arr.map(obj.m).reduce((a, b) => a + b, 0)",
  },
  {
    name: "a function literal that declares this",
    pre: ARR,
    expr: "arr.map(function (this: any, x) { return this === undefined ? x : -1; }).reduce((a, b) => a + b, 0)",
  },
  {
    name: "a callback expression is evaluated once",
    pre: `${ARR} const mk = () => { log.push("mk"); return (x: number) => x + 1; };`,
    expr: "arr.map(mk()).reduce((a, b) => a + b, 0)",
    log: "mk",
  },
  {
    name: "arguments of the enclosing function, in an arrow",
    pre: ARR,
    expr: "arr.map((x) => x + arguments.length).reduce((a, b) => a + b, 0)",
  },
  {
    name: "fused() inside a callback",
    pre: ARR,
    expr: "arr.map((x) => fused(arr.map((y) => x * y).reduce((a, b) => a + b, 0))).reduce((a, b) => a + b, 0)",
  },
  {
    name: "a type guard",
    pre: `const mixed: (string | number)[] = [1, "a", 2];`,
    expr: `mixed.filter((x): x is number => typeof x === "number").map((x) => x.toFixed(1)).reduce((a, b) => a + b, "")`,
  },

  // Arguments a callback's type doesn't show.
  {
    name: "a type with fewer parameters than the function: a built-in",
    pre: `const f: (s: string) => number = parseInt;`,
    expr: `["10", "10", "10"].map(f).reduce((a, b) => a + b, 0)`,
  },
  {
    name: "a type with fewer parameters than the function: a default",
    pre: "const f: (x: number) => number = (x: number, k = 100) => x + k;",
    expr: "[1, 2, 3].map(f).reduce((a, b) => a + b, 0)",
  },
  {
    name: "a type with fewer parameters than the function: a reduce callback",
    pre: "const f: (a: number, b: number) => number = Math.max;",
    expr: "[1, 2, 3, 0].reduce(f, 0)",
  },
  {
    name: "a callback that reads arguments.length",
    pre: ARR,
    expr: "arr.map(function (_x) { return arguments.length; }).reduce((a, b) => a + b, 0)",
  },
  {
    name: "a callback that reads arguments[1]",
    pre: `${ARR} function second(_x: number): number { return arguments[1]; }`,
    expr: "arr.map(second).reduce((a, b) => a + b, 0)",
  },
  {
    name: "a lazy callback gets the value only",
    expr: "lazy([1, 2]).map(function (_x) { return arguments.length; }).toArray()",
  },
  {
    name: "an imported callback that is reassigned gets every argument",
    pre: ARR,
    expr: "arr.map(countAll).reduce((a, b) => a + b, 0)",
  },
  {
    name: "callbacks whose declaration can be read, at a later stage",
    pre: `${ARR} const twice = (x: number) => x * 2; function add(a: number, b: number) { return a + b; }`,
    expr: "arr.map(twice).filter(Boolean).map(half).map(String).map(Number.parseFloat).reduce(add, 0)",
  },

  // Evaluation order: the source, then the arguments left to right.
  {
    name: "the source before a callback expression",
    pre: `${ARR} const src = () => { log.push("src"); return arr; }; const mk = () => { log.push("mk"); return (x: number) => x; };`,
    expr: "src().map(mk()).reduce((a, b) => a + b, 0)",
    log: "src mk",
  },
  {
    name: "the source before a take count",
    pre: "const q = [1, 2, 3];",
    expr: "lazy(q.splice(0, 2)).take(q.length).toArray()",
  },
  {
    name: "the source before the initial value",
    pre: "const q = [1, 2, 3];",
    expr: "(q.splice(0)).reduce((a, b) => a + b, q.length * 100)",
  },

  // Each callback is one function for the whole run.
  {
    name: "a function expression that keeps state on itself",
    pre: ARR,
    expr: "arr.map(function f(_x: number): number { const self = f as { n?: number }; return (self.n = (self.n ?? 0) + 1); }).reduce((a, b) => a + b, 0)",
  },
  {
    name: "an item of a class declared inside a callback",
    pre: ARR,
    expr: "arr.map((x) => { class Box { constructor(readonly v: number) {} } return new Box(x); }).filter((b) => b.v > 1).reduce((a, b) => a + b.v, 0)",
  },

  // Results when nothing matches.
  {
    name: "array find: undefined",
    pre: ARR,
    expr: "arr.map((x) => x * 2).find((x) => x > 100)",
  },
  {
    name: "array find: a match",
    pre: ARR,
    expr: "arr.map((x) => x * 2).find((x) => x > 3)",
  },

  // take
  {
    name: "take pulls exactly n",
    pre: GEN,
    expr: `lazy(gen(10)).map((x) => { log.push("m" + x); return x; }).take(2).toArray()`,
    log: "pull0 m0 pull1 m1 closed",
  },
  {
    name: "take where a local variable is called Math",
    pre: `${ARR} const Math = { trunc: () => 1 }; const n = 3;`,
    expr: "lazy(arr).take(n).toArray()",
  },
  {
    name: "take after filter counts what passed",
    pre: GEN,
    expr: "lazy(gen(10)).filter((x) => x % 2 === 1).take(2).toArray()",
    log: "pull0 pull1 pull2 pull3 closed",
  },
  {
    name: "take(0) after a step reads nothing",
    pre: GEN,
    expr: "lazy(gen(3)).map((x) => x + 1).take(0).toArray()",
    log: "",
  },
  {
    name: "take(0) before a step reads nothing",
    pre: GEN,
    expr: "lazy(gen(3)).take(0).filter((x) => x > 0).count()",
    log: "",
  },
  ...on(
    ARR,
    ["Number.NaN", "2.5", "-1", "0", "Infinity", "1.9 as number"].map(
      (n) => `lazy(arr).take(${n}).toArray()`
    )
  ),

  {
    name: "a lazy callback gets no this",
    pre: ARR,
    expr: "lazy(arr).map(function (this: unknown, x) { return this === undefined ? x : -1; }).toArray()",
  },

  // lazy() is found by what the name refers to.
  {
    name: "a renamed import of lazy",
    expr: "l([1, 2, 3]).map((x) => x * 2).toArray()",
  },
  {
    name: "lazy through a namespace",
    expr: "F.lazy([1, 2, 3]).map((x) => x + 1).toArray()",
  },
];

/** Chains `fused()` leaves as written, and what its warning says. */
export const LEFT: readonly (Chain & { readonly reason: RegExp })[] = [
  {
    name: "a later stage that reads the array it works on",
    reason: /`.map\(\)` can read the array passed to it/,
    pre: ARR,
    expr: "arr.filter((x) => x > 1).map((x, i, a) => a.length).reduce((s, n) => s + n, 0)",
  },
  {
    name: "a later stage that reads the array through arguments",
    reason: /`.map\(\)` can read the array passed to it/,
    pre: ARR,
    expr: "arr.map((x) => x * 2).map(function (_x) { return arguments.length; }).reduce((s, n) => s + n, 0)",
  },
  {
    name: "a later stage whose callback can't be read",
    reason: /`.map\(\)` isn't a function this file can read/,
    pre: `${ARR} const f: (x: number) => number = [(_x: number, _i: number, all: number[]) => all.length][0] as any;`,
    expr: "arr.filter((x) => x > 1).map(f).reduce((s, n) => s + n, 0)",
  },
  {
    name: "a later stage whose callback has a type that can't be written",
    reason: /a type that can't be written/,
    pre: ARR,
    expr: "arr.map((x) => { class Box { constructor(readonly v: number) {} } return new Box(x); }).map(function f(b) { return b.v; }).reduce((s, n) => s + n, 0)",
  },
  {
    name: "?. on an index the type says is there",
    reason: /uses `\?\.`/,
    pre: `const groups: Record<string, number[]> = {};`,
    expr: `groups["x"]?.map((x) => x + 1).reduce((a, b) => a + b, 0)`,
  },
  {
    name: "?. before the only call",
    reason: /uses `\?\.`/,
    pre: "const rows: number[][] = [];",
    expr: "rows[0]?.some((x) => x > 1)",
  },
  {
    name: "?. on an optional property",
    reason: /uses `\?\.`/,
    pre: "const o: { xs?: number[] } = {};",
    expr: "o.xs?.map((x) => x + 1).reduce((a, b) => a + b, 0)",
  },
  {
    name: "?. further back in the receiver",
    reason: /uses `\?\.`/,
    pre: "const o = undefined as unknown as { xs: number[] };",
    expr: "o?.xs.map((x) => x + 1).reduce((a, b) => a + b, 0)",
  },
  {
    name: "?.() in the chain",
    reason: /uses `\?\.`/,
    pre: ARR,
    expr: "arr.map?.((x) => x + 1).reduce((a, b) => a + b, 0)",
  },
  {
    name: "?. on lazy()",
    reason: /uses `\?\.`/,
    pre: ARR,
    expr: "lazy(arr)?.map((x) => x + 1).toArray()",
  },
  {
    name: "a receiver that isn't an array",
    reason: /not a value of type `Box`/,
    pre: `class Box { constructor(public v: number) {} map(f: (x: number) => number) { return new Box(f(this.v)); } reduce(f: (a: number, b: number) => number, i: number) { return f(i, this.v) * 100; } }`,
    expr: "new Box(2).map((x) => x + 1).reduce((a, b) => a + b, 1)",
  },
  {
    name: "a local function called lazy",
    reason: /not a value of type `LazyPipeline<number>`/,
    pre: "function lazy<T>(xs: Iterable<T>): LazyPipeline<T> { return new LazyPipeline([...xs].reverse()); }",
    expr: "lazy([1, 2, 3]).map((x) => x * 2).toArray()",
  },
  {
    name: "a step the loop can't run",
    reason: /can't run `.flatMap\(\)`/,
    pre: ARR,
    expr: "arr.flatMap((x) => [x, x]).reduce((s, n) => s + n, 0)",
  },
  { name: "not a chain", reason: /isn't a chain of method calls/, expr: "42" },
  {
    name: "reduce without an initial value",
    reason: /no initial value/,
    pre: ARR,
    expr: "arr.reduce((s, n) => s + n)",
  },
  {
    name: "a sort before the loop",
    pre: ARR,
    expr: "arr.slice().sort((a, b) => b - a).map((x) => x + 1).reduce((s, n) => s - n, 0)",
    reason: /can't run `.slice\(\)`/,
  },
  {
    name: "a lazy() step the loop doesn't have",
    pre: ARR,
    expr: "lazy(arr).drop(1).map((x) => x + 1).toArray()",
    reason: /can't run `.drop\(\)`/,
  },
  {
    name: "a range() root",
    expr: "range(0, 5).map((x) => x + 1).sum()",
    reason: /not a value of type `LazyPipeline<number>`/,
  },
  {
    name: "a pipeline held in a variable",
    pre: `${ARR} const pipeline = lazy(arr).map((x) => x + 1);`,
    expr: "pipeline.filter((x) => x > 2).toArray()",
    reason: /`lazy\(...\)` call written in it, not a value of type `LazyPipeline<number>`/,
  },
  {
    name: "no step that gives a result",
    pre: ARR,
    expr: "arr.map((x) => x + 1).filter((x) => x > 2)",
    reason: /can't end a chain with `.filter\(\)`/,
  },
  {
    name: "a property of the result",
    pre: ARR,
    expr: "lazy(arr).toArray().length",
    reason: /isn't a chain of method calls/,
  },
  {
    name: "a `this` value for a callback",
    pre: ARR,
    expr: "arr.map((x) => x + 1).find((x) => x > 2, arr)",
    reason: /given a `this` value/,
  },
  {
    name: "a spread argument",
    pre: ARR,
    expr: "arr.map((x) => x + 1).some(...([(x: number) => x > 2] as const))",
    reason: /called with a spread/,
  },
];

const PICKED_MAPS = [
  "(x) => x * 2",
  "(x, i) => x - 3 + i",
  "named",
  "namedWithIndex",
  "function (x) { return x + 5; }",
];
const PICKED_FILTERS = [
  "(x) => x % 2 === 0",
  "(x, i) => (x + i) % 3 !== 0",
  "(x) => x > 3",
  "isOdd",
  "() => true",
  "() => false",
];

/**
 * `n` chains drawn from `seed`. The callbacks have no effects on arrays; on a
 * `lazy()` root they log, because there the order of calls must match too.
 */
export function generatedChains(n: number, seed: number): Chain[] {
  let state = seed >>> 0;
  const next = () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  const pick = <T>(xs: readonly T[]): T => xs[Math.floor(next() * xs.length)];
  const pre = `${GEN}
  const named = (x: number) => x + 7; function namedWithIndex(x: number, i: number) { return x * 2 + i; }
  const isOdd = (x: number) => x % 2 === 1; const say = (t: string, x: number) => log.push(t + x);`;

  const arrayChain = (): string => {
    let e = pick([
      "[1, 2, 3, 4, 5, 6, 7]",
      "([] as number[])",
      "([9, 8, 40, 7] as readonly number[])",
    ]);
    for (let k = Math.floor(next() * 4); k > 0; k--) {
      e += next() < 0.5 ? `.map(${pick(PICKED_MAPS)})` : `.filter(${pick(PICKED_FILTERS)})`;
    }
    return (
      e +
      pick([
        ".reduce((a, b) => a * 3 + b, 1)",
        ".reduce((a, b, i) => a + b * i, 0)",
        `.find(${pick(PICKED_FILTERS)})`,
        `.some(${pick(PICKED_FILTERS)})`,
        `.every(${pick(PICKED_FILTERS)})`,
        `.forEach((x) => { log.push(x); })`,
      ])
    );
  };
  const lazyChain = (): string => {
    let e = `lazy(${pick(["[1, 2, 3, 4, 5, 6, 7]", "gen(6)", "gen(0)", "new Set([3, 1, 2])", "[5, , 7] as number[]"])})`;
    for (let k = Math.floor(next() * 5); k > 0; k--) {
      const r = next();
      if (r < 0.3) e += `.take(${pick(["0", "-1", "1", "2", "3", "2.7", "Infinity"])})`;
      else if (r < 0.65) e += `.map((x) => { say("m${k}:", x); return x * ${k} + 1; })`;
      else e += `.filter((x) => { say("f${k}:", x); return x % ${k + 1} !== 0; })`;
    }
    return (
      e +
      pick([
        ".toArray()",
        ".sum()",
        ".count()",
        ".first()",
        ".last()",
        ".reduce((a, b) => a * 3 + b, 1)",
        ".find(isOdd)",
        ".some(isOdd)",
        ".every(isOdd)",
        `.forEach((x) => { say("each", x); })`,
      ])
    );
  };
  return Array.from({ length: n }, () => {
    const expr = next() < 0.5 ? lazyChain() : arrayChain();
    return { name: expr, pre, expr };
  });
}
