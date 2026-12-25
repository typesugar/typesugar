/**
 * An `@impl` tag has to name the type beside it (PEP-073 Wave 0, TS9012). On
 * 0.5.0 a tag that names another type was accepted, and `summon<Eq<A>>()`
 * returned the `Eq<B>` under it.
 */
import { describe, it, expect } from "vitest";
import * as std from "@typesugar/std";
import { run, transformAll, transformErrors } from "./external-types-harness.js";

const HEAD = `import { derived, summon } from "typesugar";
import type { Eq, Ord } from "@typesugar/std";
import * as geo from "./geo";
import type { Point as Pt, POther } from "./geo";
interface P { a: string }
interface Q { b: string }
interface R { c: string }
interface Box<T, U = string> { t: T; u: U }
type Maybe<T> = T | null;
type Same<T> = T extends unknown ? T : never;
type QEq = Eq<Q>;
enum Color { Red, Blue }
enum One { Only }
/** @typeclass */
interface Functor<F> { readonly map: (fa: unknown, f: unknown) => F | undefined }
interface TypeFunction { readonly __kind__: unknown; readonly _: unknown }
class Real<T> { value!: T }
class Row<T extends object> { row!: T }
interface RealF extends TypeFunction { readonly _: Real<this["__kind__"]> }
interface RowF extends TypeFunction { readonly _: this["__kind__"][] }
interface MaybeF extends TypeFunction { readonly _: Maybe<this["__kind__"]> }
interface Either<E, A> { left?: E; right?: A }
interface EitherF<E> extends TypeFunction { readonly _: Either<E, this["__kind__"]> }
interface OtherF extends TypeFunction { readonly _: Box<this["__kind__"]> }
interface RealTag { readonly _tag: "Real" }
interface FunctorOfReal { readonly map: Functor<RealF>["map"] }
`;
/** Its `P` is another type than main.ts's. */
const GEO = `import type { Eq } from "@typesugar/std";
export interface Point { x: number }
export interface Other { y: number }
interface P { z: number }
export type POther = Eq<P>;
`;

const diagnose = (source: string) =>
  transformAll({ "geo.ts": GEO, "main.ts": HEAD + source }).diagnostics["main.ts"] ?? [];

