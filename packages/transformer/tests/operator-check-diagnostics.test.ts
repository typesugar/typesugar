/**
 * `typesugar check` on typeclass operators other than `+` (review 5, item 6).
 *
 * TypeScript reports `a * b` on two objects as TS2362 (left operand) and
 * TS2363 (right operand), not TS2365, and the OperatorOverload suppression
 * rule covered only TS2365: the operators guide's headline example
 * (`a * b; a / b; a - b` on rationals) made `typesugar check` exit 1 although
 * the emitted `numericRational.mul(a, b)` is correct. TypeScript also types
 * `a * b` as `number`, so passing it on (`rationalToString(product)`) was a
 * TS2345. Each is suppressed exactly when the operator is rewritten; a real
 * error next to it is still reported.
 */

import { describe, it, expect, beforeAll, afterAll } from "vitest";
import * as fs from "fs";
import * as os from "os";
import * as path from "path";
import { spawnSync } from "child_process";
import { fileURLToPath } from "url";

const pkgRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const repoRoot = path.resolve(pkgRoot, "..", "..");
const cliPath = path.join(pkgRoot, "dist", "cli.js");
const hasBuild = fs.existsSync(cliPath);

function makeProject(files: Record<string, string>): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "typesugar-op-check-"));
  fs.symlinkSync(path.join(repoRoot, "node_modules"), path.join(dir, "node_modules"), "dir");
  fs.writeFileSync(
    path.join(dir, "tsconfig.json"),
    JSON.stringify({
      compilerOptions: {
        target: "ES2022",
        module: "NodeNext",
        moduleResolution: "NodeNext",
        strict: true,
        skipLibCheck: true,
        types: [],
        jsx: "react",
        jsxFactory: "h",
        outDir: "out",
        rootDir: "src",
      },
      include: ["src"],
    })
  );
  fs.writeFileSync(
    path.join(dir, "package.json"),
    JSON.stringify({ name: "fixture", private: true, type: "module" })
  );
  for (const [rel, content] of Object.entries(files)) {
    const p = path.join(dir, rel);
    fs.mkdirSync(path.dirname(p), { recursive: true });
    fs.writeFileSync(p, content);
  }
  return dir;
}

function check(dir: string): { status: number | null; output: string } {
  const r = spawnSync(process.execPath, [cliPath, "check"], {
    cwd: dir,
    encoding: "utf-8",
    stdio: ["ignore", "pipe", "pipe"],
    timeout: 120_000,
  });
  return { status: r.status, output: (r.stdout ?? "") + (r.stderr ?? "") };
}

const HEADER = `import "@typesugar/std/syntax/numeric/ops";
import "@typesugar/std/syntax/fractional/ops";
import { rational, rationalToString, type Rational } from "@typesugar/math";
const a = rational(1n, 2n);
const b = rational(1n, 3n);
const c = rational(1n, 4n);
`;

/** Components, with a JSX factory of their own. */
const JSX = `
interface Row { name: string; amount: Rational }
declare function h(...parts: unknown[]): unknown;
declare namespace h {
  namespace JSX { interface Element {} interface ElementChildrenAttribute { children: {} } }
}
declare function C(p: { v: Rational }): h.JSX.Element;
declare function Child(p: { children: Rational }): h.JSX.Element;
declare function R(p: { r: Row }): h.JSX.Element;
declare function Titled(p: { r: Row; title: string }): h.JSX.Element;
declare function Kid(p: { children: Row }): h.JSX.Element;
`;

