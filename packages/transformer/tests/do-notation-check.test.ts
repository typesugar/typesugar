/**
 * What `typesugar check`, `check --strict` and `build` say about do-notation
 * whose binds each hold another type. All three check the expanded code, so:
 *
 * - each name has the type of what its own bind holds, in code that
 *   TypeScript can infer or that states the type;
 * - a name that a block binds is not taken for an outer variable of that name;
 * - what can't be typed, or lacks what the expansion calls, is an error at the
 *   bind or at the use, and never `any` without a word.
 */

import { beforeAll, describe, expect, it } from "vitest";
import { execFileSync } from "node:child_process";
import * as path from "node:path";
import { CLI_TIMEOUT, cliProjects, hasBuild } from "./cli-project.js";

const DO = `import "@typesugar/std/syntax/do";\n`;
const WITH_BOX = `${DO}import { Box } from "./box.js";\n`;

const TASK = `class Task<A> { constructor(readonly run: () => A) {} }
/**
 * @impl import("@typesugar/std").FlatMap<Task>
 * @do-methods style=static receiver=taskFlatMap
 */
const taskFlatMap: any = {};
`;
const VEC = `${WITH_BOX}/** @typeclass */
export interface VecOps<A> {
  /** @op * */
  mul(a: A, b: A): A;
  /** @op - */
  negate(a: A): A;
}
class Vec { constructor(readonly x: number) {} }
/** @impl VecOps<Vec> */
export const vecOps: VecOps<Vec> = {
  mul: (a, b) => new Vec(a.x * b.x),
  negate: (a) => new Vec(-a.x),
};
const v = new Vec(2);
`;

const CONV = `${DO}import { implicit } from "typesugar";
/** @typeclass */
export interface Conv<A, B> { conv(a: A): B }
/** @impl */
export const numberToString: Conv<number, string> = { conv: (a) => "n" + a };
/** @impl */
export const stringToNumber: Conv<string, number> = { conv: (a) => a.length };
function conv<A, B>(a: A, C: Conv<A, B> = implicit()): B { return C.conv(a); }
`;

const BOX = `export class Box<A> {
  constructor(readonly value: A) {}
  static of<A>(value: A): Box<A> { return new Box(value); }
  map<B>(f: (a: A) => B): Box<B> { return new Box(f(this.value)); }
  flatMap<B>(f: (a: A) => Box<B>): Box<B> { return f(this.value); }
  ap<X, B>(this: Box<(x: X) => B>, x: Box<X>): Box<B> { return new Box(this.value(x.value)); }
}
/** @impl import("@typesugar/std").FlatMap<Box> */
export const boxFlatMap: any = {};
`;
const USER = `export interface User { name: string }
export const user = (): User => ({ name: "Ann" });
`;

