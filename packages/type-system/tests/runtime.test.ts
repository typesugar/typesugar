/**
 * Runtime / type-level tests for @typesugar/type-system.
 */
import { describe, it, expect } from "vitest";
import {
  createStateMachine,
  createBuilder,
  Vec,
  isVec,
  opaqueModule,
  MaxLength,
  registerPure,
  registerEffect,
  getEffectAnnotation,
  checkEffectCall,
} from "../src/index.js";
import { typeErrors } from "./helpers.js";

describe("TSP-2: createStateMachine tracks the state", () => {
  type Def = {
    closed: { open: "opened" };
    opened: { close: "closed" };
  };
  const make = () =>
    createStateMachine<Def, { n: number }>({
      initial: "closed",
      initialData: { n: 0 },
      states: { closed: { open: "opened" }, opened: { close: "closed" } },
      transitions: {
        open: (d) => ({ n: d.n + 1 }),
        close: (d) => ({ n: d.n + 1 }),
      },
    });

  it("moves to the target state", () => {
    const M = make();
    const b = M.open(M.create());
    expect(b.state).toBe("opened");
    expect(M.is(b, "opened")).toBe(true);
    expect(b.data.n).toBe(1);
    expect(M.close(b).state).toBe("closed");
  });

  it("rejects a transition that is not valid in the current state", () => {
    const M = make();
    const b = M.open(M.create());
    expect(() => M.open(b)).toThrow(/not valid in state "opened"/);
  });

  it("rejects transition names that collide with module methods", () => {
    expect(() =>
      createStateMachine<{ a: { create: "a" } }, {}>({
        initial: "a",
        initialData: {},
        states: { a: { create: "a" } },
        transitions: { create: (d) => d } as any,
      })
    ).toThrow(/reserved/);
  });
});

describe("TSP-6: Vec length invariant", () => {
  it("Vec is immutable", () => {
    const v = Vec.from([1, 2, 3]);
    expect(() => (v as any).push(4)).toThrow(TypeError);
    expect(Vec.length(v)).toBe(3);
    expect(isVec(v)).toBe(true);
  });

  it("Vec.from with an explicit length checks it", () => {
    expect(() => Vec.from([1, 2], 3)).toThrow(/length mismatch/);
    expect(Vec.length(Vec.from([1, 2, 3], 3))).toBe(3);
  });

  it("derived vecs are immutable too", () => {
    const v = Vec.cons(0, Vec.from([1, 2]));
    expect(() => (v as any).pop()).toThrow(TypeError);
  });

  it("isVec says of the elements only what the value's type says", () => {
    const header = `import { isVec, Vec, type Positive } from "@typesugar/type-system";
declare const value: unknown;
declare const numbers: Vec<number, 2>;
declare const positives: readonly Positive[];
`;
    expect(
      typeErrors(`${header}
if (isVec(value)) { const v: Vec<unknown, number> = value; }
if (isVec(positives)) { const v: Vec<Positive, number> = positives; }
if (isVec(numbers)) { const v: Vec<number, 2> = numbers; }
`)
    ).toEqual([]);
    expect(typeErrors(`${header}isVec<Positive>(value);`)).not.toEqual([]);
    expect(typeErrors(`${header}isVec<Positive>(numbers);`)).not.toEqual([]);
  });

  it("a short array is not accepted as a longer Vec at the type level", () => {
    const errs = typeErrors(`import { Vec } from "@typesugar/type-system";
export const v: Vec<number, 3> = Vec.from([1, 2]);
`);
    expect(errs.length).toBeGreaterThan(0);
  });

  it("push is not available on the Vec type", () => {
    const errs = typeErrors(`import { Vec } from "@typesugar/type-system";
const v = Vec.from([1, 2, 3]);
v.push(4);
`);
    expect(errs.join("\n")).toMatch(/push/);
  });

  it("tuple inference gives the exact length", () => {
    const errs = typeErrors(`import { Vec } from "@typesugar/type-system";
export const v: Vec<number, 3> = Vec.from([1, 2, 3]);
export const w: Vec<number, 2> = Vec.from([1, 2], 2);
`);
    expect(errs).toEqual([]);
  });

  it("a generic call does not take the length from the type it is later given", () => {
    const errs = typeErrors(`import { Vec } from "@typesugar/type-system";
const mk = <T extends number[]>(t: T) => Vec.from(t);
const pair = <T extends readonly [number, number]>(t: T) => Vec.from(t);
declare const t: [number, number];
export const v: Vec<number, 2> = mk(t);
export const w: Vec<number, 2> = pair(t);
export const any: Vec<number, number> = mk(t);
`);
    expect(errs).toHaveLength(2);
    expect(errs.join("\n")).toMatch(/Vec<number, number>/);
  });

  it("a mutable tuple's type does not give the length: push changes it", () => {
    const errs = typeErrors(`import { Vec } from "@typesugar/type-system";
const t: [number, number] = [1, 2];
t.push(3);
export const v: Vec<number, 2> = Vec.from(t);
`);
    expect(errs.join("\n")).toMatch(/Vec<number, number>/);
    expect(
      typeErrors(`import { Vec } from "@typesugar/type-system";
declare const t: [number, number];
declare const r: readonly [number, number];
export const checked: Vec<number, 2> = Vec.from(t, 2);
export const fixed: Vec<number, 2> = Vec.from(r);
export const objects: Vec<{ a: number }, 1> = Vec.from([{ a: 1 }]);
export const none: Vec<number, 0> = Vec.from([]);
`)
    ).toEqual([]);
  });
});

