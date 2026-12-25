/**
 * Objects and arrays that are frozen when they are made: what the prover takes from
 * a `Frozen` type, and that nothing changes the value afterwards.
 */

import * as ts from "typescript";
import { describe, it, expect, afterAll, beforeAll } from "vitest";
import * as contracts from "@typesugar/contracts";
import { contractsReportFor } from "@typesugar/core";
import { ContractProject } from "./helpers/contract-project.js";

const INTERVAL = `import "@typesugar/contracts/syntax";
import { frozen, refinement, type Frozen, type Refined } from "@typesugar/type-system";
export type Bounds = { lo: number; hi: number };
/** @refinement $.lo <= $.hi */
export type Interval = Frozen<Refined<Bounds, "Interval">>;
export const Interval = frozen(refinement<Bounds, "Interval">((i) => i.lo <= i.hi, "Interval"));
export const isInterval = (x: Bounds) => Interval.is(x);
export function width(i: Interval): number {
  requires: { (i.lo <= i.hi, "not an interval"); }
  return i.hi - i.lo;
}
`;

const project = new ContractProject(
  {
    "interval.ts": INTERVAL,
    "use.ts": `import "@typesugar/contracts/syntax";
import { forall } from "@typesugar/contracts";
import { freeze, Positive, unsafeFrozenRefine, type Frozen } from "@typesugar/type-system";
import { Interval, width } from "./interval.js";
export function changed(): number {
  const raw = { lo: 0, hi: 10 };
  const i = Interval.refine(raw);
  raw.hi = -5;
  return width(i);
}
export function changedByAlias(): number {
  const i = Interval.refine({ lo: 0, hi: 10 });
  const wide: { hi: number } = i;
  wide.hi = -5;
  return width(i);
}
export function changedUnsafe(): number {
  const raw = { lo: 0, hi: 10 };
  const i = unsafeFrozenRefine<Interval>(raw);
  raw.hi = -5;
  return width(i);
}
export function changedCopy(): number {
  const raw = { lo: 0, hi: 10 };
  const i = Interval.refine({ ...raw });
  raw.hi = -5;
  return width(i);
}
function total(xs: Frozen<Positive[]>): number {
  requires: { (forall(xs, (x) => x > 0), "not all positive"); }
  return xs.reduce((sum, x) => sum + x, 0);
}
export function changedElement(): number {
  const ps = [Positive.refine(1), Positive.refine(2)];
  const ns: number[] = ps;
  const xs = freeze(ps);
  ns[0] = -5;
  return total(xs);
}
export function changedElementOfCopy(): number {
  const ps = [Positive.refine(1), Positive.refine(2)];
  const ns: number[] = ps;
  const xs = freeze([...ps]);
  ns[0] = -5;
  return total(xs);
}
export function local(touch: () => void): number {
  const i = Interval.refine({ lo: 0, hi: 10 });
  if (i.hi > 5) {
    touch();
    assert: { i.hi > 5; }
  }
  return i.hi;
}
`,
    "plain.ts": `import "@typesugar/contracts/syntax";
import { refinement, type Refined } from "@typesugar/type-system";
import type { Bounds } from "./interval.js";
/**
 * @refinement $.lo <= $.hi
 * @frozen
 */
export type Plain = Refined<Bounds, "Plain">;
const Plain = refinement<Bounds, "Plain">((p) => p.lo <= p.hi, "Plain");
export function width(p: Plain): number {
  requires: { (p.lo <= p.hi, "not a plain interval"); }
  return p.hi - p.lo;
}
export function changed(): number {
  const raw = { lo: 0, hi: 10 };
  const p = Plain.refine(raw);
  raw.hi = -5;
  return width(p);
}
`,
    "either.ts": `import "@typesugar/contracts/syntax";
import type { Interval } from "./interval.js";
export function either(i: Interval | { hi: number }, touch: () => void): number {
  if (i.hi > 5) {
    touch();
    assert: { i.hi > 5; }
  }
  return i.hi;
}
`,
  },
  { lib: ["lib.es2022.d.ts", "lib.dom.d.ts"] }
);
/** Each statement is an error, or none is. */
const errorsOf = (statements: readonly string[]): string[] => {
  const source = (statement: string) => `import "@typesugar/contracts/syntax";
import { freeze, frozen, Vec, type Frozen, type Freezable, type Refined, type Refinement } from "@typesugar/type-system";
import { Interval, type Bounds } from "./interval.js";
declare const anyv: any;
declare const raw: Bounds;
declare const draft: Bounds;
declare const saved: Bounds | null;
declare const i: Interval;
declare global { namespace JSX { interface Element {} } }
declare function Width(p: Interval): JSX.Element;
declare function Wide(p: Bounds): JSX.Element;
export {};
${statement}
`;
  const nameOf = (statement: string, n: number) => `s${n}.${/\/>/.test(statement) ? "tsx" : "ts"}`;
  const files = Object.fromEntries(statements.map((s, n) => [nameOf(s, n), source(s)]));
  const many = new ContractProject(
    { "interval.ts": INTERVAL, ...files },
    { lib: ["lib.es2022.d.ts", "lib.dom.d.ts"], jsx: ts.JsxEmit.Preserve }
  );
  try {
    return statements.filter((s, n) => many.transform(nameOf(s, n)).errors.length > 0);
  } finally {
    many.dispose();
  }
};
const configure = (proveAtCompileTime: boolean) =>
  contracts.setContractConfig({ mode: "full", proveAtCompileTime });
