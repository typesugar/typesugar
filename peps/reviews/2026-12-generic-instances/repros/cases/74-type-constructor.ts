import "typesugar/required";
import type { FlatMap } from "@typesugar/std";
import { seq } from "@typesugar/std/syntax/do";
import { type TypeFunction } from "@typesugar/type-system";
// Three ways to write one type constructor in a long tag and in the annotation.
class Phantom<T> { constructor(readonly value: T) {} map<U>(f: (t: T) => U) { return new Phantom(f(this.value)); } flatMap<U>(f: (t: T) => Phantom<U>) { return f(this.value); } }
class Real<T> { constructor(readonly value: T) {} map<U>(f: (t: T) => U) { return new Real(f(this.value)); } flatMap<U>(f: (t: T) => Real<U>) { return f(this.value); } }
class Same<T> { constructor(readonly value: T) {} map<U>(f: (t: T) => U) { return new Same(f(this.value)); } flatMap<U>(f: (t: T) => Same<U>) { return f(this.value); } }
interface _PhantomTag { readonly _tag: "Phantom" }
interface RealF extends TypeFunction { readonly __kind__: unknown; readonly _: Real<this["__kind__"]> }
interface SameF<E = never> extends TypeFunction { readonly __kind__: unknown; readonly _: Same<this["__kind__"]> }
const methods = { map: (fa: any, f: any) => fa.map(f), flatMap: (fa: any, f: any) => fa.flatMap(f) };
/** @impl FlatMap<Phantom> */ export const flatPhantom: FlatMap<_PhantomTag> = methods;
/** @impl FlatMap<Real> */ export const flatReal: FlatMap<RealF> = methods;
/** @impl FlatMap<SameF> */ export const flatSame: FlatMap<SameF> = methods;
const p = seq: { a << new Phantom(1); b << new Phantom(2); } yield: a + b;
const r = seq: { a << new Real(1); b << new Real(2); } yield: a + b;
const s = seq: { a << new Same(1); b << new Same(2); } yield: a + b;
console.log("type constructors:", p.value, r.value, s.value);