/** Programs without a fault, and what each prints. */
const valid: Record<string, [source: string, prints: string]> = {
  chain: [
    `${WITH_BOX}const r = par: { a << Box.of(1); b << Box.of("xy"); k = 10; _ << Box.of(true); c << Box.of([1, 2]); }
yield: { a + b.length + k + c.length };
console.log(r.value.toFixed(1));`,
    "15.0",
  ],
  "type-parameters": [
    `${WITH_BOX}function both<S, T>(s: Box<S>, t: Box<T>): Box<{ s: S; t: T }> {
  const r = par: { a << s; b << t; } yield: ({ s: a, t: b });
  return r;
}
console.log(both(Box.of(1), Box.of("q")).value.t.length);`,
    "1",
  ],
  // Neither type can be named in this file as it stands.
  "types-of-elsewhere": [
    `${WITH_BOX}import { user } from "./user.js";
function f() {
  interface Local { n: number }
  const local = (): Box<Local> => Box.of({ n: 4 });
  const r = par: { a << Box.of(1); u << Box.of(user()); l << local(); } yield: { u.name.length + l.n + a };
  return r;
}
console.log(f().value);`,
    "8",
  ],
  // No instance of `Numeric` is for a Date, so TypeScript's types of `+` and `-` hold.
  "native-operator": [
    `${WITH_BOX}import "@typesugar/std/syntax/numeric/ops";
const [start, end] = [new Date(1), new Date(4)];
const r = par: { a << Box.of(1); b << Box.of(+end - +start); c << Box.of(end > start); d << Box.of(end + "!"); } yield: { a + b.toFixed(0) + c + (d.length > 1) };
console.log(r.value);`,
    "13truetrue",
  ],
  "box-of-any": [
    `${WITH_BOX}const json: Box<any> = Box.of(JSON.parse("3"));
const r = par: { a << Box.of(1); b << json; } yield: { a + b };
console.log(r.value);`,
    "4",
  ],
  "stored-comprehension": [
    `${WITH_BOX}const sum = par: { a << Box.of(1); b << Box.of(2); } yield: { a + b };
const r = par: { a << sum; b << (<Box<number>>sum); } yield: { a + b };
console.log(r.value);`,
    "6",
  ],
  // Std's `ParCombine` for `Promise` would go on with the failure as a value: "1,[object Object]".
  "own-instance-for-alias": [
    `${DO}class Failed { constructor(readonly why: string) {} }
type Loaded<A> = Promise<A> | Promise<Failed>;
const until = <A, B>(fa: Loaded<A>, f: (a: A) => B | PromiseLike<B | Failed>) =>
  (fa as Promise<A | Failed>).then((x) => (x instanceof Failed ? x : f(x))) as Loaded<B>;
/**
 * @impl import("@typesugar/std").FlatMap<Loaded>
 * @do-methods style=static receiver=own
 */
const own = {
  map: <A, B>(fa: Loaded<A>, f: (a: A) => B) => until(fa, f),
  flatMap: <A, B>(fa: Loaded<A>, f: (a: A) => Loaded<B>) => until(fa, f as (a: A) => Promise<B | Failed>),
};
const good = Promise.resolve(1) as Loaded<number>;
const bad = Promise.resolve(new Failed("down")) as Loaded<number>;
const show = (x: string | Failed) => console.log(typeof x === "string" ? x : x.why);
const p = par: { a << good; b << bad; } yield: { a + "," + b };
const s = seq: { par: { a << good; b << good; } } yield: { a + "," + b };
void (p as Promise<string | Failed>).then(show).then(() => s as Promise<string | Failed>).then(show);`,
    "down\n1,1",
  ],
  // Two outer variables of another type have the names that the block binds.
  "hides-outer": [
    `${WITH_BOX}${TASK}const t = { inner: new Task(() => "outer") };
const n = new Task(() => "outer");
const r = seq: {
  t << Box.of({ inner: Box.of(5) });
  n << Box.of(Box.of(true));
  u << (seq: { v << t.inner; } yield: { v.toFixed(1) });
  w << (seq: { v << n; } yield: { v ? 1 : 0 });
  par: { b << Box.of("xy"); c << t.inner; }
}
yield: { u + (w + b.length + c) };
console.log(r.value, [t, n, taskFlatMap].length);`,
    "5.08 3",
  ],
  // TypeScript takes a `Show<Named>` for a `User`, so nothing would report the outer one's.
  "instance-for-hidden-type": [
    `${DO}import { implicit } from "typesugar";
interface Show<A> { show(a: A): string }
class Named { constructor(readonly name: string) {} }
class User extends Named { constructor(name: string, readonly age: number) { super(name); } }
/** @impl Show<Named> */
export const showNamed: Show<Named> = { show: (n) => n.name };
/** @impl Show<User> */
export const showUser: Show<User> = { show: (u) => u.name + u.age };
function show<A>(a: A, S: Show<A> = implicit()): string { return S.show(a); }
const t = new Named("outer");
const r = seq: { t << [new User("ann", 5)]; } yield: { show(t) };
console.log(r.join(), show(t));`,
    "ann5 outer",
  ],
  // The instance is in the call before the check, where `t` still has the outer one's type.
  "instance-of-two-types-for-hidden-type": [
    `${CONV}const t = "outer";
const r = seq: { t << [1, 2]; } yield: { conv(t).toUpperCase() };
console.log(r.join(), conv(t).toFixed(1));`,
    "N1,N2 5.0",
  ],
  "narrowed-hidden-type": [
    `${WITH_BOX}type Held = { kind: "box"; it: Box<number> } | { kind: "list"; it: number[] };
const held = (n: number): Held => (n ? { kind: "box", it: Box.of(n) } : { kind: "list", it: [n] });
const f = (t: Held) =>
  (seq: { t << [held(5), held(0)]; } yield: {
    t.kind === "box" ? (seq: { v << t.it; } yield: { v + 1 }).value : t.it.length
  });
console.log(f(held(1)).join());`,
    "6,1",
  ],
  "map-passes-no-argument": [
    `${WITH_BOX}class Keyed<K extends string> extends Box<number> { constructor(readonly key: K) { super(key.length); } }
const r = par: { a << Box.of(1); b << new Keyed("key"); } yield: { a + b };
console.log(r.value);`,
    "4",
  ],
  // What a bind gives is what the type's own `map` passes, not its type argument.
  "map-passes-a-part": [
    `${WITH_BOX}${TASK}class Rows<T extends { row: unknown }> {
  constructor(readonly first: T["row"]) {}
  map<B>(f: (row: T["row"]) => B): Box<B> { return Box.of(f(this.first)); }
  flatMap<B>(f: (row: T["row"]) => Box<B>): Box<B> { return f(this.first); }
}
/** @impl import("@typesugar/std").FlatMap<Rows> */
const rowsFlatMap: any = {};
const rows = new Rows<{ row: { inner: Box<number> }; inner: Task<string> }>({ inner: Box.of(5) });
const r = seq: { t << rows; u << (seq: { v << t.inner; } yield: { v + 1 }); } yield: { u };
console.log(r.value, [rowsFlatMap, taskFlatMap].length);`,
    "6 2",
  ],
  // The type of what `inner` holds isn't known before the expansion, but that it is a Box is.
  "partly-known": [
    `${WITH_BOX}const t = { inner: Box.of("s") };
const r = seq: { a << Box.of(1); t << Box.of({ inner: Box.of(a) }); u << (seq: { v << t.inner; } yield: { v + 1 }); } yield: { u };
console.log(r.value, t.inner.value);`,
    "2 s",
  ],
  "group-in-seq": [
    `${WITH_BOX}const r = seq: {
  x << Box.of({ inner: Box.of("s"), n: 1 });
  par: { b << Box.of(2); k = 5; c << x.inner; d << (Box.of(x.n) as Box<number>); }
}
yield: { x.n + b + k + c.length + d };
console.log(r.value);`,
    "10",
  ],
  arrays: [
    `${DO}const r = par: { a << [1, 2]; b << ["x", "yy"]; k = 1; _ << [true, false]; } yield: { a * 10 + b.length + k };
const nested = seq: { values << [[7, 7, 7]]; par: { a << [1]; b << ["z"]; } } yield: { a + b + values.length };
const inside = seq: { values << [[7, 7]]; r << (par: { a << [1]; b << ["z"]; } yield: { a + b + values.length }); } yield: { r };
console.log(r.join(), nested.join(), inside.join());`,
    "12,12,13,13,22,22,23,23 1z3 1z2",
  ],
  "readonly-arrays": [
    `${DO}const n: readonly number[] = [1, 2], s: ReadonlyArray<string> = ["yy"];
const both = par: { a << n; b << s; } yield: { a + b.length };
const chained = seq: { a << n; if (a > 1) {} b << s; } yield: { a + b.length };
const t = { xs: [1] };
const hidden = seq: { t << [{ xs: n }]; u << (seq: { v << t.xs; } yield: { v + 1 }); } yield: { u };
console.log(both.join(), chained.join(), hidden.join(), t.xs.length);`,
    "3,4 4 2,3 1",
  ],
  // The order of the runtime instance, whatever the lengths.
  "array-lengths": [
    `${DO}import { parCombineArray } from "@typesugar/std/syntax/do";
const upTo = (k: number, from: number) => Array.from({ length: k }, (_, i) => from + i);
const lengths = [0, 1, 2, 3];
const wrong: string[] = [];
for (const i of lengths) for (const j of lengths) for (const k of lengths) {
  const [xs, ys, zs] = [upTo(i, 0), upTo(j, 10), upTo(k, 20)];
  const is = par: { x << xs; y << ys; z << zs; } yield: { [x, y, z] };
  if (JSON.stringify(is) !== JSON.stringify(parCombineArray.all([xs, ys, zs]))) wrong.push([i, j, k].join());
}
console.log("wrong:", wrong.length);`,
    "wrong: 0",
  ],
  iterables: [
    `${DO}const n: Iterable<number> = new Set([1, 2]);
const s: Iterable<string> = new Set(["yy"]);
const r = par: { a << n; b << s; } yield: { a + b.length };
const chained = seq: { a << n; b << s; } yield: { a + b.length };
const grouped = seq: { a << n; par: { b << n; c << s; } } yield: { a + b + c.length };
console.log([...r].join(), [...chained].join(), [...grouped].join());`,
    "3,4 3,4 4,5,5,6",
  ],
  "iterables-in-order": [
    `${DO}const log: string[] = [];
const letters = (s: string): Iterable<string> => {
  log.push("make " + s);
  return { *[Symbol.iterator]() { log.push("read " + s); yield* s; } };
};
const r = par: { a << letters("a"); b << letters("bc"); } yield: { a + b };
console.log([...r].join(), log.join());`,
    "ab,ac make a,make bc,read a,read bc",
  ],
  "async-iterables": [
    `${DO}async function* n(): AsyncIterable<number> { yield 1; yield 2; }
async function* s(): AsyncIterable<string> { yield "yy"; }
const r = seq: { a << n(); b << s(); } yield: { a + b.length };
for await (const x of r) console.log(x.toFixed(1));
const some = seq: { a << n(); if (a > 1) {} b << [10, 20]; } yield: { a + b };
for await (const x of some) console.log(x.toFixed(1));`,
    "3.0\n4.0\n12.0\n22.0",
  ],
};