beforeAll(() => configure(true));
afterAll(() => {
  configure(false);
  project.dispose();
});

describe("a check that a frozen type proves", () => {
  it("is removed, with the shape and the brand written once", () => {
    const { code, errors, warnings } = project.transform("interval.ts");
    expect([errors, warnings]).toEqual([[], []]);
    expect(code).not.toContain("not an interval");
  });

  it.each([true, false])("nothing can change the value first (proving: %s)", (isProving) => {
    configure(isProving);
    expect(project.transform("use.ts").errors).toEqual([]);
    const use = project.load("use.ts");
    expect(use.changed).toThrow(TypeError);
    expect(use.changedByAlias).toThrow(TypeError);
    expect(use.changedUnsafe).toThrow(TypeError);
    expect(use.changedCopy()).toBe(10);
    expect(use.changedElement).toThrow(TypeError);
    expect(use.changedElementOfCopy()).toBe(3);
    configure(true);
  });

  it("lasts for a local too, whatever runs", () => {
    expect(project.transform("use.ts").code).not.toContain("Assertion failed");
  });

  it("is removed in another package, by the .d.ts", () => {
    const built = project.build();
    expect(built["interval.d.ts"]).toContain('Frozen<Refined<Bounds, "Interval">>');
    // What `.is` narrows to has a type that a .d.ts can name.
    expect(built["interval.d.ts"]).toMatch(/isInterval: .* is Frozen<Refined<Bounds, "Interval">>/);
    const consumer = new ContractProject({
      "lib/interval.js": built["interval.js"],
      "lib/interval.d.ts": built["interval.d.ts"],
      "app.ts": `import "@typesugar/contracts/syntax";
import { Interval } from "./lib/interval.js";
export function app(i: Interval): number { requires: { i.lo <= i.hi; } return i.hi; }
`,
    });
    const { code, errors } = consumer.transform("app.ts");
    consumer.dispose();
    expect(errors).toEqual([]);
    expect(code).not.toContain("PreconditionError");
  });
});

describe("a value that may not be frozen", () => {
  it("keeps its check, and a @frozen tag on its type is reported", () => {
    const { code, warnings } = project.transform("plain.ts");
    expect(code).toContain("not a plain interval");
    expect(warnings).toEqual([expect.stringContaining("@frozen does nothing")]);
    expect(project.load("plain.ts").changed).toThrow("not a plain interval");
  });

  it("keeps its check where only one member of its union is", () => {
    const { either } = project.load("either.ts");
    const i = { hi: 10 };
    expect(() => either(i, () => (i.hi = 0))).toThrow("Assertion failed");
  });
});

