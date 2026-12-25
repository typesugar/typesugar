// The generic functions, as text with holes for the instance's methods, and eight instances for each typeclass.
// `m.equals("a", "b")` gives the text of that call: `I.equals(a, b)` when the instance is passed or
// a copy names it, and the method's own body when it is written in.
const P = (s) => `(${s})`;
const eqs = {
  number: { equals: (a, b) => `${a} === ${b}`, v: "(i) => i * 1.5" },
  string: { equals: (a, b) => `${a} === ${b}`, v: "(i) => 'k' + i" },
  boolean: { equals: (a, b) => `${a} === ${b}`, v: "(i) => i % 2 === 0" },
  point: {
    equals: (a, b) => `${a}.x === ${b}.x && ${a}.y === ${b}.y`,
    v: "(i) => ({ x: i, y: i + 1 })",
  },
  bigint: { equals: (a, b) => `${a} === ${b}`, v: "(i) => BigInt(i)" },
  date: { equals: (a, b) => `${a}.getTime() === ${b}.getTime()`, v: "(i) => new Date(i * 1000)" },
  pair: {
    equals: (a, b) => `${a}[0] === ${b}[0] && ${a}[1] === ${b}[1]`,
    v: "(i) => [i, 'p' + i]",
  },
  user: { equals: (a, b) => `${a}.id === ${b}.id`, v: "(i) => ({ id: 'u' + i, age: i })" },
};
const cmp = (k) => (a, b) => `${k(a)} < ${k(b)} ? -1 : ${k(a)} > ${k(b)} ? 1 : 0`;
const ords = Object.fromEntries(
  Object.entries({
    number: (x) => x,
    string: (x) => x,
    boolean: (x) => x,
    point: (x) => `${x}.x`,
    bigint: (x) => x,
    date: (x) => `${x}.getTime()`,
    pair: (x) => `${x}[0]`,
    user: (x) => `${x}.age`,
  }).map(([n, k]) => [
    n,
    {
      compare: cmp(k),
      v: eqs[n].v.replace("(i) =>", "(j) => { const i = (j * 7919) % 1009; return").concat("; }"),
    },
  ])
);
const num = (zero, add, mul, v) => ({ zero: () => zero, add, mul, v });
const nums = {
  number: num(
    "0",
    (a, b) => `${a} + ${b}`,
    (a, b) => `${a} * ${b}`,
    "(i) => i * 0.5"
  ),
  bigint: num(
    "0n",
    (a, b) => `${a} + ${b}`,
    (a, b) => `${a} * ${b} % 1000003n`,
    "(i) => BigInt(i)"
  ),
  fround: num(
    "0",
    (a, b) => `Math.fround(${a} + ${b})`,
    (a, b) => `Math.fround(${a} * ${b})`,
    "(i) => i * 0.25"
  ),
  mod7: num(
    "0",
    (a, b) => `(${a} + ${b}) % 7`,
    (a, b) => `(${a} * ${b}) % 7`,
    "(i) => i % 7"
  ),
  bit: num(
    "0",
    (a, b) => `${a} ^ ${b}`,
    (a, b) => `${a} & ${b}`,
    "(i) => i & 1"
  ),
  max: num(
    "-Infinity",
    (a, b) => `Math.max(${a}, ${b})`,
    (a, b) => `${a} + ${b}`,
    "(i) => i"
  ),
  min: num(
    "Infinity",
    (a, b) => `Math.min(${a}, ${b})`,
    (a, b) => `${a} + ${b}`,
    "(i) => i"
  ),
  vec: num(
    "({ x: 0, y: 0 })",
    (a, b) => `{ x: ${a}.x + ${b}.x, y: ${a}.y + ${b}.y }`,
    (a, b) => `{ x: ${a}.x * ${b}.x, y: ${a}.y * ${b}.y }`,
    "(i) => ({ x: i, y: 1 })"
  ),
};
nums.vec.add = (
  (f) => (a, b) =>
    `add2(${a}, ${b})`
)();
nums.vec.mul = (a, b) => `mul2(${a}, ${b})`; // allocates
// Monads: flatMap(fa, x => body) and map(fa, x => body), where the callback is an arrow that can be written in.
const monads = {
  option: {
    flatMap: (fa, x, b) => `(${x} = ${fa}, ${x} !== null ? ${b} : null)`,
    v: "(i) => i + 1",
  },
  array: { flatMap: (fa, x, b) => `${fa}.flatMap((${x}) => ${b})`, v: "(i) => [i]", pure: "[$]" },
  either: {
    flatMap: (fa, x, b) => `(${x}_ = ${fa}, ${x}_.right ? (${x} = ${x}_.value, ${b}) : ${x}_)`,
    v: "(i) => ({ right: true, value: i })",
    pure: "{ right: true, value: $ }",
  },
  box: {
    flatMap: (fa, x, b) => `(${x} = ${fa}.get, ${b})`,
    v: "(i) => ({ get: i })",
    pure: "{ get: $ }",
  },
};
const shows = Object.fromEntries(
  Object.entries({
    number: (a) => `String(${a})`,
    string: (a) => `JSON.stringify(${a})`,
    boolean: (a) => `String(${a})`,
    point: (a) => `"(" + ${a}.x + "," + ${a}.y + ")"`,
    bigint: (a) => `${a} + "n"`,
    date: (a) => `String(${a}.getTime())`,
    pair: (a) => `${a}[0] + ":" + ${a}[1]`,
    user: (a) => `${a}.id`,
  }).map(([n, show]) => [n, { show, v: eqs[n].v }])
);