describe("TSP-7: opaqueModule brands are distinct", () => {
  it("values of two opaque modules over the same Repr are not interchangeable", () => {
    const errs = typeErrors(`import { opaqueModule } from "@typesugar/type-system";
const UserId = opaqueModule<number, "UserId">("UserId")({ next: (n: number) => n + 1 });
const OrderId = opaqueModule<number, "OrderId">("OrderId")({ next: (n: number) => n + 1 });
OrderId.next(UserId.create(1));
`);
    expect(errs.join("\n")).toMatch(/not assignable/);
    expect(errs.join("\n")).not.toMatch(/type argument/);
  });

  it("op results are not retyped as validated opaque values", () => {
    const errs = typeErrors(`import { opaqueModule, type Opaque } from "@typesugar/type-system";
const Pos = opaqueModule<number, "Pos">("Pos", (n) => n > 0)({ negate: (n: number) => -n });
const p: Opaque<number, "Pos"> = Pos.negate(Pos.create(5));
`);
    expect(errs.join("\n")).toMatch(/not assignable/);
    expect(errs.join("\n")).not.toMatch(/type argument/);
  });

  it("runtime still works", () => {
    const M = opaqueModule<number, "M">("M", (n) => n > 0)({ dbl: (n: number) => n * 2 });
    expect(M.dbl(M.create(2))).toBe(4);
    expect(() => M.create(-1)).toThrow();
  });
});

describe("TSP-14: createBuilder branches are independent", () => {
  it("set returns a new builder", () => {
    const B = createBuilder<{ a: number }>();
    const b1 = B.set("a", 1);
    const b2 = B.set("a", 2);
    expect(b1.partial()).toEqual({ a: 1 });
    expect(b2.partial()).toEqual({ a: 2 });
    expect(B.partial()).toEqual({});
  });
});

describe("TSP-15: refinement brands and Vec arithmetic", () => {
  it("MaxLength brands carry their bound", () => {
    const errs = typeErrors(`import { MaxLength } from "@typesugar/type-system";
const Max5 = MaxLength<number, 5>(5);
const Max100 = MaxLength<number, 100>(100);
const x = Max100.refine([1, 2]);
export const y: ReturnType<typeof Max5.refine> = x;
`);
    expect(errs.join("\n")).toMatch(/not assignable/);
    expect(errs.join("\n")).not.toMatch(/type argument/);
  });

  it("composeRefinements returns a usable (non-never) brand", () => {
    const errs =
      typeErrors(`import { composeRefinements, Positive, Int, type Refined } from "@typesugar/type-system";
const PosInt = composeRefinements(Positive, Int, "PosInt");
export const v: Refined<number, "PosInt"> = PosInt.refine(3);
export const w: Refined<number, "Other"> = PosInt.refine(3);
`);
    // Exactly one error: the "Other" assignment. A `never` brand would make both succeed.
    expect(errs.length).toBe(1);
    expect(errs[0]).toMatch(/not assignable/);
  });

  it("Min / Vec.take keep a literal length", () => {
    const errs = typeErrors(`import { Vec, type Min } from "@typesugar/type-system";
export const m: Min<3, 7> = 3;
export const m2: Min<7, 3> = 3;
const t = Vec.take(Vec.from([1, 2, 3]), 2);
export const n: 2 = Vec.length(t);
`);
    expect(errs).toEqual([]);
  });

  it("MaxLength runtime check uses the bound", () => {
    const Max2 = MaxLength<number, 2>(2);
    expect(Max2.is([1, 2])).toBe(true);
    expect(Max2.is([1, 2, 3])).toBe(false);
  });
});

describe("docs C#12: Newtype base-type extraction", () => {
  it("wrap / newtypeCtor / unwrap accept and return the base type", () => {
    const errs =
      typeErrors(`import { type Newtype, wrap, unwrap, newtypeCtor, validatedNewtype } from "@typesugar/type-system";
type UserId = Newtype<number, "UserId">;
type Email = Newtype<string, "Email">;
type Meters = Newtype<number, "Meters">;
type Feet = Newtype<number, "Feet">;
export const id = wrap<UserId>(42);
export const raw: number = unwrap(id);
export const mkUserId = newtypeCtor<UserId>();
export const id2: UserId = mkUserId(42);
export const mkEmail = newtypeCtor<Email>();
export const e: Email = mkEmail("a@b");
export const mkE2 = validatedNewtype<Email>((s) => s.includes("@"));
function calculateArea(width: Meters, height: Meters): number {
  return unwrap(width) * unwrap(height);
}
export const area = calculateArea(wrap<Meters>(10), wrap<Meters>(5));
`);
    expect(errs).toEqual([]);
  });

  it("still rejects mixing brands and raw values", () => {
    const errs = typeErrors(`import { type Newtype, wrap } from "@typesugar/type-system";
type UserId = Newtype<number, "UserId">;
type Meters = Newtype<number, "Meters">;
type Feet = Newtype<number, "Feet">;
function getUser(id: UserId): number { return id; }
function calculateArea(width: Meters, height: Meters): number { return width * height; }
getUser(42);
calculateArea(wrap<Meters>(10), wrap<Feet>(5));
export const s = wrap<UserId>("x");
`);
    expect(errs.length).toBe(3);
  });
});