describe("a value with a type that says it is frozen, and that nothing froze", () => {
  const WRONG = [
    // copies
    "export const c = structuredClone(i);",
    "export const c = structuredClone({ all: [i] });",
    "export const c = structuredClone(Vec.from([1, 2]));",
    "export const c = Object.assign({}, i, { hi: -5 });",
    "export const [c] = structuredClone([i]);",
    "export const { a: c } = structuredClone({ a: i });",
    "export const c = structuredClone(i) satisfies Bounds;",
    "export const c = [structuredClone(i)] satisfies Bounds[];",
    "export const c = saved ?? structuredClone(i);",
    "export const c = raw.lo ? structuredClone(i) : i;",
    "for (const c of structuredClone([i])) c.hi;",
    "export const [c] = [structuredClone(i)];",
    "export const { a: c } = { a: Object.assign({}, i, { hi: -5 }) };",
    "export const [c] = raw.lo ? [i] : [...[structuredClone(i)]];",
    "export const { f } = { f: () => structuredClone(i) };",
    // by another name
    "const copy = structuredClone; export const c = copy(i);",
    "const kit = { copy: structuredClone }; export const c = kit.copy(i);",
    "const { assign: put } = Object; export const c = put({}, i, { hi: -5 });",
    "declare const either: typeof structuredClone & { x: 1 }; export const c = either(i);",
    "const clone = structuredClone<Interval>; export const c = clone(i);",
    "type Fn = typeof structuredClone; interface Cloner extends Fn {} declare const f: Cloner; export const c = f(i);",
    // `satisfies` compares the types, and leaves the copy's as it is
    "export const c = { f: () => structuredClone(i) } satisfies { f: () => Bounds };",
    "export const c = { f() { return structuredClone(i); } } satisfies { f(): Bounds };",
    "export const c = { ...{ a: structuredClone(i) } } satisfies { a: Bounds };",
    "export const c = { a: structuredClone(i) } as const satisfies { a: Bounds };",
    "export const c = structuredClone({ a: i }).a;",
    "export const c = structuredClone([i]).at(0);",
    "export const c = { ...structuredClone({ a: i }), b: 1 };",
    // a variable with no type of its own takes the copy's
    "export function f() { let c; c = structuredClone(i); return c; }",
    "export function f() { const a = []; a.push(structuredClone(i)); return a; }",
    "export function f() { const a = []; a[0] = structuredClone(i); return a; }",
    "export function f() { let wide: Bounds; const c = (wide = structuredClone(i)); return c; }",
    // copies of a type parameter's value
    "export const f = <T extends Interval>(x: T) => ({ ...x, hi: -5 });",
    "export const f = <T extends Interval>(x: T) => { const { ...c } = x; return c; };",
    "export const f = <T extends Interval>(x: T) => structuredClone(x);",
    "export const f = <T extends Interval>(x: T) => Object.assign({}, x, { hi: -5 });",
    "export const f = <T extends Freezable>(x: Frozen<T>) => ({ ...x });",
    "export const f = <T extends Interval | Bounds>(x: T) => ({ ...x });",
    "export const f = <T extends Interval | Bounds>(x: T) => structuredClone(x);",
    "export const f = <T extends Interval>(x: T): T => { const c: Pick<T, keyof T> = { ...x }; return c; };",
    "export const f = <T extends Interval>(x: T) => <Width {...x} hi={-5} />;",
    // a refined value may have changed before it is frozen
    "export const f = <T extends object>(x: T) => freeze(x);",
    "export const f = <T extends Bounds>(x: T) => freeze({ ...x });",
    "export const f = <T extends Bounds>(r: Refinement<T, 'A'>) => frozen(r);",
    // casts and any
    "export const c = raw as Frozen<Bounds>;",
    "export const c = raw as Interval;",
    "export const c: Frozen<Bounds> = anyv;",
    "export const c: { f: Frozen<Bounds> } = { f: anyv };",
    "export const c: Interval = { ...anyv };",
    "export const c: Interval = { ...anyv, lo: 0, hi: -5 };",
    "export const c = { ...anyv } as Interval;",
    "export const c: Frozen<number[]> = freeze(anyv);",
    "export const f = <T extends object>(x: T) => { const cool = freeze<T>; return cool(x); };",
  ];
  const RIGHT = [
    "export const c = Interval.refine(structuredClone(i));",
    "export const c = Interval.from(Object.assign({}, i, { hi: 5 }));",
    "export const c = freeze(structuredClone([1, 2]));",
    "export const c: Bounds = structuredClone(i);",
    "export const c: Bounds = saved ?? structuredClone(i);",
    "export const c: { a: Bounds } = structuredClone({ a: i });",
    "export const { a: { hi } } = structuredClone({ a: i });",
    "export const [{ hi }] = [structuredClone(i)];",
    "export const f = (): Bounds => ({ ...structuredClone(i) });",
    "export function f(): Bounds { return structuredClone(i); }",
    "export const c: { f(): Bounds } = { f() { return structuredClone(i); } };",
    "export const c: () => Bounds[] = () => [structuredClone(i)];",
    "export const f = ({ a = structuredClone(i) }: { a?: Bounds }) => a;",
    "Object.assign(draft, i);",
    "export class Copy { lo = 0; hi = 0; constructor(v: Interval) { Object.assign(this, v); } }",
    "export const c = Object.assign(i, {});",
    "export const c = Object.assign({}, { i });",
    "export const c = structuredClone([raw]);",
    "export const c = { ...i, hi: 5 };",
    "export const { ...c } = i;",
    "export const f = <T extends Bounds>(x: T) => ({ ...x });",
    "export const f = <T extends Bounds & Freezable>(x: T): Frozen<T> => freeze(x);",
    "export const f = <T extends Freezable>(r: Refinement<T, 'A'>) => frozen(r);",
    "export const f = <T>(xs: T[]): Frozen<T[]> => freeze([...xs]);",
    "export const f = <T extends Freezable>(x: T) => anyv as T;",
    "export const f = <T extends Interval>(x: T) => <Wide {...x} />;",
    "export function f() { let wide: Bounds; wide = structuredClone(i); return wide; }",
    "console.log(structuredClone(i)); anyv.save(structuredClone(i));",
    "const store = anyv; store.save(structuredClone(i));",
    "export const c = structuredClone(i).hi; export const d = structuredClone([1])[0];",
    "export const c = { ...structuredClone(i), hi: 3 };",
    "export const c = (Object.assign(draft, i), draft); void structuredClone(i);",
    "export const c: { readonly a: Bounds } = { a: structuredClone(i) } as const;",
    "export const c = i as Bounds;",
    "export const c = i as Frozen<Bounds>;",
    "export const c: { f: Frozen<Bounds> } = { f: i };",
  ];

  it("is an error", () => expect(errorsOf(WRONG)).toEqual(WRONG));

  it("is none of a value that is frozen, or has a type of its own", () => {
    expect(errorsOf(RIGHT)).toEqual([]);
  });

  it("the error says what to do with it", () => {
    const of = (code: string) => {
      const one = new ContractProject({ "interval.ts": INTERVAL, "a.ts": code });
      const { errors } = one.transform("a.ts");
      one.dispose();
      return errors;
    };
    const IMPORTS = `import type { Frozen } from "@typesugar/type-system";\n`;
    expect(of(`${IMPORTS}export const c = [1] as Frozen<number[]>;`)).toEqual([
      expect.stringMatching(/the frozen type Frozen<number\[\]>.*Use freeze\(value\)/),
    ]);
  });
});

describe("the contracts report", () => {
  it("lists where a refined type is defined, and where a value is not tested", () => {
    for (const file of ["interval.ts", "plain.ts", "use.ts"]) project.transform(file);
    const { uncheckedRoutes } = contractsReportFor(project.program);
    const routes = uncheckedRoutes.map((r) => [r.route, r.type]).sort();
    expect(routes).toEqual([
      ["refinement", expect.stringContaining("Refinement<")],
      ["refinement", expect.stringContaining("Refinement<")],
      ["unsafeFrozenRefine", expect.stringContaining("Interval")],
    ]);
  });
});