/** Programs with a fault, or that need a type stated, and the error that each has. */
const faulty: Record<string, [source: string, error: string]> = {
  // TypeScript compares it with the outer `t`, whose instance is there.
  "no-instance-of-two-types-for-hidden-type": [
    `${CONV}const t = "outer";
const r = seq: { t << [true, false]; } yield: { conv(t) };`,
    "No instance found for `Conv<boolean, unknown>`",
  ],
  // Nothing has compared it with the `true` beside `t`.
  "instance-for-one-of-two-types-with-hidden-type": [
    `${CONV}function pair<A, B>(a: A, b: B, C: Conv<A, B> = implicit()): B[] { return [C.conv(a), b]; }
const t = "outer";
const r = seq: { t << [1, 2]; } yield: { pair(t, true) };`,
    "No instance found for `Conv<number, true>`",
  ],
  "wrong-use": [
    `${WITH_BOX}const r = par: { a << Box.of(1); b << Box.of("x"); } yield: { b.nope + a };`,
    "error TS2339: Property 'nope' does not exist on type 'string'",
  ],
  // `(b: Hidden) => …` would name nothing here, and `(n: typeof n) => …` itself.
  "type-out-of-reach": [
    `${WITH_BOX}const hidden = () => { class Hidden { private p = 1; get() { return this.p; } } return Box.of(new Hidden()); };
const r = par: { a << Box.of(1); b << hidden(); } yield: { b.nope + a };`,
    "error TS7006: Parameter 'b' implicitly has an 'any' type",
  ],
  // To the checker `v * v` and `-v` are numbers, and `(...args: [A]) => B` takes a list.
  "result-of-operator": [
    `${VEC}const w = v * v;
const r = par: { a << Box.of(1); b << Box.of(w); } yield: { a + b.x };`,
    "error TS7006: Parameter 'b' implicitly has an 'any' type",
  ],
  "result-of-negation": [
    `${VEC}const r = par: { a << Box.of(1); b << Box.of(-v); } yield: { a + b.x };`,
    "error TS7006: Parameter 'b' implicitly has an 'any' type",
  ],
  // `ap` takes a `Lazy<string | undefined>`, though `map` passes a string.
  "map-passes-less": [
    `${DO}class Lazy<A> {
  constructor(readonly value: A) {}
  map<B>(f: (a: NonNullable<A>) => B): Lazy<B> { return new Lazy(f(this.value!)); }
  ap<X, B>(this: Lazy<(x: X) => B>, x: Lazy<X>): Lazy<B> { return new Lazy(this.value(x.value)); }
}
const t = new Lazy<string | undefined>("x");
const r = par: { a << new Lazy(1); b << t; } yield: { a + String(b) };`,
    "error TS7006: Parameter 'b' implicitly has an 'any' type",
  ],
  "rest-callback": [
    `${DO}class Bag<A> {
  constructor(readonly value: A) {}
  map<B>(f: (...args: [A]) => B): Bag<B> { return new Bag(f(this.value)); }
  ap<X, B>(this: Bag<(x: X) => B>, x: Bag<X>): Bag<B> { return new Bag(this.value(x.value)); }
}
const r = par: { a << new Bag(1); b << new Bag("x"); } yield: { a + b };`,
    "error TS7006: Parameter 'b' implicitly has an 'any' type",
  ],
  "type-of-itself": [
    `${WITH_BOX}class Part { n = 1; }
const r = par: { a << Box.of(1); Part << Box.of(Part); } yield: { new Part().n + a };`,
    "error TS7006: Parameter 'Part' implicitly has an 'any' type",
  ],
  "no-ap": [
    `${DO}class Bag<A> {
  constructor(readonly value: A) {}
  map<B>(f: (a: A) => B): Bag<B> { return new Bag(f(this.value)); }
}
const r = par: {
  a << new Bag(1);
  b << new Bag("x");
} yield: { a + b };`,
    "(7,12): error TS2339: Property 'ap' does not exist on type 'Bag<",
  ],
  "group-without-methods": [
    `${DO}class Bag<A> {
  constructor(readonly value: A) {}
  flatMap<B>(f: (a: A) => Bag<B>): Bag<B> { return f(this.value); }
}
/** @impl import("@typesugar/std").FlatMap<Bag> */
const bagFlatMap: any = {};
const r = seq: {
  x << new Bag(1);
  par: {
    b << new Bag(2);
    c << new Bag("x");
  }
} yield: { x + b + c };`,
    "(11,14): error TS2339: Property 'map' does not exist on type 'Bag<number>'",
  ],
  "combine-without-all": [
    `${DO}class Bag<A> {
  constructor(readonly value: A) {}
}
/** @impl import("@typesugar/std").ParCombine<Bag> */
const bagParCombine: any = {};
const r = par: {
  a << new Bag(1);
  b << new Bag("x");
} yield: { a + b };`,
    "(8,12): error TS2339: Property 'map' does not exist on type 'Bag<number>'",
  ],
};

