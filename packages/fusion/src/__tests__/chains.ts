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
  /** Left unfused, with a warning this matches. */
  readonly left?: RegExp;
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
  { name: "the element index to reduce", expr: "[1, 2, 3].reduce((a, b, i) => a + b * i, 0)" },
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

  // Results when nothing matches.
  { name: "array find: undefined", pre: ARR, expr: "arr.map((x) => x * 2).find((x) => x > 100)" },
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
    name: "take after filter counts what passed",
    pre: GEN,
    expr: "lazy(gen(10)).filter((x) => x % 2 === 1).take(2).toArray()",
    log: "pull0 pull1 pull2 pull3 closed",
  },
  ...on(
    ARR,
    ["Number.NaN", "2.5", "-1", "0", "Infinity", "1.9 as number"].map(
      (n) => `lazy(arr).take(${n}).toArray()`
    )
  ),

  // lazy() is found by what the name refers to.
  { name: "a renamed import of lazy", expr: "l([1, 2, 3]).map((x) => x * 2).toArray()" },
  { name: "lazy through a namespace", expr: "F.lazy([1, 2, 3]).map((x) => x + 1).toArray()" },
];

/** Chains `fused()` leaves as written. */
export const LEFT: readonly Omit<Chain, "left">[] = [
  {
    name: "a later stage that reads the array it works on",
    pre: ARR,
    expr: "arr.filter((x) => x > 1).map((x, i, a) => a.length).reduce((s, n) => s + n, 0)",
  },
  {
    name: "a receiver that isn't an array",
    pre: `class Box { constructor(public v: number) {} map(f: (x: number) => number) { return new Box(f(this.v)); } reduce(f: (a: number, b: number) => number, i: number) { return f(i, this.v) * 100; } }`,
    expr: "new Box(2).map((x) => x + 1).reduce((a, b) => a + b, 1)",
  },
  {
    name: "a local function called lazy",
    pre: "function lazy<T>(xs: Iterable<T>): LazyPipeline<T> { return new LazyPipeline([...xs].reverse()); }",
    expr: "lazy([1, 2, 3]).map((x) => x * 2).toArray()",
  },
  {
    name: "a step the loop can't run",
    pre: ARR,
    expr: "arr.flatMap((x) => [x, x]).reduce((s, n) => s + n, 0)",
  },
  { name: "not a chain", expr: "42" },
  { name: "reduce without an initial value", pre: ARR, expr: "arr.reduce((s, n) => s + n)" },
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
      if (r < 0.3) e += `.take(${pick(["1", "2", "3", "2.7", "Infinity"])})`;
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