describe("type-level predicates", () => {
  it("Extends is not distributive: never and unions give a plain true/false", () => {
    // `A extends B ? ...` with a naked A distributes: Extends<never, X> was
    // `never` and Extends<string | number, string> was `boolean`, so
    // typeAssert<Extends<never, string>>() failed and Not<Extends<...>> lied.
    const errs = typeErrors(`import type { Extends, Not, Equal } from "@typesugar/type-system";
const a: Equal<Extends<never, string>, true> = true;
const b: Equal<Extends<string | number, string>, false> = true;
const c: Equal<Extends<"a" | "b", string>, true> = true;
const d: Equal<Not<Extends<string, never>>, true> = true;
const e: Equal<Not<Extends<null, undefined>>, true> = true;
export { a, b, c, d, e };
`);
    expect(errs).toEqual([]);
  });
});

describe("BaseOf strips the brand, so widen<Target>(value) type-checks", () => {
  // BaseOf<NonNegative> inferred the whole `number & { brand }` (the brand
  // `string` in the pattern did not match the literal brand), so widen's
  // parameter required the TARGET's brand and the documented
  // `widen<NonNegative>(pos)` was a type error (contracts-refined showcase).
  it("BaseOf of a refined number is number", () => {
    const errs =
      typeErrors(`import type { BaseOf, NonNegative, Refined } from "@typesugar/type-system";
export const n: BaseOf<NonNegative> = 1;
export const o: BaseOf<Refined<{ a: number }, "X">> = { a: 1 };
export const u: BaseOf<string> = "plain types are their own base";
`);
    expect(errs).toEqual([]);
  });

  it("widen<NonNegative>(Positive.refine(42))", () => {
    const errs = typeErrors(`import { Positive, NonNegative, widen } from "@typesugar/type-system";
const pos = Positive.refine(42);
export const nn: NonNegative = widen<NonNegative>(pos);
`);
    expect(errs).toEqual([]);
  });

  it("widen still rejects a value with a different base type", () => {
    const errs = typeErrors(`import { NonEmpty, NonNegative, widen } from "@typesugar/type-system";
declare const s: NonEmpty;
export const nn: NonNegative = widen<NonNegative>(s);
`);
    expect(errs.length).toBeGreaterThan(0);
  });
});

describe("runtime effect annotations are keyed by function identity", () => {
  // Two modules that each export a save: same name, different functions.
  const moduleA = { save: (x: string) => x.toUpperCase() };
  const moduleB = { save: (x: string) => x.toLowerCase() };
  Object.defineProperty(moduleA.save, "name", { value: "save" });
  Object.defineProperty(moduleB.save, "name", { value: "save" });

  it("keeps same-named functions from different modules apart", () => {
    const render = (s: string) => s;
    registerPure(render);
    registerPure(moduleA.save);
    registerEffect(moduleB.save, ["io"]);
    expect(getEffectAnnotation(moduleA.save)?.pure).toBe(true);
    expect(getEffectAnnotation(moduleB.save)?.effects.has("io")).toBe(true);
    expect(checkEffectCall(render, moduleA.save)).toBeUndefined();
    expect(checkEffectCall(render, moduleB.save)).toMatch(
      /cannot call @effect\("io"\) function 'save'/
    );
    expect(moduleA.save("a") + moduleB.save("B")).toBe("Ab");
  });

  it("finds a function through an alias (a renamed import binds the same value)", () => {
    const { save: persist } = moduleB;
    const alias = persist;
    const caller = () => alias("x");
    registerPure(caller);
    expect(getEffectAnnotation(alias)).toBe(getEffectAnnotation(moduleB.save));
    expect(checkEffectCall(caller, alias)).toMatch(/cannot call/);
  });

  it("gives the same verdict whichever function is registered first", () => {
    const verdict = (order: "caller-first" | "callee-first") => {
      const caller = function caller() {};
      const callee = function callee() {};
      if (order === "caller-first") {
        registerEffect(caller, ["async"]);
        registerEffect(callee, ["io", "async"]);
      } else {
        registerEffect(callee, ["io", "async"]);
        registerEffect(caller, ["async"]);
      }
      return checkEffectCall(caller, callee);
    };
    expect(verdict("caller-first")).toBe(verdict("callee-first"));
    expect(verdict("caller-first")).toMatch(/effects \[io\] not declared in 'caller/);
  });

  it("does not match an unregistered function by name", () => {
    const save = () => {};
    expect(getEffectAnnotation(save)).toBeUndefined();
  });
});