const COMMANDS = ["check", "check --strict", "build"];
const project = cliProjects();

/** Makes a project of `programs`, and gives what each command says about it. */
async function outcomes(name: string, programs: Record<string, [string, string]>) {
  const texts = Object.fromEntries(
    Object.entries(programs).map(([file, [text]]) => [`${file}.ts`, `${text}\nexport {};\n`])
  );
  const files = Object.keys(texts);
  const { dir, cli } = project(
    name,
    { ...texts, "box.ts": BOX, "user.ts": USER, ...NO_GUARD },
    { files }
  );
  const results = await Promise.all(COMMANDS.map((command) => cli(...command.split(" "))));
  return { dir, of: new Map(COMMANDS.map((command, i) => [command, results[i]])) };
}

/** No `import "typesugar/required"` in the programs: TS9705 is not under test. */
const NO_GUARD = {
  "package.json": JSON.stringify({ type: "module", typesugar: { requiredGuard: "off" } }),
};
const run = (dir: string, file: string) =>
  execFileSync(process.execPath, [path.join(dir, "out", file)], { encoding: "utf-8" }).trim();

describe.skipIf(!hasBuild)("do-notation in check and build", () => {
  let good: Awaited<ReturnType<typeof outcomes>>;
  let bad: Awaited<ReturnType<typeof outcomes>>;
  beforeAll(async () => {
    [good, bad] = await Promise.all([outcomes("valid", valid), outcomes("faulty", faulty)]);
  }, CLI_TIMEOUT);

  it.each(COMMANDS)("%s: no error in a program without a fault", (command) => {
    const { output, failed } = good.of.get(command)!;
    expect(output).not.toMatch(/(error|warning) TS/);
    expect(failed).toBe(false);
  });

  it.each(Object.entries(valid))("%s runs", (name, [, prints]) => {
    expect(run(good.dir, `${name}.js`)).toBe(prints);
  });

  it.each(COMMANDS.flatMap((command) => Object.keys(faulty).map((name) => [command, name])))(
    "%s: %s is an error",
    (command, name) => {
      const { output, failed } = bad.of.get(command)!;
      const own = output.split("\n").filter((line) => line.includes(`${name}.ts(`));
      expect(own.join("\n")).toContain(faulty[name][1]);
      expect(failed).toBe(true);
    }
  );

  it(
    "writes no types in a JavaScript file",
    async () => {
      const text = `${WITH_BOX}const g = seq: { z << [1]; par: { a << [1]; b << ["x"]; } } yield: { a + b.length + z };
const p = par: { a << Box.of(1); b << Box.of("x"); } yield: { a + b };
console.log(g.join(), p.value);\n`;
      const files = ["main.js"];
      const { dir, cli } = project(
        "javascript",
        { "main.js": text, "box.ts": BOX, ...NO_GUARD },
        { files, options: { allowJs: true } }
      );
      const { output, failed } = await cli("build");
      expect(output).not.toContain("error TS");
      expect(failed).toBe(false);
      expect(run(dir, "main.js")).toBe("3 1x");
    },
    CLI_TIMEOUT
  );
});