const arr = (n) => (v) => `Array.from({ length: ${n} }, (_, i) => (${v})(i))`;
export const cases = {
  // examples/implicits/basic.ts:130, a search that stops at the match (here the last item)
  find: {
    sizes: [5, 1000],
    insts: eqs,
    params: "items, target",
    args: (n, v) => [arr(n)(v), `(${v})(${n - 1})`],
    body: (m) =>
      `for (const item of items) { if (${m.equals("item", "target")}) return item; } return undefined;`,
  },
  // packages/math polynomial.ts `evaluate`, Horner's method
  evaluate: {
    sizes: [4, 100],
    insts: nums,
    params: "c, x",
    args: (n, v) => [arr(n)(v), `(${v})(1)`],
    body: (m) =>
      `if (c.length === 0) return ${m.zero()}; let r = c[c.length - 1]; for (let i = c.length - 2; i >= 0; i--) r = ${m.add(P(m.mul("r", "x")), "c[i]")}; return r;`,
  },
  // docs/guides/specialize.md `sortWith`
  sort: {
    sizes: [10, 1000],
    insts: ords,
    params: "items",
    args: (n, v) => [arr(n)(v)],
    body: (m) => `return items.slice().sort((a, b) => ${m.compare("a", "b")});`,
  },
  // examples/dry-runs/effect-service `shown`: one call and nothing else
  show: {
    sizes: [1],
    insts: shows,
    params: "a",
    args: (n, v) => [`(${v})(3)`],
    body: (m) => `return "[" + ${P(m.show("a"))} + "]";`,
  },
  // an instance made of another: std's eqSet, on two equal sets
  eqSet: {
    sizes: [3, 100],
    insts: eqs,
    params: "xs, ys",
    args: (n, v) => {
      const s = `new Set(${arr(n)(v)})`;
      return [`(S = ${s})`, "new Set(S)"];
    },
    body: (
      m
    ) => `if (xs.size !== ys.size) return false; const inBoth = (x) => xs.has(x) && ys.has(x) && (${m.equals("x", "x")}); const only = (s) => [...s].filter((x) => !inBoth(x));
      return pairs(only(xs), only(ys), ${m.fn("equals")});`,
  },
  // two values of a monad combined, as in do-notation over a type parameter
  lift2: {
    sizes: [1],
    insts: monads,
    params: "fa, fb, f",
    args: (n, v) => [`(${v})(1)`, `(${v})(2)`, "(a, b) => a + b"],
    monad: true,
  },
};
export const prelude = `let S, sink = 0; const add2 = (a, b) => ({ x: a.x + b.x, y: a.y + b.y }), mul2 = (a, b) => ({ x: a.x * b.x, y: a.y * b.y });
const pairs = (xs, ys, eq) => { if (xs.length !== ys.length) return false; const rest = [...ys]; for (const x of xs) { const i = rest.findIndex((y) => eq(x, y)); if (i < 0) return false; rest.splice(i, 1); } return true; };`;

const arity = { equals: 2, compare: 2, add: 2, mul: 2, zero: 0, show: 1 };
const names = ["a", "b"];
/** The text of an instance as an object, written as std writes them. */
export function instance(c, inst) {
  if (c.monad) {
    const pure = inst.pure ?? "$",
      x = "x";
    const fm =
      { option: "fa !== null ? f(fa) : null" }[inst.id] ??
      { array: "fa.flatMap(f)", either: "fa.right ? f(fa.value) : fa", box: "f(fa.get)" }[inst.id];
    const mp = {
      option: "fa !== null ? f(fa) : null",
      array: "fa.map(f)",
      either: "fa.right ? { right: true, value: f(fa.value) } : fa",
      box: "({ get: f(fa.get) })",
    }[inst.id];
    return `{ flatMap: (fa, f) => ${fm}, map: (fa, f) => ${mp} }`;
  }
  const own = Object.keys(inst)
    .filter((k) => arity[k] !== undefined)
    .map((k) => {
      const ps = names.slice(0, arity[k]);
      return `${k}: (${ps}) => ${P(inst[k](...ps))}`;
    });
  if (inst.equals) own.push(`notEquals: (a, b) => !(${inst.equals("a", "b")})`);
  return `{ ${own.join(", ")} }`;
}
/** The function's text. `how`: "dict" (passed), "bound" (a copy that starts with `const I = <the instance>`) or "inline" (its methods written in). */
export function fn(c, how, inst, dictName) {
  const D = "I",
    bind = how === "bound" ? `const I = ${dictName}; ` : "",
    params = how === "dict" ? `${c.params}, I` : c.params;
  if (c.monad) {
    if (how !== "inline")
      return `(${params}) => { ${bind}return ${D}.flatMap(fa, (a) => ${D}.map(fb, (b) => f(a, b))); }`;
    const last = (inst.pure ?? "$").replace("$", "f(a, b)");
    const mapped =
      inst.id === "array"
        ? "fb.map((b) => f(a, b))"
        : inst.flatMap("fb", "b", last.startsWith("{") ? P(last) : last);
    return `(${params}) => { let a, b, a_, b_; return ${inst.flatMap("fa", "a", mapped)}; }`;
  }
  const m = new Proxy(
    {},
    {
      get: (_, k) =>
        k === "fn"
          ? (n) => (how === "inline" ? `(a, b) => ${P(inst[n]("a", "b"))}` : `${D}.${n}`)
          : (...as) => (how === "inline" ? inst[k](...as) : `${D}.${k}(${as.join(", ")})`),
    }
  );
  return `(${params}) => { ${bind}${c.body(m)} }`;
}
for (const c of Object.values(cases)) for (const [id, i] of Object.entries(c.insts)) i.id = id;