describe.skipIf(!hasBuild)("typesugar check: rewritten *, /, - and their results", () => {
  let good: string;
  let bad: string;
  let args: string;
  let numeric: string;
  let overloads: string;
  let places: string;

  beforeAll(() => {
    good = makeProject({
      // The operators guide's headline example.
      "src/guide.ts": `${HEADER}
export const product = a * b;
export const quotient = a / b;
export const diff = a - b;
console.log(rationalToString(product), rationalToString(quotient), rationalToString(diff));
`,
      "src/chains.ts": `${HEADER}
export const r1 = a + b * c;
export const r2 = a - (b - c);
export const r3 = a * b - c / a;
const typed: Rational = a * b;
function half(x: Rational): Rational { return x / rational(2n, 1n); }
console.log(rationalToString(a * b), rationalToString(typed), rationalToString(half(r3)));
console.log(rationalToString(r1), rationalToString(r2));
`,
    });
    bad = makeProject({
      "src/bad.ts": `${HEADER}
interface V { x: number }
const v: V = { x: 1 };
export const notRewritten = v * v;
export const wrongTarget: string = a * b;
export const notARational = rationalToString(a < b);
`,
    });
    // tsc reports only the first failing argument of a call: suppressing the
    // TS2345 on a rewritten `a * b` must not hide the next one (review 6).
    args = makeProject({
      "src/args.ts": `${HEADER}
declare function g(x: Rational, y: string): void;
declare function two(x: Rational, y: Rational): void;
g(a * b, 5);
two(a * b, "x");
two(a * b, a + c);
g(a * b, "fine");
`,
    });
    // TypeScript types a rewritten a * b as number, so a number-typed use of
    // it had no error left once the operand errors were suppressed, and the
    // output threw (review 6).
    numeric = makeProject({
      "src/numeric.ts": `${HEADER}
export const fixed = (a * b).toFixed(2);
export const n: number = a * b;
export const sum: number = a + b;
export function ret(): number { return a / b; }
export const cmp = a * b > 0;
Math.sqrt(a - b);
export const ok1: Rational = a * b;
export const ok2 = rationalToString(a * b + c);
export const ok3 = \`\${rationalToString(a * b)}\`;
console.log(a * b, String(a + b));
`,
    });
    // Everywhere a value can go, not only a const, a `return` and an argument.
    places = makeProject({
      "src/fits.ts": `${HEADER}
interface Line { amount: Rational; note?: string; nested?: { share: Rational } }
declare function take(l: Line): void;
declare function each(rs: Rational[]): void;
declare function lazy(f: () => Rational): void;
export const field: Line = { amount: a * b, nested: { share: a / b } };
export function returned(): Line { return { amount: a - b }; }
export const arrow = (x: Rational): Rational => x * x;
export const toObject = (x: Rational): Line => ({ amount: (x * x) });
export const typed: (x: Rational) => Rational = (x) => x * x;
export const later = async (x: Rational): Promise<Rational> => x * x;
export const list: Rational[] = [a * b, a];
export const pair: [Rational, string] = [a * b, "x"];
export const either: Rational = a === b ? a * b : a;
export const oneOf = (x: Rational): Rational => (x === a ? a : x * x);
export class Total { sum: Rational = a * b; add(x: Rational = a * b): Rational { return x; } }
const amount = a * b;
export const short: Line = { amount };
export function* all(): Generator<Rational> { yield a * b; }
export let assigned: Line;
assigned = { amount: a * b };
take({ amount: a * b });
each([a * b]);
lazy(() => a * b);
export const squares: Rational[] = [a, b].map((x): Rational => x * x);
declare const maybe: Rational | undefined;
export const orElse: Rational = maybe ?? a * b;
export function orReturned(): Rational { return maybe || a * b; }
export function byDefault({ x = a * b }: { x?: Rational }): Rational { return x; }
declare function one(r: Rational): void;
declare function sum(...rs: Rational[]): void;
declare function two(r: Rational, l: Line): void;
declare function both(r: Rational, rs: Rational[], f: () => Rational): void;
one(a === b ? a * b : a);
sum(a, a * b);
two(a * b, { amount: a * b });
both(a * b, [a * b], () => a * b);
`,
      "src/jsx.tsx": `${HEADER}${JSX}
export const attribute = <C v={a * b} />;
export const child = <Child>{a * b}</Child>;
export const field = <R r={{ name: "x", amount: a * b }} />;
`,
      "src/wrong.ts": `${HEADER}
interface Row { name: string; amount: Rational; count: number }
export const r1: Row = { name: a * b, amount: 5, count: 1 };
export const r2: Row = { name: "x", amount: a * b, count: a * b };
export const f1 = (x: Rational): string => x * x;
export const f2 = (x: Rational): number => x * x;
export const l1: string[] = [a * b];
export const c1: Rational = a === b ? a * b : "no";
export const f3 = (): Rational => 5;
const count = a * b;
export const o1: { count: string } = { count };
`,
      // TypeScript stops at the first part of a literal or a call that doesn't
      // fit. Once that is a rewritten value, the next error has to be found.
      "src/rest.ts": `${HEADER}
interface Row { name: string; amount: Rational }
declare function take(r: { amount: Rational }, n: string): void;
declare function lazy(f: () => Rational, n: string): void;
export const missing: Row = { amount: a * b };
export const extra: Row = { name: "x", amount: a * b, more: 1 };
export const short: [Rational, string] = [a * b];
export const long: [Rational] = [a * b, 5];
export const spread: Row = { ...{ name: 5 }, amount: a * b };
export const nested: { r: Row } = { r: { amount: a * b } };
export function returned(): Row { return { amount: a * b }; }
export const arrow = (): Row => ({ amount: a * b });
take({ amount: a * b }, 5);
lazy(() => a * b, 5);
export const either: { v: Rational; w: string } | { v: string; w: number } = { v: a * b, w: 1 };
declare const maybe: string | undefined;
export const left: Rational = maybe ?? a * b;
declare function two(r: Rational, l: Row): void;
two(a * b, { amount: a * b, name: 5 });
export function byDefault({ row = { amount: a * b } }: { row?: Row }): string { return row.name; }
export const [first = { amount: a * b }]: Row[] = [];
declare function base(r: Row): new () => object;
export class Sub extends base({ amount: a * b }) {}
declare function tag(t: TemplateStringsArray, ...x: [{ amount: Rational }, string]): Row;
export const tagged = tag\`\${{ amount: a * b }} \${5}\`;
const products = [a * b];
export const otherBranch: Rational | number[] = a === b ? a * b : products;
export function otherReturned(): Rational | number[] { return a === b ? a * b : products; }
`,
      "src/restjsx.tsx": `${HEADER}${JSX}
export const attribute = <R r={{ amount: a * b }} />;
export const other = <Titled r={{ name: "x", amount: a * b }} />;
export const child = <Kid>{{ amount: a * b }}</Kid>;
export const spread = <R {...{ r: { amount: a * b } }} />;
`,
    });
    // With overloads, the contextual type is the overload TypeScript chose for
    // the `number` it sees; another may take the rewritten Rational (review 7).
    overloads = makeProject({
      "src/overloads.ts": `${HEADER}
function f(x: number): string;
function f(x: Rational): Rational;
function f(x: number | Rational): string | Rational { return typeof x === "number" ? String(x) : x; }
export const s3: Rational = f(a * b);
function g(x: number): string;
function g(x: string): string;
function g(x: number | string): string { return String(x); }
export const s4 = g(a * b);
function h(x: number): void;
function h(x: Rational, y: string): void;
function h(..._: unknown[]): void {}
h(a * b, "ok");
h(a * b, 5);
console.log(rationalToString(s3), s4);
`,
    });
  });

  afterAll(() => {
    for (const d of [good, bad, args, numeric, overloads, places]) {
      if (d) fs.rmSync(d, { recursive: true, force: true });
    }
  });

  it("the headline example and chains check clean", () => {
    const r = check(good);
    expect(r.output).not.toMatch(/error TS/);
    expect(r.status, r.output).toBe(0);
  });

  it("an operator that isn't rewritten, or a result that doesn't fit, is still an error", () => {
    const r = check(bad);
    expect(r.status).not.toBe(0);
    expect(r.output).toMatch(/bad\.ts\(10,\d+\): error TS2362/);
    expect(r.output).toMatch(/bad\.ts\(10,\d+\): error TS2363/);
    expect(r.output).toMatch(/bad\.ts\(11,\d+\): error TS2322/);
    expect(r.output).toMatch(/bad\.ts\(12,\d+\): error TS2345/);
  });

  it("an argument after a rewritten operator's is still checked", () => {
    const r = check(args);
    expect(r.status).not.toBe(0);
    const errors = r.output.split("\n").filter((l) => / error TS/.test(l));
    expect(errors).toHaveLength(2);
    expect(r.output).toMatch(
      /args\.ts\(10,10\): error TS2345: Argument of type '5' is not assignable to parameter of type 'string'/
    );
    expect(r.output).toMatch(
      /args\.ts\(11,12\): error TS2345: Argument of type '"x"' is not assignable to parameter of type 'Rational'/
    );
  });

  it("a rewritten value used as a number is an error", () => {
    const r = check(numeric);
    expect(r.status).not.toBe(0);
    const errors = r.output.split("\n").filter((l) => / error TS/.test(l));
    expect(r.output).toMatch(
      /numeric\.ts\(8,30\): error TS2339: Property 'toFixed' does not exist on type 'Rational'/
    );
    expect(r.output).toMatch(
      /numeric\.ts\(9,26\): error TS2322: Type 'Rational' is not assignable to type 'number'/
    );
    expect(r.output).toMatch(/numeric\.ts\(10,28\): error TS2322/);
    expect(r.output).toMatch(/numeric\.ts\(11,\d+\): error TS2322/);
    expect(r.output).toMatch(/numeric\.ts\(12,20\): error TS2365: Operator '>' cannot be applied/);
    expect(r.output).toMatch(/numeric\.ts\(13,11\): error TS2345: Argument of type 'Rational'/);
    expect(r.output).toMatch(/rewritten by typesugar/);
    expect(errors, r.output).toHaveLength(6);
  });

  it("a field, an arrow body, an element: an error where the result, or what is around it, doesn't fit", () => {
    const { output } = check(places);
    const errors = [...output.matchAll(/(\w+\.tsx?\(\d+,\d+\): error TS\d+)/g)].map((m) => m[1]);
    expect(errors, output).toEqual([
      "rest.ts(23,14): error TS2322",
      "restjsx.tsx(22,24): error TS2322",
      "wrong.ts(9,26): error TS2322",
      "wrong.ts(9,39): error TS2322",
      "wrong.ts(10,52): error TS2322",
      "wrong.ts(11,44): error TS2322",
      "wrong.ts(12,44): error TS2322",
      "wrong.ts(13,30): error TS2322",
      "wrong.ts(14,14): error TS2322",
      "wrong.ts(15,35): error TS2322",
      "wrong.ts(17,40): error TS2322",
      "rest.ts(11,14): error TS2741",
      "rest.ts(12,55): error TS2353",
      "rest.ts(13,14): error TS2322",
      "rest.ts(14,14): error TS2322",
      "rest.ts(15,14): error TS2322",
      "rest.ts(16,37): error TS2741",
      "rest.ts(17,35): error TS2741",
      "rest.ts(18,34): error TS2741",
      "rest.ts(19,25): error TS2345",
      "rest.ts(20,19): error TS2345",
      "rest.ts(21,14): error TS2322",
      "rest.ts(25,29): error TS2322",
      "rest.ts(26,29): error TS2741",
      "rest.ts(27,15): error TS2741",
      "rest.ts(29,31): error TS2345",
      "rest.ts(31,50): error TS2345",
      "rest.ts(33,14): error TS2322",
      "rest.ts(34,81): error TS2322",
      "restjsx.tsx(19,29): error TS2741",
      "restjsx.tsx(20,23): error TS2741",
      "restjsx.tsx(21,27): error TS2741",
    ]);
  });

  it("an overloaded callee: an error only when no overload takes the rewritten value", () => {
    const r = check(overloads);
    const errors = r.output.split("\n").filter((l) => / error TS/.test(l));
    // f(a * b): the Rational overload takes it, and returns a Rational (was a
    // false TS2345, and TypeScript's TS2322 for the string overload's result).
    expect(r.output).not.toMatch(/overloads\.ts\(11,/);
    // g(a * b): neither overload takes a Rational.
    expect(r.output).toMatch(
      /overloads\.ts\(15,\d+\): error TS2769: No overload matches this call/
    );
    // h(a * b, "ok") is fine; h(a * b, 5) is not.
    expect(r.output).not.toMatch(/overloads\.ts\(19,/);
    expect(r.output).toMatch(
      /overloads\.ts\(20,10\): error TS2345: Argument of type '5' is not assignable to parameter of type 'string'/
    );
    expect(errors, r.output).toHaveLength(2);
  });
});

describe.skipIf(!hasBuild)(
  "typesugar check: operators on a type parameter with its dictionary in scope",
  () => {
    // `(a + b) * k` on `a, b, k: A` with `c: Calc<A>` in scope is rewritten to
    // `c.multiply(c.add(a, b), k)`, an `A`: TypeScript's TS2365 / TS2363 on the
    // operators, and the TS2322 of returning their `number` as an `A`, go
    // with them. Without a dictionary in scope they are still errors.
    const CALC = `/** @typeclass */
export interface Calc<A> {
  /** @op + */ add(a: A, b: A): A;
  /** @op * */ multiply(a: A, b: A): A;
  /** @op < */ lessThan(a: A, b: A): boolean;
}
`;
    let good: string;
    let bad: string;

    beforeAll(() => {
      good = makeProject({
        "src/generic.ts": `${CALC}
export function addThenScale<A>(c: Calc<A>, a: A, b: A, k: A): A {
  return (a + b) * k;
}
export function adder<A>(calculator: Calc<A>) {
  return (a: A, b: A): A => a + b;
}
export function below<A>(c: Calc<A>, a: A, b: A): boolean {
  const sum: A = a + b;
  return sum < b;
}
`,
      });
      bad = makeProject({
        "src/generic.ts": `${CALC}
export function noDict<A>(a: A, b: A) {
  return a + b;
}
export function wrongResult<A>(c: Calc<A>, a: A, b: A): string {
  return a + b;
}
`,
      });
    });

    afterAll(() => {
      for (const d of [good, bad]) if (d) fs.rmSync(d, { recursive: true, force: true });
    });

    it("checks clean where the operators are rewritten", () => {
      const r = check(good);
      expect(r.output).not.toMatch(/ error TS/);
      expect(r.status, r.output).toBe(0);
    });

    it("still reports an operator with no dictionary, and a result that doesn't fit", () => {
      const r = check(bad);
      expect(r.output).toMatch(/generic\.ts\(9,10\): error TS2365/);
      expect(r.output).toMatch(
        /generic\.ts\(12,10\): error TS2322: Type .A. is not assignable to type .string./
      );
    });
  }
);

describe.skipIf(!hasBuild)("typesugar check: an instance for a similar type only", () => {
  // TypeScript's own "Property 'equals' does not exist" alone wouldn't say that
  // there is an instance, and why it isn't used.
  it("names the instance for an operator, a method, summon and implicit()", () => {
    const dir = makeProject({
      "src/memo.ts": `import { summon, implicit } from "typesugar";
import type { Eq } from "@typesugar/std";
import "@typesugar/std/syntax/eq/ops";
import "@typesugar/std/syntax/eq";
interface Note { text: string }
interface Memo { text: string; by?: string; tags?: Set<string> }
/** @impl Eq<Note> */
export const eqNote: Eq<Note> = {
  equals: (a, b) => a.text === b.text,
  notEquals: (a, b) => a.text !== b.text,
};
function same<A>(a: A, b: A, E: Eq<A> = implicit()): boolean { return E.equals(a, b); }
export function all(a: Memo, b: Memo) {
  return [
    a === b,
    a.equals(b),
    summon<Eq<Memo>>().equals(a, b),
    same(a, b),
  ];
}
`,
    });
    try {
      const { status, output } = check(dir);
      expect(status).not.toBe(0);
      const errors = output.split(/(?=^\S+memo\.ts\()/m).filter((e) => e.includes("error TS9001"));
      expect(
        errors.map((e) => /memo\.ts\((\d+),/.exec(e)?.[1]),
        output
      ).toEqual(["15", "16", "17", "18"]);
      for (const e of errors) expect(e).toContain("`eqNote` is for Note, which has no `by`");
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});