describe("a long tag and the type beside it", () => {
  it.each([
    ["Eq<P>", "Eq<P>"],
    ["Eq<boolean | string>", "Eq<string | boolean>"],
    ["Eq<[a: string, b?: number]>", "Eq<[string, number?]>"],
    ["Eq<readonly [string, ...number[]]>", "Eq<readonly [string, ...number[]]>"],
    ["Eq<Maybe<string> | Color>", "Eq<Color | string | null>"],
    ["Eq<Color>", "Eq<Color>"],
    ["Eq<One>", "Eq<One>"],
    ["Eq<One | null>", "Eq<One | null>"],
    ["Eq<Color.Red>", "Eq<Color.Red>"],
    ["Eq<{ a: string; b?: number | boolean }>", "Eq<{ a: string; b?: boolean | number }>"],
    ["Eq<(a: string) => void>", "Eq<(a: string) => void>"],
    ["Eq<Same<P>[]>", "Eq<P[]>"],
    ["Eq<Array<number>>", "Eq<number[]>"],
    ["Eq<ReadonlyArray<number>>", "Eq<readonly number[]>"],
    ["Eq<Set<string>>", "Eq<Set<string>>"],
    ["Eq<Map<string, P[]>>", "Eq<Map<string, P[]>>"],
    ["Eq<Box<number>>", "Eq<Box<number, string>>"],
    ["Eq<Q>", "QEq"],
    ["Eq<geo.Point>", "Eq<geo.Point>"],
    // Another text for the same type: a renamed import.
    ["Eq<geo.Point>", "Eq<Pt>"],
    ["Eq<Pt>", "Eq<geo.Point>"],
    ['Eq<import("./geo").Point>', "Eq<geo.Point>"],
    ['import("@typesugar/std").Eq<P>', "Eq<P>"],
    ['Eq<"a" | 1 | true>', 'Eq<1 | true | "a">'],
    ['Eq<string | "a">', "Eq<string>"],
    ["Functor<Real>", "Functor<RealF>"],
    ["Functor<RealF>", "Functor<RealF>"],
    ["Functor<Array>", "Functor<RowF>"],
    ["Functor<Maybe>", "Functor<MaybeF>"],
    ["Functor<Either<string>>", "Functor<EitherF<string>>"],
    // An argument that the tag leaves out, and that has no default, is any type.
    ["Functor<Real>", "Functor<Real<unknown>>"],
    ["Functor<Real>", "Functor<Real<any>>"],
    ["Functor<Row>", "Functor<Row<object>>"],
    // `any` says nothing, so the tag decides.
    ["Functor<Real>", "Functor<any>"],
    ["Eq<Box<P>>", "Eq<Box<any, any>>"],
    // TypeScript reports the missing type.
    ["Eq<Undeclared>", "Eq<Undeclared>"],
    // Nothing to compare: the tag decides.
    ["Functor<Real>", "FunctorOfReal"],
  ])("agree: @impl %s beside %s", (tag, type) => {
    const found = diagnose(`/** @impl ${tag} */\nexport declare const instance: ${type};`);
    expect(found.filter((m) => m.includes("TS9012"))).toEqual([]);
  });

  it.each([
    ["Eq<P>", "Eq<Q>"],
    ["Eq<P>", "QEq"],
    ["Ord<P>", "Eq<P>"],
    ["Eq<Partial<R>>", "Eq<R>"],
    ["Eq<() => string>", "Eq<R>"],
    ["Eq<boolean | number>", "Eq<P | boolean>"],
    ["Eq<[string, number]>", "Eq<[P, number?]>"],
    ["Eq<Set<string>>", "Eq<Set<number>>"],
    ["Eq<number[]>", "Eq<readonly number[]>"],
    ["Eq<One>", "Eq<Color>"],
    ["Eq<Color>", "Eq<One>"],
    ["Eq<geo.Other>", "Eq<geo.Point>"],
    // The same text, `Eq<P>`, for two types of one name.
    ["Eq<P>", "POther"],
    ["Eq<Mistyped>", "Eq<P>"],
    ["Functor<Real>", "Functor<OtherF>"],
    ["Functor<Real>", "Functor<Real<string>>"],
    ["Functor<Real>", "Functor<unknown>"],
    ["Eq<Real>", "Eq<Real<string>>"],
    ["Eq<Box<number>>", "Eq<Box<number, unknown>>"],
    // Only a text, "Real", links the two.
    ["Functor<Real>", "Functor<RealTag>"],
  ])("differ: @impl %s beside %s", (tag, type) => {
    const found = diagnose(`/** @impl ${tag} */\nexport declare const instance: ${type};`);
    expect(found).toEqual([
      `error: [TS9012] This @impl tag can't work: it says ${tag}, but the type of instance is ` +
        `${type}\n  = help: Write /** @impl */, which reads the type beside it, or correct the type`,
    ]);
  });

  it("compares with the value where there is no annotation", () => {
    const value = (type: string) => `{ equals: () => true, notEquals: () => false } as ${type}`;
    expect(diagnose(`/** @impl Eq<P> */\nexport const eqP = ${value("Eq<P>")};`)).toEqual([]);
    expect(diagnose(`/** @impl Eq<P> */\nexport const eqP = ${value("Eq<Q>")};`)).toEqual([
      "error: [TS9012] This @impl tag can't work: it says Eq<P>, but the type of eqP is Eq<Q>\n" +
        "  = help: Write /** @impl Eq<Q> */",
    ]);
    expect(diagnose(`/** @impl Eq<P> */\nexport const eqP = derived<Eq<Q>>();`)).toEqual([
      "error: [TS9012] This @impl tag can't work: it says Eq<P>, but the type of eqP is Eq<Q>\n" +
        "  = help: Write /** @impl Eq<Q> */",
    ]);
  });
});

describe("a tag that names no instance", () => {
  it("is an error where nothing beside it says the type", () => {
    expect(diagnose(`/** @impl */\nexport const eqP = { equals: () => true };`)).toEqual([
      "error: [TS9012] This @impl tag can't work: it names no instance, and has no type beside " +
        "it to read\n  = help: Write the type beside it, as in `const eqMoney: Eq<Money> = ...`, " +
        "or name the instance in the tag: /** @impl Eq<Money> */",
    ]);
  });

  it.each(["P", "Eq", "QEq"])("is an error where it says only %s", (tag) => {
    expect(diagnose(`/** @impl ${tag} */\nexport declare const eqP: Eq<P>;`)).toEqual([
      `error: [TS9012] This @impl tag can't work: it says ${tag}, and not a typeclass ` +
        "applied to a type\n  = help: Write /** @impl */, which reads the type beside it, or name " +
        "both, as in /** @impl Eq<Money> */",
    ]);
  });

  it("can have a note after it", () => {
    const t = transformAll({
      "geo.ts": GEO,
      "main.ts": `${HEAD}/** @impl the order of the list */
const eqP: Eq<P> = { equals: () => true, notEquals: () => false };
export const same = summon<Eq<P>>().equals({ a: "x" }, { a: "y" });`,
    });
    expect(transformErrors(t)).toEqual({});
    expect((run(t.code, "main.ts", { "@typesugar/std": std }) as any).same).toBe(true);
  });
});

it("a tag for a type that this file doesn't declare gives no warning", () => {
  const members = "{ equals: () => true, notEquals: () => false }";
  expect(
    diagnose(`/** @impl Eq<Set<string>> */
export const eqTags: Eq<Set<string>> = ${members};
/** @impl */
export const eqWords: Eq<string[]> = ${members};
/** @impl Eq<geo.Point> */
export const eqPoint: Eq<geo.Point> = ${members};
/** @impl Eq<Color> */
export const eqColor: Eq<Color> = ${members};`)
  ).toEqual([]);
});
